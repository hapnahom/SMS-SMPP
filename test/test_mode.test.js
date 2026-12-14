const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const smpp = require('smpp');

const { createApp } = require('../backend/src/app');
const { normalizeTestConfig, buildTestMessage, maskTestText } = require('../backend/src/services/testMode');

function startMockSmsc() {
  return new Promise((resolve) => {
    const received = [];
    const server = smpp.createServer((session) => {
      session.on('bind_transceiver', (pdu) => session.send(pdu.response()));
      session.on('submit_sm', (pdu) => {
        const id = `SMSC_T${received.length + 1}`;
        received.push({
          destination: pdu.destination_addr,
          text: pdu.short_message && pdu.short_message.message ? pdu.short_message.message : String(pdu.short_message)
        });
        session.send(pdu.response({ message_id: id }));
        setTimeout(() => {
          session.deliver_sm({
            source_addr: pdu.destination_addr,
            destination_addr: pdu.source_addr,
            esm_class: 4,
            short_message: `id:${id} sub:001 dlvrd:001 submit date:2612031200 done date:2612031201 stat:DELIVRD err:000 text:x`
          });
        }, 30);
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, received, close: () => new Promise((r) => server.close(r)) }));
  });
}

function client(baseUrl) {
  let cookie = '';
  return {
    async req(p, { method = 'GET', body, raw = false } = {}) {
      const headers = {};
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(`${baseUrl}${p}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie && !setCookie.includes('Max-Age=0')) cookie = setCookie.split(';')[0];
      const text = await res.text();
      let data = {};
      if (!raw) { try { data = JSON.parse(text); } catch { data = { raw: text }; } }
      return { status: res.status, data, text, headers: res.headers };
    }
  };
}

test('Masking: money, numbers and currency are rendered as ** or ## and the test label is added', () => {
  const cfg = normalizeTestConfig({});
  const out = buildTestMessage('Credited ETB 1,250.00 on 12/05. Balance 5000 Birr. Pay $45', cfg);
  assert.ok(out.text.startsWith('[TEST SMS - NOT A REAL TRANSACTION] '));
  assert.ok(!/\d/.test(out.text), 'no digits may remain');
  assert.ok(!/ETB|Birr|\$/.test(out.text), 'no currency may remain');
  assert.ok(out.maskedCount >= 5);

  const hash = buildTestMessage('Pay 45.99 USD', normalizeTestConfig({ maskChar: '#', maskStyle: 'per_digit', labelPosition: 'suffix', label: 'DEMO' }));
  assert.equal(hash.text, 'Pay ##.## ### [DEMO]');

  // Currency-only masking keeps plain numbers but still hides amounts attached to a currency
  const curOnly = maskTestText('Order 7781: ETB 300 due', normalizeTestConfig({ maskNumbers: false }));
  assert.equal(curOnly.text, 'Order 7781: ** ** due');

  // Word boundaries: "Br" must not eat "Bread"
  assert.equal(maskTestText('Bread', normalizeTestConfig({})).text, 'Bread');
  // Invalid mask characters fall back to *
  assert.equal(normalizeTestConfig({ maskChar: '@' }).maskChar, '*');
});

test('Test vs live keys, no billing for test SMS, portal gating, and admin/portal alignment', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smpp-testmode-'));
  const smsc = await startMockSmsc();
  const app = createApp({ port: 0, host: '127.0.0.1', dbPath: path.join(tmpDir, 't.sqlite'), dataDir: tmpDir, uploadDir: path.join(tmpDir, 'up') });
  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const admin = client(baseUrl);

  try {
    assert.equal((await admin.req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'Admin123!' } })).status, 200);

    // Bind the mock SMSC so 'live_masked' test SMS really reach a handset (the mock)
    const route = await admin.req('/api/smpp-routes', {
      method: 'POST',
      body: { name: 'Mock SMSC', host: '127.0.0.1', port: smsc.port, systemId: 'm', password: 'm', bindType: 'transceiver', enabled: true }
    });
    assert.equal(route.status, 201);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(app.smppPool.getBoundEntry());

    // --- Admin creates a new customer with portal access, initial balance, rate and categories ---
    await admin.req('/api/settings/currency_tax', { method: 'PUT', body: { currency: 'ETB', taxRate: 15 } });
    await admin.req('/api/settings/message', { method: 'PUT', body: { categories: ['OTP', 'Transactional', 'Promo'] } });
    const created = await admin.req('/api/customers', {
      method: 'POST',
      body: {
        name: 'Abyssinia Test Bank',
        tin: 'TIN-ATB-1',
        billingType: 'prepaid',
        initialBalance: 200,
        ratePerSegment: 0.6,
        lowBalanceThreshold: 50,
        status: 'active',
        portalEnabled: true,
        canCreateApi: true,
        portalPermissions: ['overview', 'sender_ids', 'test_sms', 'send_sms', 'messages', 'api_keys', 'billing', 'reports'],
        portalUser: { username: 'atb_portal', password: 'Portal123!', fullName: 'ATB Admin' }
      }
    });
    assert.equal(created.status, 201);
    const customerId = created.data.customer.id;
    const comp = await admin.req('/api/companies', { method: 'POST', body: { customerId, name: 'ATB Retail', tin: 'TIN-ATB-R1' } });
    assert.equal(comp.status, 201);
    const sid = await admin.req('/api/sender-ids', {
      method: 'POST',
      body: { companyId: comp.data.company.id, value: 'ATBANK', type: 'alphanumeric', activateNow: true }
    });
    assert.equal(sid.data.senderId.status, 'active');

    // --- Portal sees exactly what admin configured ---
    const portal = client(baseUrl);
    assert.equal((await portal.req('/api/portal/login', { method: 'POST', body: { username: 'atb_portal', password: 'Portal123!' } })).status, 200);
    let cfg = (await portal.req('/api/portal/config')).data;
    assert.equal(cfg.billingType, 'prepaid');
    assert.equal(cfg.currency, 'ETB');
    assert.equal(cfg.account.balance, 200);
    assert.equal(cfg.account.lowBalanceThreshold, 50);
    assert.equal(cfg.ratePerSegment, 0.6);
    assert.deepEqual(cfg.categories, ['OTP', 'Transactional', 'Promo']);
    assert.equal(cfg.liveKeyEligible, false, 'live keys are blocked until a test SMS is delivered');

    // Admin changes rate & threshold -> portal reflects it immediately
    await admin.req(`/api/customers/${customerId}/billing-config`, { method: 'PUT', body: { ratePerSegment: 0.5, lowBalanceThreshold: 80 } });
    cfg = (await portal.req('/api/portal/config')).data;
    assert.equal(cfg.ratePerSegment, 0.5);
    assert.equal(cfg.account.lowBalanceThreshold, 80);

    // --- Live key / live send blocked before testing ---
    const liveEarly = await portal.req('/api/portal/api-keys', { method: 'POST', body: { name: 'Core Banking', environment: 'live' } });
    assert.equal(liveEarly.status, 403);
    assert.equal(liveEarly.data.code, 'LIVE_NOT_ALLOWED_YET');

    // --- Portal test SMS: masked, labelled, delivered to handset, never billed ---
    const preview = await portal.req('/api/portal/test-sms/preview', { method: 'POST', body: { text: 'You received ETB 2,500.00. Balance 9000 Birr' } });
    assert.equal(preview.status, 200);
    assert.ok(preview.data.preview.startsWith('[TEST SMS'));
    assert.ok(!/\d/.test(preview.data.preview));

    const ledgerBefore = app.db.get('SELECT COUNT(*) AS c FROM ledger_entries WHERE customer_id = ?', [customerId]).c;
    const tSend = await portal.req('/api/portal/test-sms/send', {
      method: 'POST',
      body: { senderId: 'ATBANK', recipients: ['+251911500001'], text: 'You received ETB 2,500.00. Balance 9000 Birr', category: 'Transactional' }
    });
    assert.equal(tSend.status, 200, JSON.stringify(tSend.data));
    assert.equal(tSend.data.isTest, true);
    assert.equal(tSend.data.billed, false);
    await new Promise((r) => setTimeout(r, 150));
    const handset = smsc.received.find((m) => m.destination === '+251911500001');
    assert.ok(handset, 'test SMS reached the SMSC');
    assert.ok(handset.text.includes('TEST SMS'));
    assert.ok(!/\d/.test(handset.text) && !/ETB|Birr/.test(handset.text), `handset text must be masked: ${handset.text}`);
    const tRow = app.db.get("SELECT * FROM sms_messages WHERE recipient = '+251911500001'");
    assert.equal(tRow.is_test, 1);
    assert.equal(tRow.status, 'delivered');
    assert.equal(tRow.billing_state, 'none');
    assert.equal(tRow.billed_amount, 0);
    assert.ok(tRow.original_text.includes('2,500.00'), 'original text kept for the customer audit trail');
    assert.equal(app.db.get('SELECT COUNT(*) AS c FROM ledger_entries WHERE customer_id = ?', [customerId]).c, ledgerBefore);
    assert.equal((await portal.req('/api/portal/config')).data.account.balance, 200);

    // Category must be one configured by admin
    const badCat = await portal.req('/api/portal/test-sms/send', { method: 'POST', body: { senderId: 'ATBANK', recipients: ['+251911500002'], text: 'x', category: 'Marketing' } });
    assert.equal(badCat.status, 400);
    assert.equal(badCat.data.code, 'INVALID_CATEGORY');

    // Test limits
    const tooMany = await portal.req('/api/portal/test-sms/send', {
      method: 'POST',
      body: { senderId: 'ATBANK', recipients: ['+251911500011', '+251911500012', '+251911500013', '+251911500014', '+251911500015', '+251911500016'], text: 'x' }
    });
    assert.equal(tooMany.data.code, 'TEST_MAX_RECIPIENTS_EXCEEDED');

    // --- After a delivered test, live keys are allowed; test & live keys are distinct ---
    cfg = (await portal.req('/api/portal/config')).data;
    assert.equal(cfg.liveKeyEligible, true);
    const testApp = await portal.req('/api/portal/api-keys', { method: 'POST', body: { name: 'Core Banking', environment: 'test', defaultCategory: 'OTP' } });
    assert.equal(testApp.status, 201);
    const testKey = testApp.data.credentials;
    assert.ok(testKey.apiKey.startsWith('ak_test_') && testKey.apiSecret.startsWith('sk_test_'));
    const appId = testApp.data.application.id;
    const liveGen = await portal.req(`/api/portal/api-keys/${appId}/keys`, { method: 'POST', body: { environment: 'live' } });
    assert.equal(liveGen.status, 201);
    const liveKey = liveGen.data.credentials;
    assert.ok(liveKey.apiKey.startsWith('ak_live_') && liveKey.apiSecret.startsWith('sk_live_'));
    const keys = (await portal.req('/api/portal/api-keys')).data.applications.find((a) => a.id === appId);
    assert.ok(keys.test_key && keys.live_key, 'both environments active at the same time');
    assert.equal(keys.test_key.api_key, testKey.apiKey);
    assert.equal(keys.live_key.api_key, liveKey.apiKey);

    // Test key over the public API: masked + free
    const apiTest = await fetch(`${baseUrl}/v1/sms/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': testKey.apiKey, 'x-api-secret': testKey.apiSecret },
      body: JSON.stringify({ senderId: 'ATBANK', recipients: ['+251911500020'], text: 'Loan of USD 300 approved' })
    }).then((r) => r.json());
    assert.equal(apiTest.mode, 'test');
    assert.ok(!/\d/.test(apiTest.finalText));

    // Live key over the public API: real text + billed at the admin rate (0.50)
    const balBefore = app.db.get('SELECT balance FROM billing_accounts WHERE customer_id = ?', [customerId]).balance;
    const apiLive = await fetch(`${baseUrl}/v1/sms/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': liveKey.apiKey, 'x-api-secret': liveKey.apiSecret },
      body: JSON.stringify({ senderId: 'ATBANK', recipients: ['+251911500021'], text: 'Loan of USD 300 approved', category: 'Promo' })
    }).then((r) => r.json());
    assert.equal(apiLive.mode, 'live');
    await new Promise((r) => setTimeout(r, 150));
    const liveHandset = smsc.received.find((m) => m.destination === '+251911500021');
    assert.equal(liveHandset.text, 'Loan of USD 300 approved');
    const balAfter = app.db.get('SELECT balance FROM billing_accounts WHERE customer_id = ?', [customerId]).balance;
    assert.equal(Number((balBefore - balAfter).toFixed(2)), 0.5);

    // Regenerating the test key must not revoke the live key
    const regenTest = await portal.req(`/api/portal/api-keys/${appId}/keys`, { method: 'POST', body: { environment: 'test' } });
    assert.equal(regenTest.status, 201);
    const oldTest = await fetch(`${baseUrl}/v1/sms/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': testKey.apiKey, 'x-api-secret': testKey.apiSecret },
      body: JSON.stringify({ senderId: 'ATBANK', recipients: ['+251911500022'], text: 'x' })
    });
    assert.equal(oldTest.status, 401);
    const stillLive = await fetch(`${baseUrl}/v1/sms/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': liveKey.apiKey, 'x-api-secret': liveKey.apiSecret },
      body: JSON.stringify({ senderId: 'ATBANK', recipients: ['+251911500023'], text: 'still live' })
    });
    assert.equal(stillLive.status, 200);
    await new Promise((r) => setTimeout(r, 150));

    // --- Portal billing ledger, balance and reports agree with admin records ---
    const pBill = (await portal.req('/api/portal/billing')).data;
    const adminCust = (await admin.req(`/api/customers/${customerId}`)).data;
    assert.equal(pBill.account.balance, adminCust.billingAccount.balance);
    const adminLedger = (await admin.req(`/api/billing/ledger?customerId=${customerId}`)).data.entries;
    assert.equal(pBill.ledger.length, adminLedger.length);
    assert.ok(pBill.ledger.some((l) => l.type === 'delivery_deduction'));
    assert.ok(!pBill.ledger.some((l) => String(l.reference_id).includes(tRow.message_id)), 'test SMS never appear in the ledger');
    assert.equal((await portal.req('/api/portal/billing?format=csv', { raw: true })).status, 200);

    const rep = (await portal.req('/api/portal/reports')).data;
    assert.equal(rep.kpis.submitted, 2, 'two live messages');
    assert.equal(rep.kpis.delivered, 2);
    assert.equal(rep.kpis.deliveryRate, 100);
    assert.equal(rep.kpis.cost, 1);
    assert.equal(rep.kpis.testMessages, 2);
    assert.ok(rep.byCategory.some((c) => c.category === 'Promo'));
    const repCsv = await portal.req('/api/portal/reports?format=csv', { raw: true });
    assert.equal(repCsv.status, 200);
    assert.ok(repCsv.text.includes('Delivery Rate %'));

    const ov = (await portal.req('/api/portal/overview')).data;
    assert.equal(ov.kpis30.submitted, 2);
    const testOnly = (await portal.req('/api/portal/messages?mode=test')).data.messages;
    assert.ok(testOnly.length >= 2 && testOnly.every((m) => m.is_test === 1));

    // --- Admin changes the masking style; new test SMS use it; disabling test mode blocks test sends ---
    await admin.req('/api/settings/test_mode', { method: 'PUT', body: { maskChar: '#', label: 'DEMO ONLY' } });
    const hashSend = await portal.req('/api/portal/test-sms/send', { method: 'POST', body: { senderId: 'ATBANK', recipients: ['+251911500030'], text: 'Pay 99 ETB' } });
    assert.equal(hashSend.data.finalText, '[DEMO ONLY] Pay ## ##');
    const adminPrev = await admin.req('/api/test-mode/preview', { method: 'POST', body: { text: 'ETB 10', config: { maskStyle: 'per_digit' } } });
    assert.equal(adminPrev.data.preview, '[DEMO ONLY] ### ##');
    await admin.req('/api/settings/test_mode', { method: 'PUT', body: { enabled: false } });
    const disabled = await portal.req('/api/portal/test-sms/send', { method: 'POST', body: { senderId: 'ATBANK', recipients: ['+251911500031'], text: 'x' } });
    assert.equal(disabled.status, 403);
    assert.equal(disabled.data.code, 'TEST_MODE_DISABLED');

    // Admin billing type change propagates to sub-companies and the portal
    const unknownSetting = await admin.req('/api/settings/not_a_group', { method: 'PUT', body: { a: 1 } });
    assert.equal(unknownSetting.status, 404);
  } finally {
    await app.close();
    await smsc.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
