const { getSetting } = require('./settings');
const { createNotification } = require('./notifications');
const { recordAudit } = require('./audit');
const { resendSmsMessage, PENDING_STATUSES } = require('./sms');

function recordJobRun(db, jobName, status, summary) {
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO job_runs (job_name, last_run_at, status, summary_json)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(job_name) DO UPDATE SET last_run_at = excluded.last_run_at, status = excluded.status, summary_json = excluded.summary_json`,
    [jobName, now, status, JSON.stringify(summary || {})]
  );
}

function runDlrSweep(db, { nowDate = new Date() } = {}) {
  const billingCfg = getSetting(db, 'billing');
  const windowHours = Number(billingCfg.dlrWindowHours || 24);
  const cutoff = new Date(nowDate.getTime() - windowHours * 3600 * 1000).toISOString();
  const nowIso = nowDate.toISOString();

  const stale = db.query(
    `SELECT id, message_id FROM sms_messages
     WHERE status = 'submitted' AND COALESCE(submitted_at, created_at) <= ?`,
    [cutoff]
  );

  if (stale.length > 0) {
    db.transaction(() => {
      for (const m of stale) {
        db.run("UPDATE sms_messages SET status = 'unknown', updated_at = ? WHERE id = ?", [nowIso, m.id]);
        db.run(
          `INSERT INTO sms_status_history (sms_message_id, from_status, to_status, source, note, created_at)
           VALUES (?, 'submitted', 'unknown', 'job:dlr_sweep', ?, ?)`,
          [m.id, `DLR window (${windowHours}h) elapsed`, nowIso]
        );
      }
    });

    createNotification(db, {
      targetRole: 'tech_ops',
      type: 'pending_dlr',
      title: `${stale.length} Message(s) Marked Unknown`,
      message: `DLR window (${windowHours}h) expired; manual resolution required.`,
      link: '/sms'
    });
  }

  const summary = { markedUnknown: stale.length, cutoff };
  recordJobRun(db, 'dlr_sweep', 'ok', summary);
  return summary;
}

function runSenderExpirySweep(db, { nowDate = new Date() } = {}) {
  const today = nowDate.toISOString().slice(0, 10);
  const nowIso = nowDate.toISOString();

  const expired = db.query(
    `SELECT id, value, company_id FROM sender_ids
     WHERE status = 'active' AND expiry_date IS NOT NULL AND expiry_date != '' AND expiry_date < ?`,
    [today]
  );

  if (expired.length > 0) {
    db.transaction(() => {
      for (const s of expired) {
        db.run("UPDATE sender_ids SET status = 'expired', updated_at = ? WHERE id = ?", [nowIso, s.id]);
        db.run(
          `INSERT INTO sender_id_history (sender_id_id, from_status, to_status, actor_id, reason, created_at)
           VALUES (?, 'active', 'expired', NULL, 'Automatic expiry sweep', ?)`,
          [s.id, nowIso]
        );
        recordAudit(db, {
          actorUsername: 'system:expiry_sweep',
          entityType: 'sender_id',
          entityId: s.id,
          action: 'auto_expire',
          before: { status: 'active' },
          after: { status: 'expired' }
        });
      }
    });

    createNotification(db, {
      targetRole: 'account_manager',
      type: 'sender_expired',
      title: `${expired.length} Sender ID(s) Expired`,
      message: expired.map((s) => s.value).join(', '),
      link: '/sender-ids'
    });
  }

  const summary = { expiredCount: expired.length, date: today };
  recordJobRun(db, 'sender_expiry_sweep', 'ok', summary);
  return summary;
}

function runRollupSync(db) {
  const rows = db.query(`
    SELECT substr(created_at, 1, 10) AS date,
           COALESCE(customer_id, 0) AS customer_id,
           COALESCE(company_id, 0) AS company_id,
           COALESCE(application_id, 0) AS application_id,
           COALESCE(sender_id_id, 0) AS sender_id_id,
           COUNT(*) AS submitted,
           SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
           SUM(CASE WHEN status = 'unknown' THEN 1 ELSE 0 END) AS unknown,
           SUM(CASE WHEN status = 'delivered' THEN segments ELSE 0 END) AS billable_segments,
           SUM(CASE WHEN status = 'delivered' THEN billed_amount ELSE 0 END) AS revenue
    FROM sms_messages
    GROUP BY date, customer_id, company_id, application_id, sender_id_id
  `);

  db.transaction(() => {
    db.run('DELETE FROM daily_stats');
    for (const r of rows) {
      db.run(
        `INSERT INTO daily_stats (date, customer_id, company_id, application_id, sender_id_id, submitted, delivered, failed, rejected, unknown, billable_segments, revenue)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          r.date,
          r.customer_id,
          r.company_id,
          r.application_id,
          r.sender_id_id,
          r.submitted,
          r.delivered,
          r.failed,
          r.rejected,
          r.unknown,
          r.billable_segments || 0,
          Number((r.revenue || 0).toFixed(4))
        ]
      );
    }
  });

  const summary = { rollupRows: rows.length };
  recordJobRun(db, 'rollup_sync', 'ok', summary);
  return summary;
}

