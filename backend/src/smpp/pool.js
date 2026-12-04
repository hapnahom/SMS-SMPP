const smpp = require('smpp');
const crypto = require('crypto');

/**
 * Parse standard SMPP deliver_sm receipt text, e.g.:
 * "id:123456 sub:001 dlvrd:001 submit date:2612031200 done date:2612031201 stat:DELIVRD err:000 text:..."
 */
function parseDlrText(text) {
  const str = String(text || '');
  const idMatch = str.match(/id:([^\s]+)/i);
  const statMatch = str.match(/stat:([A-Za-z]+)/i);
  const errMatch = str.match(/err:([^\s]+)/i);
  const doneMatch = str.match(/done date:(\d+)/i);

  const stat = statMatch ? statMatch[1].toUpperCase() : 'UNKNOWN';
  let mappedStatus = 'unknown';
  if (stat === 'DELIVRD') mappedStatus = 'delivered';
  else if (['UNDELIV', 'REJECTD', 'EXPIRED', 'DELETED', 'UNKNOWN'].includes(stat)) mappedStatus = 'failed';

  return {
    smscMessageId: idMatch ? idMatch[1] : null,
    receiptCode: stat,
    errorCode: errMatch ? errMatch[1] : '',
    operatorTimestamp: doneMatch ? doneMatch[1] : null,
    mappedStatus,
    receiptText: str
  };
}

class SmppPoolManager {
  constructor(db, onDlrCallback) {
    this.db = db;
    this.onDlrCallback = onDlrCallback;
    this.connections = new Map(); // routeId -> { route, session, bound, connecting, timer, keepalive }
    this.closed = false;
  }

  start() {
    this.closed = false;
    this.syncRoutes();
  }

  syncRoutes() {
    if (this.closed) return;
    const routes = this.db.query('SELECT * FROM smpp_routes ORDER BY id ASC');
    const activeIds = new Set();

    for (const route of routes) {
      if (route.enabled && route.host && route.system_id) {
        activeIds.add(route.id);
        const current = this.connections.get(route.id);
        if (
          !current ||
          current.route.host !== route.host ||
          current.route.port !== route.port ||
          current.route.system_id !== route.system_id ||
          current.route.password !== route.password ||
          current.route.bind_type !== route.bind_type
        ) {
          this.disconnectRoute(route.id);
          this.connectRoute(route);
        }
      }
    }

    for (const routeId of this.connections.keys()) {
      if (!activeIds.has(routeId)) {
        this.disconnectRoute(routeId);
      }
    }
  }

  connectRoute(route) {
    if (this.closed) return;
    const entry = {
      route,
      session: null,
      bound: false,
      connecting: true,
      timer: null,
      keepalive: null
    };
    this.connections.set(route.id, entry);
    this._updateRouteDb(route.id, { status: 'connecting' });

    const session = smpp.connect({
      url: `smpp://${route.host}:${route.port}`
    });
    entry.session = session;

    const bindMethod = route.bind_type === 'transmitter' ? 'bind_transmitter' : 'bind_transceiver';

    session.on('connect', () => {
      if (this.closed || this.connections.get(route.id) !== entry) return;
      session[bindMethod](
        {
          system_id: route.system_id,
          password: route.password || ''
        },
        (pdu) => {
          entry.connecting = false;
          if (pdu.command_status === 0) {
            entry.bound = true;
            this._updateRouteDb(route.id, {
              status: 'bound',
              last_bound_at: new Date().toISOString()
            });
            entry.keepalive = setInterval(() => {
              if (entry.bound && entry.session) {
                try {
                  entry.session.enquire_link();
                } catch (_) {
                  // Ignore keepalive error
                }
              }
            }, 30000);
          } else {
            entry.bound = false;
            this._updateRouteDb(route.id, {
              status: 'error',
              error_count: (route.error_count || 0) + 1
            });
            try { session.close(); } catch (_) {}
            this._scheduleReconnect(route);
          }
        }
      );
    });

    session.on('pdu', (pdu) => {
      if (pdu.command === 'deliver_sm') {
        try {
          session.deliver_sm_resp({ sequence_number: pdu.sequence_number });
        } catch (_) {}
        const msgText = pdu.short_message && pdu.short_message.message
          ? String(pdu.short_message.message)
          : String(pdu.short_message || '');
        const parsed = parseDlrText(msgText);
        this._updateRouteDb(route.id, { last_dlr_at: new Date().toISOString() });
        if (this.onDlrCallback && parsed.smscMessageId) {
          this.onDlrCallback({
            ...parsed,
            segmentNo: 1,
            rawPduRef: `seq:${pdu.sequence_number}`
          });
        }
      } else if (pdu.command === 'enquire_link') {
        try {
          session.enquire_link_resp({ sequence_number: pdu.sequence_number });
        } catch (_) {}
      }
    });

    session.on('error', () => {
      entry.connecting = false;
      entry.bound = false;
      this._updateRouteDb(route.id, { status: 'disconnected' });
      this._scheduleReconnect(route);
    });

    session.on('close', () => {
      entry.connecting = false;
      entry.bound = false;
      if (entry.keepalive) {
        clearInterval(entry.keepalive);
        entry.keepalive = null;
      }
      if (!this.closed && this.connections.get(route.id) === entry) {
        this._updateRouteDb(route.id, { status: 'disconnected' });
        this._scheduleReconnect(route);
      }
    });
  }

