const { generateId, toCsv } = require('../utils/crypto');
const { recordAudit } = require('../services/audit');
const { createNotification } = require('../services/notifications');
const { getSetting } = require('../services/settings');
const {
  addMessageHistory,
  commitBillingForMessage,
  releaseReservationForMessage,
  processDlr,
  updateBulkRequestStatus
} = require('../services/sms');
const jobs = require('../services/jobs');
const { hasPermission, requirePermission } = require('../middleware/auth');
const { HttpError, readJsonBody, sendJson, sendText } = require('../http/router');

function registerSmsOpsRoutes(router, { db }) {
  // Bulk Requests List & Detail
  router.get('/api/sms/bulk', async (ctx) => {
    requirePermission(ctx, 'sms:read');
    const rows = db.query(
      `SELECT b.*, c.name AS customer_name, a.name AS application_name, s.value AS sender_value,
              (SELECT COUNT(*) FROM sms_messages m WHERE m.bulk_request_id = b.id AND m.status = 'delivered') AS delivered_count,
              (SELECT COUNT(*) FROM sms_messages m WHERE m.bulk_request_id = b.id AND m.status IN ('failed', 'rejected')) AS failed_count,
              (SELECT COUNT(*) FROM sms_messages m WHERE m.bulk_request_id = b.id AND m.status IN ('accepted', 'queued', 'submitted', 'unknown')) AS pending_count
       FROM bulk_requests b
       JOIN customers c ON c.id = b.customer_id
       JOIN applications a ON a.id = b.application_id
       JOIN sender_ids s ON s.id = b.sender_id_id
       ORDER BY b.id DESC LIMIT 200`
    );
    sendJson(ctx.res, 200, { bulkRequests: rows });
  });

  router.get('/api/sms/bulk/:id', async (ctx) => {
    requirePermission(ctx, 'sms:read');
    const idParam = ctx.params.id;
    const bulk = /^\d+$/.test(idParam)
      ? db.get('SELECT * FROM bulk_requests WHERE id = ?', [Number(idParam)])
      : db.get('SELECT * FROM bulk_requests WHERE bulk_code = ?', [idParam]);
    if (!bulk) throw new HttpError(404, 'Bulk request not found');

    const messages = db.query(
      `SELECT m.*, s.value AS sender_value FROM sms_messages m
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       WHERE m.bulk_request_id = ? ORDER BY m.id ASC`,
      [bulk.id]
    );

    if (ctx.url.searchParams.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'message_id', label: 'Message ID' },
          { key: 'recipient', label: 'Recipient' },
          { key: 'segments', label: 'Segments' },
          { key: 'status', label: 'Status' },
          { key: 'error_code', label: 'Error Code' },
          { key: 'billed_amount', label: 'Billed' }
        ],
        messages
      );
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': `attachment; filename="bulk-${bulk.bulk_code}.csv"`
      });
      return;
    }

    sendJson(ctx.res, 200, { bulk, messages });
  });

  // Retry failed SMS (Ops / Super Admin)
  router.post('/api/sms/messages/:id/retry', async (ctx) => {
    const actor = requirePermission(ctx, 'sms:retry');
    const id = Number(ctx.params.id);
    const orig = db.get(
      `SELECT m.*, s.value AS sender_value, s.status AS sender_status
       FROM sms_messages m LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       WHERE m.id = ?`,
      [id]
    );
    if (!orig) throw new HttpError(404, 'Message not found');
    if (orig.status !== 'failed') {
      throw new HttpError(400, 'Only failed messages can be retried');
    }

    const msgSettings = getSetting(db, 'message');
    const retryLimit = Number(msgSettings.retryLimit ?? 2);
    if (orig.retry_count >= retryLimit) {
      throw new HttpError(400, `Retry limit (${retryLimit}) exhausted`, 'RETRY_LIMIT_EXCEEDED');
    }

    const now = new Date().toISOString();
    const newMsgId = generateId('MSG');
    const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [orig.customer_id]);
    const reserveAmt = account && account.type === 'prepaid' ? Number((orig.segments * orig.unit_rate).toFixed(4)) : 0;

    if (account && account.type === 'prepaid' && account.balance < reserveAmt) {
      throw new HttpError(402, 'Insufficient prepaid balance for retry');
    }

    let retryRowId;
    db.transaction(() => {
      db.run('UPDATE sms_messages SET retry_count = retry_count + 1, updated_at = ? WHERE id = ?', [now, orig.id]);
      if (account && account.type === 'prepaid' && reserveAmt > 0) {
        const newBal = Number((account.balance - reserveAmt).toFixed(4));
        db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBal, now, account.id]);
        db.run(
          `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
           VALUES (?, ?, ?, 'reservation', ?, ?, 'sms_retry', ?, 'Prepaid reservation for retry', ?, ?)`,
          [generateId('LED'), account.id, orig.customer_id, -reserveAmt, newBal, newMsgId, actor.id, now]
        );
      }

      const res = db.run(
        `INSERT INTO sms_messages (bulk_request_id, message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, category, status, billing_state, unit_rate, reserved_amount, retry_count, retry_of, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)`,
        [
          orig.bulk_request_id,
          newMsgId,
          orig.customer_id,
          orig.application_id,
          orig.sender_id_id,
          orig.company_id,
          orig.recipient,
          orig.text,
          orig.encoding,
          orig.segments,
          orig.category,
          reserveAmt > 0 ? 'reserved' : 'none',
          orig.unit_rate,
          reserveAmt,
          orig.retry_count + 1,
          orig.id,
          now,
          now
        ]
      );
      retryRowId = Number(res.lastInsertRowid);
      addMessageHistory(db, retryRowId, 'accepted', 'queued', `retry:${actor.username}`, `Retry of ${orig.message_id}`);
    });

    const useSandbox = !ctx.smppPool.getBoundEntry();
    const smppRes = await ctx.smppPool.submitViaPool({
      sourceAddr: orig.sender_value,
      destinationAddr: orig.recipient,
      shortMessage: orig.text,
      sandbox: useSandbox
    });

    const ts = new Date().toISOString();
    db.run(
      `UPDATE sms_messages SET status = 'submitted', smsc_message_id = ?, smpp_route_id = ?, submitted_at = ?, updated_at = ? WHERE id = ?`,
      [smppRes.messageId, smppRes.routeId || null, ts, ts, retryRowId]
    );
    addMessageHistory(db, retryRowId, 'queued', 'submitted', smppRes.sandbox ? 'sandbox' : 'smpp', `SMSC ID: ${smppRes.messageId}`);

    if (smppRes.sandbox) {
      processDlr(db, {
        smscMessageId: smppRes.messageId,
        segmentNo: 1,
        receiptCode: 'DELIVRD',
        receiptText: `id:${smppRes.messageId} stat:DELIVRD err:000`,
        operatorTimestamp: ts,
        mappedStatus: 'delivered',
        rawPduRef: 'retry-sandbox'
      });
    }

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'sms_message',
      entityId: orig.id,
      action: 'retry',
      after: { retryMessageId: newMsgId }
    });

    sendJson(ctx.res, 200, { message: db.get('SELECT * FROM sms_messages WHERE id = ?', [retryRowId]) });
  });

  // Resolve Unknown DLR (Ops -> Failed immediately; Ops -> Delivered requires FA approval unless Super Admin)
  router.post('/api/sms/messages/:id/resolve', async (ctx) => {
    const id = Number(ctx.params.id);
    const msg = db.get('SELECT * FROM sms_messages WHERE id = ?', [id]);
    if (!msg) throw new HttpError(404, 'Message not found');
    if (msg.status !== 'unknown') {
      throw new HttpError(400, `Message status is "${msg.status}", expected "unknown"`);
    }

    const body = await readJsonBody(ctx.req);
    const targetStatus = String(body.targetStatus || '').toLowerCase();
    const reason = String(body.reason || '').trim();
    if (!['delivered', 'failed'].includes(targetStatus)) {
      throw new HttpError(400, 'targetStatus must be delivered or failed');
    }
    if (!reason) throw new HttpError(400, 'Resolution reason is required');

    const now = new Date().toISOString();

    if (targetStatus === 'failed') {
      const actor = requirePermission(ctx, 'sms:resolve_failed');
      db.transaction(() => {
        db.run(
          `UPDATE sms_messages SET status = 'failed', resolved_by = ?, resolved_reason = ?, updated_at = ? WHERE id = ?`,
          [actor.id, reason, now, id]
        );
        addMessageHistory(db, id, 'unknown', 'failed', `resolve:${actor.username}`, reason);
      });
      releaseReservationForMessage(db, id, `Unknown resolved to failed: ${reason}`);
      if (msg.bulk_request_id) updateBulkRequestStatus(db, msg.bulk_request_id);
      recordAudit(db, {
        actorId: actor.id,
        actorUsername: actor.username,
        entityType: 'sms_message',
        entityId: id,
        action: 'resolve_unknown_failed',
        reason
      });
      sendJson(ctx.res, 200, { message: db.get('SELECT * FROM sms_messages WHERE id = ?', [id]) });
      return;
    }

    // targetStatus === 'delivered'
    const actor = requirePermission(ctx, 'sms:resolve_delivered');
    if (actor.roleSlug === 'super_admin' || hasPermission(actor, 'sms:resolve_delivered_approve')) {
      db.transaction(() => {
        db.run(
          `UPDATE sms_messages SET status = 'delivered', delivered_at = ?, resolved_by = ?, resolved_reason = ?, pending_resolution_status = NULL, updated_at = ? WHERE id = ?`,
          [now, actor.id, reason, now, id]
        );
        addMessageHistory(db, id, 'unknown', 'delivered', `resolve:${actor.username}`, reason);
      });
      commitBillingForMessage(db, id);
      if (msg.bulk_request_id) updateBulkRequestStatus(db, msg.bulk_request_id);
      recordAudit(db, {
        actorId: actor.id,
        actorUsername: actor.username,
        entityType: 'sms_message',
        entityId: id,
        action: 'resolve_unknown_delivered',
        reason
      });
      sendJson(ctx.res, 200, { pendingApproval: false, message: db.get('SELECT * FROM sms_messages WHERE id = ?', [id]) });
      return;
    }

    // Tech Ops initiates pending approval for Finance Approver
    db.run(
      `UPDATE sms_messages SET pending_resolution_status = 'delivered', pending_resolution_by = ?, pending_resolution_reason = ?, updated_at = ? WHERE id = ?`,
      [actor.id, reason, now, id]
    );
    createNotification(db, {
      targetRole: 'finance_approver',
      type: 'unknown_resolution_approval',
      title: `Approve Unknown → Delivered (${msg.message_id})`,
      message: `Tech Ops (${actor.username}) requested Delivered resolution: ${reason}`,
      link: '/sms',
      entityType: 'sms_message',
      entityId: id
    });
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'sms_message',
      entityId: id,
      action: 'request_resolve_delivered',
      reason
    });
    sendJson(ctx.res, 202, { pendingApproval: true, message: db.get('SELECT * FROM sms_messages WHERE id = ?', [id]) });
  });

  // Finance Approver approves pending Unknown -> Delivered
  router.post('/api/sms/messages/:id/approve-resolution', async (ctx) => {
    const actor = requirePermission(ctx, 'sms:resolve_delivered_approve');
    const id = Number(ctx.params.id);
    const msg = db.get('SELECT * FROM sms_messages WHERE id = ?', [id]);
    if (!msg || msg.pending_resolution_status !== 'delivered') {
      throw new HttpError(400, 'No pending Delivered resolution found for this message');
    }

    const now = new Date().toISOString();
    db.transaction(() => {
      db.run(
        `UPDATE sms_messages
         SET status = 'delivered', delivered_at = ?, resolved_by = ?, resolved_reason = ?,
             pending_resolution_status = NULL, pending_resolution_by = NULL, updated_at = ?
         WHERE id = ?`,
        [now, actor.id, msg.pending_resolution_reason, now, id]
      );
      addMessageHistory(db, id, 'unknown', 'delivered', `approved:${actor.username}`, msg.pending_resolution_reason);
    });
    commitBillingForMessage(db, id);
    if (msg.bulk_request_id) updateBulkRequestStatus(db, msg.bulk_request_id);

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'sms_message',
      entityId: id,
      action: 'approve_resolve_delivered',
      reason: msg.pending_resolution_reason
    });

    sendJson(ctx.res, 200, { message: db.get('SELECT * FROM sms_messages WHERE id = ?', [id]) });
  });

  // Super Admin bulk resolve Unknown older than N days
  router.post('/api/sms/bulk-resolve', async (ctx) => {
    const actor = requirePermission(ctx, 'sms:bulk_resolve');
    const body = await readJsonBody(ctx.req);
    const olderThanDays = Number(body.olderThanDays ?? 7);
    const targetStatus = String(body.targetStatus || 'failed').toLowerCase();
    const reason = String(body.reason || '').trim();
    if (!['failed', 'delivered'].includes(targetStatus) || !reason) {
      throw new HttpError(400, 'targetStatus (failed|delivered) and reason are required');
    }

    const cutoff = new Date(Date.now() - olderThanDays * 86400 * 1000).toISOString();
    const targets = db.query("SELECT id FROM sms_messages WHERE status = 'unknown' AND created_at <= ?", [cutoff]);
    const now = new Date().toISOString();

    for (const row of targets) {
      if (targetStatus === 'failed') {
        db.run("UPDATE sms_messages SET status = 'failed', resolved_by = ?, resolved_reason = ?, updated_at = ? WHERE id = ?", [
          actor.id,
          reason,
          now,
          row.id
        ]);
        addMessageHistory(db, row.id, 'unknown', 'failed', `bulk:${actor.username}`, reason);
        releaseReservationForMessage(db, row.id, `Bulk resolved failed: ${reason}`);
      } else {
        db.run("UPDATE sms_messages SET status = 'delivered', delivered_at = ?, resolved_by = ?, resolved_reason = ?, updated_at = ? WHERE id = ?", [
          now,
          actor.id,
          reason,
          now,
          row.id
        ]);
        addMessageHistory(db, row.id, 'unknown', 'delivered', `bulk:${actor.username}`, reason);
        commitBillingForMessage(db, row.id);
      }
    }

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'sms_message',
      entityId: 'bulk',
      action: 'bulk_resolve',
      after: { count: targets.length, targetStatus, olderThanDays },
      reason
    });

    sendJson(ctx.res, 200, { resolvedCount: targets.length, targetStatus });
  });

  // Customer-facing DLR callback registration
  router.post('/v1/sms/:id/dlr', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const callbackUrl = String(body.callbackUrl || '').trim();
    if (!callbackUrl || !/^https?:\/\//i.test(callbackUrl)) {
      throw new HttpError(400, 'Valid HTTP/HTTPS callbackUrl is required');
    }
    const msg = db.get('SELECT id FROM sms_messages WHERE message_id = ?', [ctx.params.id]);
    if (!msg) throw new HttpError(404, 'Message not found');
    db.run('UPDATE sms_messages SET dlr_callback_url = ?, updated_at = ? WHERE id = ?', [
      callbackUrl,
      new Date().toISOString(),
      msg.id
    ]);
    sendJson(ctx.res, 200, { success: true, messageId: ctx.params.id, callbackUrl });
  });

  // Background Jobs status + manual trigger
  router.get('/api/jobs', async (ctx) => {
    requirePermission(ctx, 'dashboard:system_status');
    const runs = db.query('SELECT * FROM job_runs ORDER BY job_name ASC');
    sendJson(ctx.res, 200, { jobs: runs });
  });

  router.post('/api/jobs/run', async (ctx) => {
    const actor = requirePermission(ctx, 'dashboard:system_status');
    const body = await readJsonBody(ctx.req);
    const job = body.job || 'all';
    let result;
    if (job === 'dlr_sweep') result = jobs.runDlrSweep(db);
    else if (job === 'sender_expiry_sweep') result = jobs.runSenderExpirySweep(db);
    else if (job === 'rollup_sync') result = jobs.runRollupSync(db);
    else if (job === 'retention_cleanup') result = jobs.runRetentionCleanup(db);
    else result = jobs.runAllJobs(db);

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'jobs',
      entityId: job,
      action: 'run',
      after: result
    });
    sendJson(ctx.res, 200, { result });
  });
}

module.exports = { registerSmsOpsRoutes };
