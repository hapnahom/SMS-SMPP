const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../backend/src/app');

function collectFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(p));
    else if (entry.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('Every /api endpoint referenced by UI exists in backend router', () => {
  const rootDir = path.resolve(__dirname, '..');
  const routeFiles = collectFiles(path.join(rootDir, 'backend/src/routes'));
  const backendPatterns = [];

  for (const rf of routeFiles) {
    const src = fs.readFileSync(rf, 'utf8');
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g)) {
      const regexStr = m[2].replace(/:([A-Za-z0-9_]+)/g, '[^/]+');
      backendPatterns.push({ method: m[1].toUpperCase(), pattern: m[2], regex: new RegExp(`^${regexStr}$`) });
    }
  }

  const uiFiles = collectFiles(path.join(rootDir, 'frontend/js'));
  const uiCalls = [];

  for (const uf of uiFiles) {
    const src = fs.readFileSync(uf, 'utf8');
    for (const m of src.matchAll(/api\(\s*(['"`])(\/api\/[^'"`]+)\1/g)) {
      const rawPath = m[2]
        .split('?')[0]
        .replace(/\$\{[^}]*invAct[^}]*\}/g, 'approve')
        .replace(/\$\{[^}]+\}/g, '123');
      uiCalls.push({ file: path.relative(rootDir, uf), path: rawPath });
    }
    for (const m of src.matchAll(/href=(['"`])(\/api\/[^'"`]+)\1/g)) {
      const rawPath = m[2].split('?')[0].replace(/\$\{[^}]+\}/g, '123');
      uiCalls.push({ file: path.relative(rootDir, uf), path: rawPath });
    }
  }

  assert.ok(uiCalls.length > 25, 'Expected to find UI API calls');
  for (const call of uiCalls) {
    const matched = backendPatterns.some((bp) => bp.regex.test(call.path));
    assert.ok(matched, `UI call ${call.path} in ${call.file} has no matching backend route`);
  }
});

test('End-to-end API coverage: user profile, password change, sessions, notifications, reports, saved views, and UI assets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smpp-e2e-'));
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dbPath: path.join(tmpDir, 'e2e.sqlite'),
    dataDir: tmpDir
  });

  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Login twice so we have 2 active sessions
    const login1 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin123!' })
    });
    assert.equal(login1.status, 200);
    const cookie1 = login1.headers.get('set-cookie').split(';')[0];

    const login2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin123!' })
    });
    const cookie2 = login2.headers.get('set-cookie').split(';')[0];

    // Profile GET + PUT
    const profGet = await (await fetch(`${baseUrl}/api/auth/profile`, { headers: { Cookie: cookie2 } })).json();
    assert.equal(profGet.sessions.length, 2);

    const profPut = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ fullName: 'Updated Super Admin', email: 'superadmin@smsplatform.local', twofaEnabled: true })
    });
    assert.equal(profPut.status, 200);
    const profPutData = await profPut.json();
    assert.equal(profPutData.profile.full_name, 'Updated Super Admin');
    assert.equal(profPutData.profile.twofa_enabled, 1);

    // Revoke other sessions (cookie1 should be invalidated)
    const rev = await fetch(`${baseUrl}/api/auth/sessions/revoke-others`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: '{}'
    });
    assert.equal((await rev.json()).revokedCount, 1);

    const me1 = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie1 } });
    assert.equal(me1.status, 401);

    // Change password: weak rejected, valid accepted, login with new password works
    const weakPw = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ currentPassword: 'Admin123!', newPassword: 'weak' })
    });
    assert.equal(weakPw.status, 400);

    const okPw = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ currentPassword: 'Admin123!', newPassword: 'NewPass456!' })
    });
    assert.equal(okPw.status, 200);

    const loginNew = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'NewPass456!' })
    });
    assert.equal(loginNew.status, 200);

    // Sample SMS send & check all report types
    const appsRes = await (await fetch(`${baseUrl}/api/applications`, { headers: { Cookie: cookie2 } })).json();
    const sampleApp = appsRes.applications[0];
    const sendRes = await fetch(`${baseUrl}/api/sms/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({
        applicationId: sampleApp.id,
        senderId: 'HORIZON',
        recipients: ['+251911000011'],
        text: 'E2E test message',
        simulateSandbox: true
      })
    });
    assert.equal(sendRes.status, 200);

    for (const rType of ['sms', 'delivery', 'applications', 'sender-ids', 'finance', 'balances']) {
      const r = await fetch(`${baseUrl}/api/reports/${rType}`, { headers: { Cookie: cookie2 } });
      assert.equal(r.status, 200, `Report ${rType} failed`);
      const csvR = await fetch(`${baseUrl}/api/reports/${rType}?format=csv`, { headers: { Cookie: cookie2 } });
      assert.equal(csvR.status, 200, `Report CSV ${rType} failed`);
    }

    // Saved views + notifications + bulk requests
    const sv = await fetch(`${baseUrl}/api/reports/saved-views`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ reportType: 'sms', name: 'Monthly Summary', params: { range: '30d' } })
    });
    assert.equal(sv.status, 201);

    const bulkList = await fetch(`${baseUrl}/api/sms/bulk`, { headers: { Cookie: cookie2 } });
    assert.equal(bulkList.status, 200);
    assert.ok((await bulkList.json()).bulkRequests.length >= 1);

    const notifs = await fetch(`${baseUrl}/api/notifications`, { headers: { Cookie: cookie2 } });
    assert.equal(notifs.status, 200);

    // Check overview returns topCompanies & recentApis
    const ov = await (await fetch(`${baseUrl}/api/overview`, { headers: { Cookie: cookie2 } })).json();
    assert.ok(Array.isArray(ov.topCompanies) && ov.topCompanies.length >= 1);
    assert.ok(Array.isArray(ov.recentApis) && ov.recentApis.length >= 1);

    // Company Portal E2E: login, sub-company creation, API creation policy, send SMS with parent company output
    const pLogin = await fetch(`${baseUrl}/api/portal/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'horizon_portal', password: 'Portal123!' })
    });
    assert.equal(pLogin.status, 200);
    const pCookie = pLogin.headers.get('set-cookie').split(';')[0];

    const pSub = await fetch(`${baseUrl}/api/portal/sub-customers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pCookie },
      body: JSON.stringify({ name: 'Horizon Sub Branch', tin: 'TIN-SUB-909', city: 'Adama' })
    });
    assert.equal(pSub.status, 201);

    const pApi = await fetch(`${baseUrl}/api/portal/api-keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pCookie },
      body: JSON.stringify({ name: 'Portal Self App', testFlag: true })
    });
    assert.equal(pApi.status, 201);

    // Live portal sending is gated until the company has completed a test SMS
    const pSendBlocked = await fetch(`${baseUrl}/api/portal/sms/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pCookie },
      body: JSON.stringify({ senderId: 'HORIZON', recipients: ['+251911000055'], text: 'Portal live before test' })
    });
    assert.equal(pSendBlocked.status, 403);
    const pTest = await fetch(`${baseUrl}/api/portal/test-sms/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pCookie },
      body: JSON.stringify({ senderId: 'HORIZON', recipients: ['+251911000055'], text: 'Portal test 100 ETB' })
    });
    assert.equal(pTest.status, 200);

    const pSend = await fetch(`${baseUrl}/api/portal/sms/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pCookie },
      body: JSON.stringify({ senderId: 'HORIZON', recipients: ['+251911000055'], text: 'Portal test' })
    });
    assert.equal(pSend.status, 200);
    const pSendData = await pSend.json();
    assert.equal(pSendData.parentCompanyName, 'Ethio Horizon Group');

    // Disable canCreateApi & reports permission -> verify 403 enforced
    const custs = await (await fetch(`${baseUrl}/api/customers?search=Ethio%20Horizon`, { headers: { Cookie: cookie2 } })).json();
    const horizonId = custs.customers[0].id;
    await fetch(`${baseUrl}/api/customers/${horizonId}/portal-config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
      body: JSON.stringify({ portalEnabled: true, canCreateApi: false, portalPermissions: ['overview', 'api_keys', 'messages'] })
    });
    const pApiBlocked = await fetch(`${baseUrl}/api/portal/api-keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: pCookie },
      body: JSON.stringify({ name: 'Blocked App' })
    });
    assert.equal(pApiBlocked.status, 403);
    const pRepBlocked = await fetch(`${baseUrl}/api/portal/reports`, { headers: { Cookie: pCookie } });
    assert.equal(pRepBlocked.status, 403);

    // Direct browser GET /sms with Accept: text/html must serve SPA (not legacy SMS API)
    const smsPage = await fetch(`${baseUrl}/sms`, { headers: { Accept: 'text/html' } });
    assert.equal(smsPage.status, 200);
    assert.ok((await smsPage.text()).includes('<!DOCTYPE html>'));

    // Check all UI module assets load with 200
    for (const asset of [
      '/',
      '/portal',
      '/styles.css',
      '/js/main.js',
      '/js/portal.js',
      '/js/api.js',
      '/js/views/profile.js',
      '/js/views/customers.js',
      '/js/views/senderIds.js',
      '/js/views/smsConfig.js',
      '/js/views/billing.js',
      '/js/views/admin.js'
    ]) {
      const ar = await fetch(`${baseUrl}${asset}`);
      assert.equal(ar.status, 200, `UI asset ${asset} failed`);
    }
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Auto-resend pending and not-delivered messages after standard time + manual/portal resend', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smpp-autoresend-'));
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dbPath: path.join(tmpDir, 'autoresend.sqlite'),
    dataDir: tmpDir
  });

  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin123!' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    // Verify default standard time settings exist
    const settingsRes = await (await fetch(`${baseUrl}/api/settings`, { headers: { Cookie: cookie } })).json();
    assert.equal(settingsRes.settings.message.autoResendEnabled, true);
    assert.equal(settingsRes.settings.message.pendingResendMinutes, 5);
    assert.equal(settingsRes.settings.message.failedResendDelaySeconds, 60);

    // Grab seeded Horizon application + sender ID
    const appsRes = await (await fetch(`${baseUrl}/api/applications`, { headers: { Cookie: cookie } })).json();
    const targetApp = appsRes.applications[0];
    const sendersRes = await (await fetch(`${baseUrl}/api/sender-ids?status=active`, { headers: { Cookie: cookie } })).json();
    const targetSender = sendersRes.senderIds[0];
    const acctBefore = app.db.get('SELECT balance FROM billing_accounts WHERE customer_id = ?', [targetApp.customer_id]);

    const nowMs = Date.now();
    const stalePendingTs = new Date(nowMs - 10 * 60 * 1000).toISOString(); // 10 mins ago (> 5m)
    const freshPendingTs = new Date(nowMs - 10 * 1000).toISOString(); // 10 secs ago (< 5m)
    const staleFailedTs = new Date(nowMs - 120 * 1000).toISOString(); // 2 mins ago (> 60s)
    const freshFailedTs = new Date(nowMs - 10 * 1000).toISOString(); // 10 secs ago (< 60s)

    // Deduct 0.45 to simulate a reserved prepaid pending message
    const reservedRate = 0.45;
    app.db.run('UPDATE billing_accounts SET balance = balance - ? WHERE customer_id = ?', [reservedRate, targetApp.customer_id]);

    const r1 = app.db.run(
      `INSERT INTO sms_messages (message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, status, billing_state, unit_rate, reserved_amount, submitted_at, created_at, updated_at)
       VALUES ('MSG_AUTO_P_OLD', ?, ?, ?, ?, '+251911700001', 'Stale pending', 'gsm7', 1, 'submitted', 'reserved', ?, ?, ?, ?, ?)`,
      [targetApp.customer_id, targetApp.id, targetSender.id, targetSender.company_id, reservedRate, reservedRate, stalePendingTs, stalePendingTs, stalePendingTs]
    );
    const stalePendingId = Number(r1.lastInsertRowid);

    const r2 = app.db.run(
      `INSERT INTO sms_messages (message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, status, billing_state, unit_rate, submitted_at, created_at, updated_at)
       VALUES ('MSG_AUTO_P_NEW', ?, ?, ?, ?, '+251911700002', 'Fresh pending', 'gsm7', 1, 'submitted', 'none', ?, ?, ?, ?)`,
      [targetApp.customer_id, targetApp.id, targetSender.id, targetSender.company_id, reservedRate, freshPendingTs, freshPendingTs, freshPendingTs]
    );
    const freshPendingId = Number(r2.lastInsertRowid);

    app.db.run(
      `INSERT INTO sms_messages (message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, status, billing_state, unit_rate, created_at, updated_at)
       VALUES ('MSG_AUTO_F_OLD', ?, ?, ?, ?, '+251911700003', 'Stale failed', 'gsm7', 1, 'failed', 'none', ?, ?, ?)`,
      [targetApp.customer_id, targetApp.id, targetSender.id, targetSender.company_id, reservedRate, staleFailedTs, staleFailedTs]
    );

    app.db.run(
      `INSERT INTO sms_messages (message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, status, billing_state, unit_rate, created_at, updated_at)
       VALUES ('MSG_AUTO_F_NEW', ?, ?, ?, ?, '+251911700004', 'Fresh failed', 'gsm7', 1, 'failed', 'none', ?, ?, ?)`,
      [targetApp.customer_id, targetApp.id, targetSender.id, targetSender.company_id, reservedRate, freshFailedTs, freshFailedTs]
    );

    // Run scheduled auto-resend sweep via jobs API
    const sweepRes = await fetch(`${baseUrl}/api/jobs/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ job: 'auto_resend_sweep' })
    });
    assert.equal(sweepRes.status, 200);
    const sweepData = await sweepRes.json();
    assert.equal(sweepData.result.resentPending, 1);
    assert.equal(sweepData.result.resentFailed, 1);
    assert.equal(sweepData.result.resentCount, 2);

    // Verify stale pending was superseded (released old reservation -> reserved once -> delivered)
    const oldPendingRow = app.db.get('SELECT status, error_code, retry_count FROM sms_messages WHERE id = ?', [stalePendingId]);
    assert.equal(oldPendingRow.error_code, 'RESEND_SUPERSEDED');
    assert.equal(oldPendingRow.retry_count, 1);
    const pendingRetryRow = app.db.get('SELECT status, retry_of FROM sms_messages WHERE retry_of = ?', [stalePendingId]);
    assert.equal(pendingRetryRow.status, 'delivered');

    // Fresh pending and fresh failed must NOT have been resent yet
    const freshPendingChild = app.db.get('SELECT id FROM sms_messages WHERE retry_of = ?', [freshPendingId]);
    assert.equal(freshPendingChild, null);

    // Balance check: initial - 0.45 (manual deduct) + 0.45 (release) - 0.45 (stalePending retry) - 0.45 (staleFailed retry) = initial - 0.90
    const acctAfter = app.db.get('SELECT balance FROM billing_accounts WHERE customer_id = ?', [targetApp.customer_id]);
    assert.equal(Number((acctBefore.balance - acctAfter.balance).toFixed(2)), 0.9);

    // Manual retry should also work on fresh pending message right away
    const manualRetry = await fetch(`${baseUrl}/api/sms/messages/${freshPendingId}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ reason: 'Operator manual resend' })
    });
    assert.equal(manualRetry.status, 200);
    const manualData = await manualRetry.json();
    assert.equal(manualData.message.retry_of, freshPendingId);
    assert.equal(manualData.message.status, 'delivered');
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
