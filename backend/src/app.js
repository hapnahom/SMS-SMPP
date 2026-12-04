const http = require('http');
const path = require('path');
const { loadConfig } = require('./config');
const { Database } = require('./db/database');
const { runMigrations } = require('./db/migrations');
const { ensureSeeded } = require('./db/seed');
const { ensureSampleCustomerSeeded, ensureSamplePortalBackfill } = require('./db/demoSeed');
const { SmppPoolManager } = require('./smpp/pool');
const { processDlr } = require('./services/sms');
const { getSetting } = require('./services/settings');
const { runAutoResendSweep } = require('./services/jobs');
const { loadSessionUser } = require('./middleware/auth');
const { Router, sendJson, serveStaticFile, HttpError } = require('./http/router');
const { registerAuthRoutes } = require('./routes/auth');
const { registerCustomerRoutes } = require('./routes/customers');
const { registerCompanyRoutes } = require('./routes/companies');
const { registerSenderIdRoutes } = require('./routes/senderIds');
const { registerSmsAndConfigRoutes } = require('./routes/smsConfig');
const { registerBillingRoutes } = require('./routes/billing');
const { registerSmsOpsRoutes } = require('./routes/smsOps');
const { registerDashboardRoutes } = require('./routes/dashboard');
const { registerReportRoutes } = require('./routes/reports');
const { registerUserAndRoleRoutes } = require('./routes/users');
const { registerPortalRoutes } = require('./routes/portal');

function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const db = new Database(config.dbPath);

  runMigrations(db);
  ensureSeeded(db, config);
  if (overrides.seedSample !== false) {
    ensureSampleCustomerSeeded(db);
    ensureSamplePortalBackfill(db);
  }

  const smppPool = new SmppPoolManager(db, (dlr) => {
    processDlr(db, dlr);
  });

  const router = new Router();
  const deps = { db, config, smppPool };

  registerAuthRoutes(router, deps);
  registerCustomerRoutes(router, deps);
  registerCompanyRoutes(router, deps);
  registerSenderIdRoutes(router, deps);
  registerSmsAndConfigRoutes(router, deps);
  registerBillingRoutes(router, deps);
  registerSmsOpsRoutes(router, deps);
  registerDashboardRoutes(router, deps);
  registerReportRoutes(router, deps);
  registerUserAndRoleRoutes(router, deps);
  registerPortalRoutes(router, deps);

  const publicDir = config.frontendDir;

  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = requestUrl.pathname || '/';

    try {
      const matched = router.match(req.method, pathname);
      if (matched) {
        const user = loadSessionUser(db, req, config);
        await matched.handler({
          req,
          res,
          url: requestUrl,
          params: matched.params,
          user,
          db,
          config,
          smppPool
        });
        return;
      }

      if (req.method === 'GET' && !pathname.startsWith('/api/') && !pathname.startsWith('/v1/')) {
        const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
        const candidate = pathname === '/' ? path.join(publicDir, 'index.html') : path.join(publicDir, safeRel);
        if (serveStaticFile(res, candidate)) return;

        // SPA fallback for client routes
        const fallback = path.join(publicDir, 'index.html');
        if (serveStaticFile(res, fallback)) return;
      }

      sendJson(res, 404, { success: false, error: 'Not found', code: 'NOT_FOUND' });
    } catch (err) {
      const status = err instanceof HttpError || err.statusCode ? err.statusCode : 500;
      const code = err.code || 'INTERNAL_ERROR';
      if (status >= 500) {
        console.error('[HTTP Error]', err);
      }
      sendJson(res, status, {
        success: false,
        error: err.message || 'Internal server error',
        code
      });
    }
  });

  let autoResendTimer = null;
  let closed = false;
  let autoResendRunning = false;

  function scheduleNextAutoResend() {
    if (closed) return;
    const msgCfg = getSetting(db, 'message');
    const intervalSec = Math.max(15, Number(msgCfg.autoResendIntervalSeconds || 60));
    autoResendTimer = setTimeout(async () => {
      if (closed) return;
      if (!autoResendRunning) {
        autoResendRunning = true;
        try {
          await runAutoResendSweep(db, smppPool);
        } catch (err) {
          console.error('[AutoResend Error]', err);
        } finally {
          autoResendRunning = false;
        }
      }
      scheduleNextAutoResend();
    }, intervalSec * 1000);
    if (typeof autoResendTimer.unref === 'function') {
      autoResendTimer.unref();
    }
  }

  return {
    config,
    db,
    smppPool,
    server,
    start() {
      closed = false;
      smppPool.start();
      scheduleNextAutoResend();
      return new Promise((resolve) => {
        server.listen(config.port, config.host, () => {
          resolve(server.address());
        });
      });
    },
    close() {
      closed = true;
      if (autoResendTimer) {
        clearTimeout(autoResendTimer);
        autoResendTimer = null;
      }
      smppPool.closeAll();
      return new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
    }
  };
}

module.exports = { createApp };
