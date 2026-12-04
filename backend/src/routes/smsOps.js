const { generateId, toCsv } = require('../utils/crypto');
const { recordAudit } = require('../services/audit');
const { createNotification } = require('../services/notifications');
const { getSetting } = require('../services/settings');
const {
  addMessageHistory,
  commitBillingForMessage,
  releaseReservationForMessage,
  processDlr,
  updateBulkRequestStatus,
  resendSmsMessage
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

  // Retry / Resend pending or failed SMS (Ops / Super Admin)
  router.post('/api/sms/messages/:id/retry', async (ctx) => {
    const actor = requirePermission(ctx, 'sms:retry');
    const id = Number(ctx.params.id);
    let body = {};
    try {
      body = await readJsonBody(ctx.req);
    } catch (_) {
      body = {};
    }

    const result = await resendSmsMessage(db, ctx.smppPool, id, {
      actor,
      reason: String(body.reason || '').trim(),
      source: 'manual'
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'sms_message',
      entityId: result.originalId,
      action: 'retry',
      after: { retryMessageId: result.message.message_id, previousStatus: result.previousStatus },
      reason: String(body.reason || '')
    });

    sendJson(ctx.res, 200, { message: result.message, originalMessageId: result.originalMessageId });
  });

  // Resend eligible pending / not-delivered messages using standard timeout settings
  router.post('/api/sms/messages/resend-eligible', async (ctx) => {
    const actor = requirePermission(ctx, 'sms:retry');
    let body = {};
    try {
      body = await readJsonBody(ctx.req);
    } catch (_) {
      body = {};
    }

    const result = await jobs.runAutoResendSweep(db, ctx.smppPool, {
      force: true,
      pendingMinutesOverride: body.pendingMinutes !== undefined ? Number(body.pendingMinutes) : null,
      failedSecondsOverride: body.failedSeconds !== undefined ? Number(body.failedSeconds) : null
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'jobs',
      entityId: 'auto_resend_sweep',
      action: 'manual_resend_eligible',
      after: result,
      reason: String(body.reason || 'Manual resend of eligible pending/failed messages')
    });

    sendJson(ctx.res, 200, { result });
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
    else if (job === 'auto_resend_sweep') result = await jobs.runAutoResendSweep(db, ctx.smppPool, { force: Boolean(body.force) });
    else result = await jobs.runAllJobs(db, { smppPool: ctx.smppPool });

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
