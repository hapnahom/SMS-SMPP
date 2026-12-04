const fs = require('fs');
const path = require('path');
const { validateSenderIdFormat, detectSenderIdType } = require('../utils/phone');
const { generateId } = require('../utils/crypto');
const { recordAudit } = require('../services/audit');
const { createNotification } = require('../services/notifications');
const { hasPermission, requirePermission } = require('../middleware/auth');
const { HttpError, readJsonBody, sendJson } = require('../http/router');

function logSenderHistory(db, senderId, fromStatus, toStatus, actorId, reason = '') {
  db.run(
    `INSERT INTO sender_id_history (sender_id_id, from_status, to_status, actor_id, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [senderId, fromStatus || null, toStatus, actorId || null, reason || '', new Date().toISOString()]
  );
}

function registerSenderIdRoutes(router, { db }) {
  router.get('/api/sender-ids', async (ctx) => {
    requirePermission(ctx, 'sender_id:read');
    const sp = ctx.url.searchParams;
    const customerId = sp.get('customerId');
    const companyId = sp.get('companyId');
    const status = sp.get('status');
    const type = sp.get('type');
    const operator = String(sp.get('operator') || '').trim();
    const dateFrom = String(sp.get('dateFrom') || '').trim();
    const dateTo = String(sp.get('dateTo') || '').trim();
    const search = String(sp.get('search') || '').trim().toLowerCase();

    const where = [];
    const params = [];
    if (customerId) {
      where.push('(co.customer_id = ? OR cu.id = ?)');
      params.push(Number(customerId), Number(customerId));
    }
    if (companyId) {
      where.push('s.company_id = ?');
      params.push(Number(companyId));
    }
    if (status) { where.push('s.status = ?'); params.push(status); }
    if (type) { where.push('s.type = ?'); params.push(type); }
    if (operator) { where.push('LOWER(s.operators_json) LIKE ?'); params.push(`%${operator.toLowerCase()}%`); }
    if (dateFrom) { where.push('s.created_at >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('s.created_at <= ?'); params.push(dateTo + 'T23:59:59.999Z'); }
    if (search) {
      where.push('(LOWER(s.value) LIKE ? OR LOWER(co.name) LIKE ? OR LOWER(cu.name) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const senderIds = db.query(
      `SELECT s.*, co.name AS company_name, co.customer_id, cu.name AS customer_name,
              COALESCE(pc.name, cu.name) AS parent_company_name,
              (SELECT COUNT(*) FROM application_sender_ids asi WHERE asi.sender_id_id = s.id AND asi.allowed = 1) AS apps_count,
              (SELECT COUNT(*) FROM sms_messages m WHERE m.sender_id_id = s.id) AS sms_count
       FROM sender_ids s
       JOIN companies co ON co.id = s.company_id
       JOIN customers cu ON cu.id = co.customer_id
       LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
       ${clause}
       ORDER BY s.id DESC`,
      params
    );

    sendJson(ctx.res, 200, { senderIds });
  });

  router.post('/api/sender-ids', async (ctx) => {
    const actor = requirePermission(ctx, 'sender_id:request');
    const body = await readJsonBody(ctx.req);

    let companyId = body.companyId ? Number(body.companyId) : null;
    const customerId = body.customerId ? Number(body.customerId) : null;
    const value = String(body.value || '').trim();
    const type = body.type || detectSenderIdType(value);
    const operators = Array.isArray(body.operators) && body.operators.length > 0 ? body.operators : ['Ethio Telecom'];

    if (!companyId && customerId) {
      const cust = db.get('SELECT * FROM customers WHERE id = ?', [customerId]);
      if (!cust) throw new HttpError(404, 'Customer not found');
      if (cust.linked_company_id) {
        companyId = cust.linked_company_id;
      } else {
        const existingComp = db.get('SELECT id FROM companies WHERE customer_id = ? ORDER BY id ASC LIMIT 1', [cust.id]);
        if (existingComp) {
          companyId = existingComp.id;
        } else {
          const now = new Date().toISOString();
          const cRes = db.run(
            `INSERT INTO companies (customer_id, name, tin, city, country, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
            [cust.id, cust.name, cust.tin || `TIN-${cust.reference}`, cust.city || '', cust.country || 'Ethiopia', now, now]
          );
          companyId = Number(cRes.lastInsertRowid);
          db.run('UPDATE customers SET linked_company_id = ? WHERE id = ?', [companyId, cust.id]);
        }
      }
    }

    if (!companyId || !value) {
      throw new HttpError(400, 'Customer/Company and Sender ID value are required');
    }

    const company = db.get('SELECT * FROM companies WHERE id = ?', [companyId]);
    if (!company) throw new HttpError(404, 'Company not found');

    const formatErr = validateSenderIdFormat(value, type);
    if (formatErr) throw new HttpError(400, formatErr, 'INVALID_SENDER_FORMAT');

    const sameCompanyDup = db.get('SELECT id FROM sender_ids WHERE company_id = ? AND LOWER(value) = LOWER(?)', [companyId, value]);
    if (sameCompanyDup) {
      throw new HttpError(409, `Sender ID "${value}" already exists for this company`, 'DUPLICATE_SENDER_ID');
    }

    const crossCompanyDup = db.get(
      `SELECT s.id, co.name AS company_name FROM sender_ids s JOIN companies co ON co.id = s.company_id
       WHERE s.company_id != ? AND LOWER(s.value) = LOWER(?)`,
      [companyId, value]
    );
    if (crossCompanyDup && !body.overrideDuplicate) {
      throw new HttpError(
        409,
        `Sender ID "${value}" is already registered to "${crossCompanyDup.company_name}"`,
        'CROSS_COMPANY_DUPLICATE'
      );
    }
    if (crossCompanyDup && body.overrideDuplicate) {
      requirePermission(ctx, 'sender_id:override_duplicate');
      if (!body.overrideReason) {
        throw new HttpError(400, 'Override reason is required for duplicate sender ID');
      }
    }

    let initialStatus = 'draft';
    if (body.activateNow && hasPermission(actor, 'sender_id:approve')) {
      initialStatus = 'active';
    } else if (body.submitNow) {
      initialStatus = 'submitted';
    }

    const now = new Date().toISOString();
    const senderId = db.transaction(() => {
      const res = db.run(
        `INSERT INTO sender_ids (company_id, value, type, status, operators_json, requested_by, reviewed_by, requested_at, activated_at, expiry_date, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          companyId,
          value,
          type,
          initialStatus,
          JSON.stringify(operators),
          actor.id,
          initialStatus === 'active' ? actor.id : null,
          initialStatus !== 'draft' ? now : null,
          initialStatus === 'active' ? now : null,
          body.expiryDate || null,
          body.notes || '',
          now,
          now
        ]
      );
      const id = Number(res.lastInsertRowid);
      logSenderHistory(db, id, null, initialStatus, actor.id, body.overrideReason || body.notes || 'Created');

      if (initialStatus === 'submitted') {
        createNotification(db, {
          targetRole: 'tech_ops',
          type: 'sender_id_review',
          title: 'New Sender ID Request',
          message: `Sender ID "${value}" (${type}) submitted for ${company.name}`,
          link: `/sender-ids/${id}`,
          entityType: 'sender_id',
          entityId: id
        });
      }

      const created = db.get('SELECT * FROM sender_ids WHERE id = ?', [id]);
      recordAudit(db, {
        actorId: actor.id,
        actorUsername: actor.username,
        entityType: 'sender_id',
        entityId: id,
        action: 'create',
        after: created,
        reason: body.overrideReason || ''
      });
      return created;
    });

    sendJson(ctx.res, 201, { senderId });
  });

  router.get('/api/sender-ids/:id', async (ctx) => {
    requirePermission(ctx, 'sender_id:read');
    const id = Number(ctx.params.id);
    const senderId = db.get(
      `SELECT s.*, co.name AS company_name, co.customer_id, cu.name AS customer_name
       FROM sender_ids s
       JOIN companies co ON co.id = s.company_id
       JOIN customers cu ON cu.id = co.customer_id
       WHERE s.id = ?`,
      [id]
    );
    if (!senderId) throw new HttpError(404, 'Sender ID not found');

    const history = db.query(
      `SELECT h.*, u.username AS actor_username, u.full_name AS actor_name
       FROM sender_id_history h
       LEFT JOIN users u ON u.id = h.actor_id
       WHERE h.sender_id_id = ?
       ORDER BY h.id DESC`,
      [id]
    );
    const documents = db.query('SELECT * FROM sender_id_documents WHERE sender_id_id = ? ORDER BY id DESC', [id]);
    const applications = db.query(
      `SELECT a.id, a.name, a.status FROM application_sender_ids asi
       JOIN applications a ON a.id = asi.application_id
       WHERE asi.sender_id_id = ? AND asi.allowed = 1`,
      [id]
    );

    sendJson(ctx.res, 200, { senderId, history, documents, applications });
  });

  router.post('/api/sender-ids/:id/transition', async (ctx) => {
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT * FROM sender_ids WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'Sender ID not found');

    const body = await readJsonBody(ctx.req);
    const action = String(body.action || '').trim();
    const reason = String(body.reason || '').trim();

    let actor;
    let nextStatus;
    const now = new Date().toISOString();

    if (action === 'submit') {
      actor = requirePermission(ctx, 'sender_id:request');
      nextStatus = 'submitted';
    } else if (action === 'review') {
      actor = requirePermission(ctx, 'sender_id:review');
      nextStatus = 'under_review';
    } else if (action === 'approve') {
      actor = requirePermission(ctx, 'sender_id:approve');
      nextStatus = 'active';
    } else if (action === 'reject') {
      actor = requirePermission(ctx, 'sender_id:approve');
      if (!reason) throw new HttpError(400, 'Rejection reason is required');
      nextStatus = 'rejected';
    } else if (action === 'suspend') {
      actor = requirePermission(ctx, 'sender_id:suspend');
      if (!reason) throw new HttpError(400, 'Suspension reason is required');
      nextStatus = 'suspended';
    } else if (action === 'reactivate') {
      actor = requirePermission(ctx, 'sender_id:suspend');
      nextStatus = 'active';
    } else if (action === 'expire') {
      actor = requirePermission(ctx, 'sender_id:suspend');
      nextStatus = 'expired';
    } else {
      throw new HttpError(400, `Unknown transition action: ${action}`);
    }

    db.transaction(() => {
      db.run(
        `UPDATE sender_ids
         SET status = ?,
             reviewed_by = CASE WHEN ? IN ('active', 'rejected', 'under_review') THEN ? ELSE reviewed_by END,
             requested_at = CASE WHEN ? = 'submitted' THEN ? ELSE requested_at END,
             activated_at = CASE WHEN ? = 'active' AND activated_at IS NULL THEN ? ELSE activated_at END,
             rejection_reason = CASE WHEN ? = 'rejected' THEN ? ELSE rejection_reason END,
             updated_at = ?
         WHERE id = ?`,
        [nextStatus, nextStatus, actor.id, nextStatus, now, nextStatus, now, nextStatus, reason, now, id]
      );
      logSenderHistory(db, id, existing.status, nextStatus, actor.id, reason || action);
    });

    const updated = db.get('SELECT * FROM sender_ids WHERE id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'sender_id',
      entityId: id,
      action: `transition_${action}`,
      before: { status: existing.status },
      after: { status: nextStatus },
      reason
    });

    sendJson(ctx.res, 200, { senderId: updated });
  });

  // Upload supporting document (base64 JSON payload: fileName, mimeType, contentBase64)
  router.post('/api/sender-ids/:id/documents', async (ctx) => {
    const actor = requirePermission(ctx, 'sender_id:request');
    const id = Number(ctx.params.id);
    const sender = db.get('SELECT * FROM sender_ids WHERE id = ?', [id]);
    if (!sender) throw new HttpError(404, 'Sender ID not found');

    const body = await readJsonBody(ctx.req, 8 * 1024 * 1024);
    const fileName = path.basename(String(body.fileName || 'document.pdf'));
    const ext = path.extname(fileName).toLowerCase();
    if (!['.pdf', '.jpg', '.jpeg', '.png'].includes(ext)) {
      throw new HttpError(400, 'Allowed file types: pdf, jpg, png');
    }
    const buf = Buffer.from(String(body.contentBase64 || ''), 'base64');
    if (buf.length === 0 || buf.length > 5 * 1024 * 1024) {
      throw new HttpError(400, 'Document must be between 1 byte and 5 MB');
    }

    const dir = path.join(ctx.config.uploadDir, 'sender-ids');
    fs.mkdirSync(dir, { recursive: true });
    const storedName = `${generateId('DOC')}${ext}`;
    const filePath = path.join(dir, storedName);
    fs.writeFileSync(filePath, buf);

    const now = new Date().toISOString();
    const res = db.run(
      `INSERT INTO sender_id_documents (sender_id_id, file_path, file_name, mime_type, file_size, uploaded_by, uploaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, filePath, fileName, body.mimeType || 'application/octet-stream', buf.length, actor.id, now]
    );
    const doc = db.get('SELECT * FROM sender_id_documents WHERE id = ?', [Number(res.lastInsertRowid)]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'sender_id',
      entityId: id,
      action: 'upload_document',
      after: { id: doc.id, fileName, fileSize: buf.length }
    });
    sendJson(ctx.res, 201, { document: doc });
  });

  router.get('/api/sender-ids/:id/documents/:docId', async (ctx) => {
    requirePermission(ctx, 'sender_id:read');
    const doc = db.get('SELECT * FROM sender_id_documents WHERE id = ? AND sender_id_id = ?', [
      Number(ctx.params.docId),
      Number(ctx.params.id)
    ]);
    if (!doc || !fs.existsSync(doc.file_path)) {
      throw new HttpError(404, 'Document not found');
    }
    ctx.res.writeHead(200, {
      'Content-Type': doc.mime_type || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${doc.file_name}"`
    });
    fs.createReadStream(doc.file_path).pipe(ctx.res);
  });
}

module.exports = { registerSenderIdRoutes };