function runRetentionCleanup(db, { nowDate = new Date() } = {}) {
  const general = getSetting(db, 'general');
  const msgDays = Number(general.retentionMessagesDays || 90);
  const cutoffMsg = new Date(nowDate.getTime() - msgDays * 86400 * 1000).toISOString();

  const res = db.run(
    "UPDATE sms_messages SET text = '[redacted by retention policy]' WHERE created_at < ? AND text != '[redacted by retention policy]'",
    [cutoffMsg]
  );

  const summary = { redactedMessages: res.changes, cutoffMsg };
  recordJobRun(db, 'retention_cleanup', 'ok', summary);
  return summary;
}

/**
 * Automatically resends pending or not-delivered (failed) SMS messages
 * that have waited past the configured standard timeout thresholds.
 */
async function runAutoResendSweep(db, smppPool, { nowDate = new Date(), limit = 100, force = false, pendingMinutesOverride = null, failedSecondsOverride = null } = {}) {
  const msgCfg = getSetting(db, 'message');
  if (!force && msgCfg.autoResendEnabled === false) {
    const summary = { enabled: false, resentCount: 0, resentPending: 0, resentFailed: 0, skippedErrors: 0 };
    recordJobRun(db, 'auto_resend_sweep', 'skipped', summary);
    return summary;
  }

  const retryLimit = Number(msgCfg.retryLimit ?? 2);
  if (retryLimit <= 0 || !smppPool) {
    const summary = { enabled: Boolean(msgCfg.autoResendEnabled), resentCount: 0, resentPending: 0, resentFailed: 0, skippedErrors: 0 };
    recordJobRun(db, 'auto_resend_sweep', 'ok', summary);
    return summary;
  }

  const pendingMinutes = pendingMinutesOverride !== null ? Number(pendingMinutesOverride) : Number(msgCfg.pendingResendMinutes ?? 5);
  const failedSeconds = failedSecondsOverride !== null ? Number(failedSecondsOverride) : Number(msgCfg.failedResendDelaySeconds ?? msgCfg.retryBackoffSeconds ?? 60);

  const pendingCutoff = new Date(nowDate.getTime() - Math.max(0, pendingMinutes) * 60 * 1000).toISOString();
  const failedCutoff = new Date(nowDate.getTime() - Math.max(0, failedSeconds) * 1000).toISOString();

  const candidates = db.query(
    `SELECT m.id, m.message_id, m.status
     FROM sms_messages m
     JOIN customers cu ON cu.id = m.customer_id
     JOIN applications a ON a.id = m.application_id
     LEFT JOIN sender_ids s ON s.id = m.sender_id_id
     WHERE cu.status = 'active'
       AND a.status = 'active'
       AND COALESCE(s.status, 'active') = 'active'
       AND m.retry_count < ?
       AND COALESCE(m.error_code, '') != 'RESEND_SUPERSEDED'
       AND NOT EXISTS (SELECT 1 FROM sms_messages child WHERE child.retry_of = m.id)
       AND (
         (m.status IN ('accepted', 'queued', 'submitted', 'unknown') AND COALESCE(m.submitted_at, m.created_at) <= ?)
         OR
         (m.status = 'failed' AND COALESCE(m.updated_at, m.created_at) <= ?)
       )
     ORDER BY m.id ASC
     LIMIT ?`,
    [retryLimit, pendingCutoff, failedCutoff, Number(limit)]
  );

  let resentPending = 0;
  let resentFailed = 0;
  let skippedErrors = 0;
  const resentIds = [];

  for (const row of candidates) {
    const isPending = PENDING_STATUSES.includes(row.status);
    const reason = isPending
      ? `Auto-resend after ${pendingMinutes}m pending timeout`
      : `Auto-resend after ${failedSeconds}s failed delay`;
    try {
      const out = await resendSmsMessage(db, smppPool, row.id, { source: 'auto_resend', reason });
      resentIds.push(out.message.message_id);
      if (isPending) resentPending += 1;
      else resentFailed += 1;
    } catch (_) {
      skippedErrors += 1;
    }
  }

  const resentCount = resentPending + resentFailed;
  if (resentCount > 0) {
    createNotification(db, {
      targetRole: 'tech_ops',
      type: 'auto_resend',
      title: `Auto-Resent ${resentCount} SMS Message(s)`,
      message: `${resentPending} pending & ${resentFailed} failed message(s) resent per standard timeout policy.`,
      link: '/sms'
    });
    recordAudit(db, {
      actorUsername: 'system:auto_resend',
      entityType: 'jobs',
      entityId: 'auto_resend_sweep',
      action: 'auto_resend',
      after: { resentCount, resentPending, resentFailed, resentIds }
    });
  }

  const summary = {
    enabled: Boolean(msgCfg.autoResendEnabled),
    pendingMinutes,
    failedSeconds,
    pendingCutoff,
    failedCutoff,
    checkedCount: candidates.length,
    resentCount,
    resentPending,
    resentFailed,
    skippedErrors
  };
  recordJobRun(db, 'auto_resend_sweep', 'ok', summary);
  return summary;
}

async function runAllJobs(db, opts = {}) {
  const autoResendSweep = opts.smppPool
    ? await runAutoResendSweep(db, opts.smppPool, opts)
    : { skipped: true, reason: 'No SMPP pool provided' };

  return {
    dlrSweep: runDlrSweep(db, opts),
    senderExpirySweep: runSenderExpirySweep(db, opts),
    rollupSync: runRollupSync(db),
    retentionCleanup: runRetentionCleanup(db, opts),
    autoResendSweep
  };
}

module.exports = {
  runDlrSweep,
  runSenderExpirySweep,
  runRollupSync,
  runRetentionCleanup,
  runAutoResendSweep,
  runAllJobs
};
