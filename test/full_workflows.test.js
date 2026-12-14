const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../backend/src/app');
const jobs = require('../backend/src/services/jobs');

async function reqJson(baseUrl, pathStr, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers['Cookie'] = cookie;
  const res = await fetch(`${baseUrl}${pathStr}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, headers: res.headers, data };
}

async function loginAs(baseUrl, username) {
  const res = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username, password: 'Admin123!' }
  });
  assert.equal(res.status, 200, `Login failed for ${username}`);
  return res.headers.get('set-cookie').split(';')[0];
}

test('Full backend workflows: Postpaid billing, payments, Unknown DLR approval, retry, jobs, reports, users', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smpp-full-'));
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dbPath: path.join(tmpDir, 'full.sqlite'),
    dataDir: tmpDir,
    uploadDir: path.join(tmpDir, 'uploads')
  });

  const addr = await app.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminCookie = await loginAs(baseUrl, 'admin');
    const amCookie = await loginAs(baseUrl, 'am_user');
    const opsCookie = await loginAs(baseUrl, 'ops_user');
    const foCookie = await loginAs(baseUrl, 'fo_user');
    const faCookie = await loginAs(baseUrl, 'fa_user');

    // 1. Onboard postpaid customer (AM), company (AM), sender ID + document (AM -> TO)
    const cust = await reqJson(baseUrl, '/api/customers', {
      method: 'POST',
      cookie: amCookie,
      body: { name: 'Postpaid Telecom Bank', billingType: 'postpaid', creditLimit: 5000, ratePerSegment: 0.5, status: 'active' }
    });
    assert.equal(cust.status, 201);
    const customerId = cust.data.customer.id;

    const comp = await reqJson(baseUrl, '/api/companies', {
      method: 'POST',
      cookie: amCookie,
      body: { customerId, name: 'Telecom Bank Digital', tin: 'TIN-POST-99', country: 'Ethiopia' }
    });
    assert.equal(comp.status, 201);
    const companyId = comp.data.company.id;

    const sid = await reqJson(baseUrl, '/api/sender-ids', {
      method: 'POST',
      cookie: amCookie,
      body: { companyId, value: 'TBANK', type: 'alphanumeric', submitNow: true }
    });
    assert.equal(sid.status, 201);
    const senderId = sid.data.senderId.id;

    // Upload supporting PDF document
    const docUpload = await reqJson(baseUrl, `/api/sender-ids/${senderId}/documents`, {
      method: 'POST',
      cookie: amCookie,
      body: {
        fileName: 'auth-letter.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4 sample authorization').toString('base64')
      }
    });
    assert.equal(docUpload.status, 201);

    // TO reviews and approves sender ID
    const review = await reqJson(baseUrl, `/api/sender-ids/${senderId}/transition`, {
      method: 'POST',
      cookie: opsCookie,
      body: { action: 'review' }
    });
    assert.equal(review.status, 200);
    const approveSid = await reqJson(baseUrl, `/api/sender-ids/${senderId}/transition`, {
      method: 'POST',
      cookie: opsCookie,
      body: { action: 'approve' }
    });
    assert.equal(approveSid.data.senderId.status, 'active');

    // Create application with a LIVE key and activate (test keys never bill; see test_mode.test.js)
    const appRes = await reqJson(baseUrl, '/api/applications', {
      method: 'POST',
      cookie: opsCookie,
      body: {
        customerId,
        companyId,
        name: 'TBank Mobile Alerts',
        allowedSenderIds: [senderId],
        activateNow: true,
        testFlag: false
      }
    });
    assert.equal(appRes.status, 201);
    const { apiKey, apiSecret } = appRes.data.credentials;

    // 2. Send a 2-segment message (170 chars GSM-7 -> 2 segments * 0.50 = 1.00)
    const send2Seg = await reqJson(baseUrl, '/v1/sms/bulk', {
      method: 'POST',
      body: {
        apiKey,
        apiSecret,
        senderId: 'TBANK',
        recipients: ['+251911220001'],
        text: 'X'.repeat(170)
      }
    });
    assert.equal(send2Seg.status, 200);
    assert.equal(send2Seg.data.segmentsPerRecipient, 2);

    // Insert a submitted message older than 48h and run dlr_sweep -> Unknown, then TO resolves Delivered -> FA approves
    const oldTs = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    const unkInsert = app.db.run(
      `INSERT INTO sms_messages (message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, status, billing_state, unit_rate, submitted_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '+251911220002', 'Pending test', 'gsm7', 1, 'submitted', 'none', 0.5, ?, ?, ?)`,
      ['MSG_STALE_1', customerId, appRes.data.application.id, senderId, companyId, oldTs, oldTs, oldTs]
    );
    const staleId = Number(unkInsert.lastInsertRowid);

    const sweep = jobs.runDlrSweep(app.db);
    assert.equal(sweep.markedUnknown, 1);

    // Tech Ops initiates Unknown -> Delivered (requires FA approval -> HTTP 202)
    const reqResolve = await reqJson(baseUrl, `/api/sms/messages/${staleId}/resolve`, {
      method: 'POST',
      cookie: opsCookie,
      body: { targetStatus: 'delivered', reason: 'Operator confirmed delivery by phone' }
    });
    assert.equal(reqResolve.status, 202);
    assert.equal(reqResolve.data.pendingApproval, true);

    // FA approves -> becomes delivered + accrued unbilled (0.50)
    const faApproveRes = await reqJson(baseUrl, `/api/sms/messages/${staleId}/approve-resolution`, {
      method: 'POST',
      cookie: faCookie,
      body: {}
    });
    assert.equal(faApproveRes.status, 200);
    assert.equal(faApproveRes.data.message.status, 'delivered');
    assert.equal(faApproveRes.data.message.billed_amount, 0.5);

    // 3. Postpaid Billing Cycle (FO creates Draft -> FA approves -> FA issues -> FO records payment -> FA approves -> Paid)
    const today = new Date().toISOString().slice(0, 10);
    const cycleRes = await reqJson(baseUrl, '/api/billing/billing-cycle/run', {
      method: 'POST',
      cookie: foCookie,
      body: { periodStart: '2020-01-01', periodEnd: today, customerId }
    });
    assert.equal(cycleRes.status, 201);
    assert.equal(cycleRes.data.count, 1);
    const inv = cycleRes.data.invoices[0];
    assert.equal(inv.subtotal, 1.5); // 1.00 (2 segs) + 0.50 (1 seg)
    assert.equal(inv.status, 'draft');

    // FO cannot approve invoice (RBAC check)
    const foApproveForbidden = await reqJson(baseUrl, `/api/billing/invoices/${inv.id}/approve`, {
      method: 'POST',
      cookie: foCookie,
      body: {}
    });
    assert.equal(foApproveForbidden.status, 403);

    // FA approves and issues
    const invApproved = await reqJson(baseUrl, `/api/billing/invoices/${inv.id}/approve`, {
      method: 'POST',
      cookie: faCookie,
      body: {}
    });
    assert.equal(invApproved.data.invoice.status, 'approved');

    const invIssued = await reqJson(baseUrl, `/api/billing/invoices/${inv.id}/issue`, {
      method: 'POST',
      cookie: faCookie,
      body: {}
    });
    assert.equal(invIssued.data.invoice.status, 'issued');

    // Record payment (FO) and approve (FA)
    const payRec = await reqJson(baseUrl, '/api/billing/payments', {
      method: 'POST',
      cookie: foCookie,
      body: {
        customerId,
        amount: invIssued.data.invoice.total,
        method: 'Bank transfer',
        appliedType: 'invoice_payment',
        appliedInvoiceId: inv.id,
        reference: 'FT-998811'
      }
    });
    assert.equal(payRec.status, 201);

    const payApp = await reqJson(baseUrl, `/api/billing/payments/${payRec.data.payment.id}/approve`, {
      method: 'POST',
      cookie: faCookie,
      body: {}
    });
    assert.equal(payApp.status, 200);
    assert.equal(payApp.data.payment.status, 'approved');

    const invAfterPay = await reqJson(baseUrl, `/api/billing/invoices/${inv.id}`, { cookie: foCookie });
    assert.equal(invAfterPay.data.invoice.status, 'paid');

    // 4. Retry failed message + retry limit
    const failInsert = app.db.run(
      `INSERT INTO sms_messages (message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, status, billing_state, unit_rate, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '+251911220003', 'Retry test', 'gsm7', 1, 'failed', 'none', 0.5, ?, ?)`,
      ['MSG_FAIL_1', customerId, appRes.data.application.id, senderId, companyId, today, today]
    );
    const failId = Number(failInsert.lastInsertRowid);
    const retryRes = await reqJson(baseUrl, `/api/sms/messages/${failId}/retry`, {
      method: 'POST',
      cookie: opsCookie,
      body: {}
    });
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.message.retry_of, failId);
    assert.equal(retryRes.data.message.status, 'delivered');

    // 5. Dashboard, Global Search, Reports, Statements, Audit Log, Users Deactivation
    const dash = await reqJson(baseUrl, '/api/dashboard?period=30d', { cookie: adminCookie });
    assert.equal(dash.status, 200);
    assert.ok(dash.data.traffic.delivered >= 3);

    const search = await reqJson(baseUrl, '/api/search?q=TBANK', { cookie: adminCookie });
    assert.equal(search.status, 200);
    assert.ok(search.data.results.senderIds.length >= 1);

    const rep = await reqJson(baseUrl, '/api/reports/sms', { cookie: adminCookie });
    assert.equal(rep.status, 200);
    assert.ok(rep.data.rows.length >= 1);

    const stmt = await reqJson(baseUrl, `/api/billing/statements?customerId=${customerId}&periodStart=2020-01-01&periodEnd=${today}`, {
      cookie: foCookie
    });
    assert.equal(stmt.status, 200);
    assert.equal(stmt.data.statement.deliveredSegments, 4); // 2 + 1 + 1

    const audit = await reqJson(baseUrl, '/api/audit-log?limit=20', { cookie: adminCookie });
    assert.equal(audit.status, 200);
    assert.ok(audit.data.total > 5);

    // Deactivate user revokes session immediately
    const deact = await reqJson(baseUrl, '/api/users/2/deactivate', {
      method: 'POST',
      cookie: adminCookie,
      body: { status: 'disabled' }
    });
    assert.equal(deact.status, 200);
    const amMeAfter = await reqJson(baseUrl, '/api/auth/me', { cookie: amCookie });
    assert.equal(amMeAfter.status, 401);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