  _scheduleReconnect(route) {
    const entry = this.connections.get(route.id);
    if (!entry || this.closed || entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      const fresh = this.db.get('SELECT * FROM smpp_routes WHERE id = ? AND enabled = 1', [route.id]);
      if (fresh && !this.closed) {
        this.disconnectRoute(route.id);
        this.connectRoute(fresh);
      }
    }, 5000);
  }

  disconnectRoute(routeId) {
    const entry = this.connections.get(routeId);
    if (!entry) return;
    this.connections.delete(routeId);
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.keepalive) clearInterval(entry.keepalive);
    if (entry.session) {
      try { entry.session.close(); } catch (_) {}
    }
    this._updateRouteDb(routeId, { status: 'disconnected' });
  }

  _updateRouteDb(routeId, fields) {
    const sets = [];
    const params = [];
    for (const [k, v] of Object.entries(fields)) {
      sets.push(`${k} = ?`);
      params.push(v);
    }
    sets.push('updated_at = ?');
    params.push(new Date().toISOString(), routeId);
    try {
      this.db.run(`UPDATE smpp_routes SET ${sets.join(', ')} WHERE id = ?`, params);
    } catch (_) {
      // DB might be closing during shutdown
    }
  }

  getBoundEntry(preferredRouteId = null) {
    if (preferredRouteId) {
      const e = this.connections.get(Number(preferredRouteId));
      if (e && e.bound && e.session) return e;
    }
    for (const e of this.connections.values()) {
      if (e.bound && e.session) return e;
    }
    return null;
  }

  async submitViaPool({ sourceAddr, destinationAddr, shortMessage, routeId = null, sandbox = false }) {
    if (sandbox) {
      const fakeId = 'sim_' + crypto.randomBytes(6).toString('hex');
      return {
        success: true,
        sandbox: true,
        routeId: null,
        messageId: fakeId
      };
    }

    const entry = this.getBoundEntry(routeId);
    if (!entry) {
      const err = new Error('No active bound SMPP route available');
      err.code = 'NO_BOUND_SMPP_ROUTE';
      throw err;
    }

    const isNumericSender = /^\d+$/.test(String(sourceAddr || ''));
    return new Promise((resolve, reject) => {
      entry.session.submit_sm(
        {
          source_addr: String(sourceAddr),
          source_addr_ton: isNumericSender ? 0 : 5,
          source_addr_npi: isNumericSender ? 1 : 0,
          destination_addr: String(destinationAddr),
          dest_addr_ton: 1,
          dest_addr_npi: 1,
          short_message: String(shortMessage),
          registered_delivery: 1
        },
        (pdu) => {
          if (pdu.command_status !== 0) {
            const err = new Error(`SMSC submit_sm failed with status ${pdu.command_status}`);
            err.code = `SMPP_STATUS_${pdu.command_status}`;
            reject(err);
            return;
          }
          resolve({
            success: true,
            sandbox: false,
            routeId: entry.route.id,
            messageId: pdu.message_id || null
          });
        }
      );
    });
  }

  /**
   * Backwards-compatible ad-hoc single connection helper for legacy /send-sms overrides.
   */
  sendAdhoc(payload) {
    return new Promise((resolve, reject) => {
      const host = payload.host || process.env.SMPP_HOST;
      const port = Number(payload.port || process.env.SMPP_PORT);
      if (!host || !port) {
        reject(new Error('SMPP host and port are required'));
        return;
      }
      const session = smpp.connect({ host, port });
      let settled = false;
      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        try { session.close(); } catch (_) {}
        if (err) reject(err);
        else resolve(result);
      };

      session.on('connect', () => {
        session.bind_transceiver(
          {
            system_id: payload.systemId || process.env.SMPP_SYSTEM_ID,
            password: payload.password || process.env.SMPP_PASSWORD
          },
          (pdu) => {
            if (pdu.command_status !== 0) {
              finish(new Error(`Bind failed with status ${pdu.command_status}`));
              return;
            }
            session.submit_sm(
              {
                source_addr: payload.sourceAddr || process.env.SMPP_SOURCE_ADDR,
                destination_addr: payload.destinationAddr || process.env.SMPP_DESTINATION_ADDR,
                short_message: payload.shortMessage || process.env.SMPP_SHORT_MESSAGE
              },
              (submitPdu) => {
                if (submitPdu.command_status !== 0) {
                  finish(new Error(`Submit failed with status ${submitPdu.command_status}`));
                  return;
                }
                finish(null, {
                  success: true,
                  messageId: submitPdu.message_id || null
                });
              }
            );
          }
        );
      });

      session.on('error', (err) => finish(err));
    });
  }

  getStatus() {
    const routes = this.db.query(
      'SELECT id, name, host, port, system_id, bind_type, throughput, enabled, status, last_bound_at, last_dlr_at, error_count FROM smpp_routes ORDER BY id ASC'
    );
    return routes.map((r) => {
      const live = this.connections.get(r.id);
      return {
        ...r,
        enabled: Boolean(r.enabled),
        liveBound: Boolean(live && live.bound)
      };
    });
  }

  closeAll() {
    this.closed = true;
    for (const routeId of [...this.connections.keys()]) {
      this.disconnectRoute(routeId);
    }
  }
}

module.exports = { SmppPoolManager, parseDlrText };
