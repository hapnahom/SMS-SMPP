const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const smpp = require('smpp');

const { createApp } = require('../backend/src/app');
const { analyzeMessage } = require('../backend/src/utils/segmentation');
const { normalizePhone, validateSenderIdFormat, detectSenderIdType } = require('../backend/src/utils/phone');

function startMockSmppServer() {
  return new Promise((resolve) => {
    const receivedSubmits = [];
    const server = smpp.createServer((session) => {
      session.on('bind_transceiver', (pdu) => {
        session.send(pdu.response());
      });
      session.on('submit_sm', (pdu) => {
        const msgId = `SMSC_${receivedSubmits.length + 1}`;
        receivedSubmits.push({
          source: pdu.source_addr,
          destination: pdu.destination_addr,
          text: pdu.short_message && pdu.short_message.message ? pdu.short_message.message : String(pdu.short_message)
        });
        session.send(pdu.response({ message_id: msgId }));

        // Emit real deliver_sm DLR after submit
        setTimeout(() => {
          const isFail = String(pdu.destination_addr).endsWith('9999');
          const stat = isFail ? 'UNDELIV' : 'DELIVRD';
          const errCode = isFail ? '027' : '000';
          session.deliver_sm({
            source_addr: pdu.destination_addr,
            destination_addr: pdu.source_addr,
            esm_class: 4,
            short_message: `id:${msgId} sub:001 dlvrd:${isFail ? '000' : '001'} submit date:2612031200 done date:2612031201 stat:${stat} err:${errCode} text:test`
          });
        }, 40);
      });
    });

    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        receivedSubmits,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function reqJson(baseUrl, pathStr, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers['Cookie'] = cookie;
  const res = await fetch(`${baseUrl}${pathStr}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, headers: res.headers, data };
}

test('GSM-7 and UCS-2 segmentation and sender ID validation', () => {
  const gsm1 = analyzeMessage('Hello world');
  assert.equal(gsm1.encoding, 'gsm7');
  assert.equal(gsm1.segments, 1);

  const gsm2 = analyzeMessage('A'.repeat(161));
  assert.equal(gsm2.encoding, 'gsm7');
  assert.equal(gsm2.segments, 2);

  const ucs = analyzeMessage('ሰላም Ethiopia');
  assert.equal(ucs.encoding, 'ucs2');
  assert.equal(ucs.segments, 1);

  assert.equal(normalizePhone('251911223344').normalized, '+251911223344');
  assert.equal(normalizePhone('bad').valid, false);

  assert.equal(detectSenderIdType('6301'), 'numeric');
  assert.equal(detectSenderIdType('HORIZON'), 'alphanumeric');
  assert.equal(validateSenderIdFormat('6301', 'numeric'), null);
  assert.equal(validateSenderIdFormat('HORIZON', 'alphanumeric'), null);
  assert.notEqual(validateSenderIdFormat('123', 'numeric'), null);
});

test('End-to-end sample customer, companies, numeric/company-name sender IDs, SMPP pool, and billing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smpp-test-'));
  const mockSmpp = await startMockSmppServer();
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dbPath: path.join(tmpDir, 'test.sqlite'),
    dataDir: tmpDir
  });

  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Health check
    const health = await reqJson(baseUrl, '/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');
    assert.equal(health.data.db, 'ok');

    // 2. Login as Super Admin
    const login = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin123!' }
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    // 3. Verify sample customer & multiple companies exist
    const listCust = await reqJson(baseUrl, '/api/customers', { cookie });
    assert.equal(listCust.status, 200);
    assert.ok(listCust.data.customers.some((c) => c.name === 'Ethio Horizon Group' && c.companies_count === 2));

    // 4. Create new customer + 2 companies managed inside it
    const createCust = await reqJson(baseUrl, '/api/customers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Acme Holdings',
        billingType: 'prepaid',
        industry: 'Banks',
        ratePerSegment: 0.5,
        initialBalance: 100,
        status: 'active'
      }
    });
    assert.equal(createCust.status, 201);
    const customerId = createCust.data.customer.id;

    const compA = await reqJson(baseUrl, '/api/companies', {
      method: 'POST',
      cookie,
      body: { customerId, name: 'Acme Retail', tin: 'TIN-TEST-1', country: 'Ethiopia' }
    });
    const compB = await reqJson(baseUrl, '/api/companies', {
      method: 'POST',
      cookie,
      body: { customerId, name: 'Acme Microfinance', tin: 'TIN-TEST-2', country: 'Ethiopia' }
    });
    assert.equal(compA.status, 201);
    assert.equal(compB.status, 201);

    // 5. Configure numeric Sender ID (7788) and Company Name Sender ID (ACMEBANK)
    const sidNum = await reqJson(baseUrl, '/api/sender-ids', {
      method: 'POST',
      cookie,
      body: { companyId: compA.data.company.id, value: '7788', type: 'numeric', activateNow: true }
    });
    const sidName = await reqJson(baseUrl, '/api/sender-ids', {
      method: 'POST',
      cookie,
      body: { companyId: compB.data.company.id, value: 'ACMEBANK', type: 'alphanumeric', activateNow: true }
    });
    assert.equal(sidNum.status, 201);
    assert.equal(sidNum.data.senderId.status, 'active');
    assert.equal(sidName.status, 201);
    assert.equal(sidName.data.senderId.status, 'active');

    // 6. Configure Application + API credentials for both Sender IDs
    const appRes = await reqJson(baseUrl, '/api/applications', {
      method: 'POST',
      cookie,
      body: {
        customerId,
        name: 'Acme Unified API',
        allowedSenderIds: [sidNum.data.senderId.id, sidName.data.senderId.id],
        activateNow: true,
        testFlag: false
      }
    });
    assert.equal(appRes.status, 201);
    const { apiKey, apiSecret } = appRes.data.credentials;
    assert.ok(apiKey && apiSecret);

    // 7. Configure SMPP route pointing to local mock SMPP server & wait for bind
    const routeRes = await reqJson(baseUrl, '/api/smpp-routes', {
      method: 'POST',
      cookie,
      body: {
        name: 'Local Mock SMSC',
        host: '127.0.0.1',
        port: mockSmpp.port,
        systemId: 'mock',
        password: 'mock',
        bindType: 'transceiver',
        enabled: true
      }
    });
    assert.equal(routeRes.status, 201);

    await new Promise((r) => setTimeout(r, 150));
    assert.ok(app.smppPool.getBoundEntry(), 'Expected pooled SMPP route to bind');

    // 8. Send bulk SMS via Customer API v1 using Company Name sender ID (1 valid delivered, 1 valid failed via 9999, 1 invalid rejected)
    const bulkRes = await reqJson(baseUrl, '/v1/sms/bulk', {
      method: 'POST',
      body: {
        apiKey,
        apiSecret,
        senderId: 'ACMEBANK',
        recipients: ['+251911000001', '+251911009999', 'invalid-phone'],
        text: 'Welcome to Acme!'
      }
    });
    assert.equal(bulkRes.status, 200);
    assert.equal(bulkRes.data.senderId, 'ACMEBANK');
    assert.equal(bulkRes.data.recipientCount, 3);

    // Wait for deliver_sm DLRs from mock SMSC
    await new Promise((r) => setTimeout(r, 200));

    // Verify billing: 100 initial - 0.50 (1 delivered) = 99.50; failed (+251911009999) and rejected never charged!
    const custAfter = await reqJson(baseUrl, `/api/customers/${customerId}`, { cookie });
    assert.equal(custAfter.data.billingAccount.balance, 99.5);

    const msgsRes = await reqJson(baseUrl, `/api/sms/messages?customerId=${customerId}`, { cookie });
    const byRecipient = Object.fromEntries(msgsRes.data.messages.map((m) => [m.recipient, m]));
    assert.equal(byRecipient['+251911000001'].status, 'delivered');
    assert.equal(byRecipient['+251911000001'].billed_amount, 0.5);
    assert.equal(byRecipient['+251911009999'].status, 'failed');
    assert.equal(byRecipient['+251911009999'].billing_state, 'released');
    assert.equal(byRecipient['invalid-phone'].status, 'rejected');

    // 9. Verify RBAC: management user cannot create customers
    const mgmtLogin = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'mgmt_user', password: 'Admin123!' }
    });
    const mgmtCookie = mgmtLogin.headers.get('set-cookie').split(';')[0];
    const forbiddenCreate = await reqJson(baseUrl, '/api/customers', {
      method: 'POST',
      cookie: mgmtCookie,
      body: { name: 'Blocked Customer', billingType: 'prepaid' }
    });
    assert.equal(forbiddenCreate.status, 403);
  } finally {
    await app.close();
    await mockSmpp.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
