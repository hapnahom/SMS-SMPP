const { recordAudit } = require('../services/audit');
const { requirePermission } = require('../middleware/auth');
const { HttpError, readJsonBody, sendJson } = require('../http/router');

function registerCompanyRoutes(router, { db }) {
  router.get('/api/companies', async (ctx) => {
    requirePermission(ctx, 'company:read');
    const customerId = ctx.url.searchParams.get('customerId');
    const status = ctx.url.searchParams.get('status');
    const search = String(ctx.url.searchParams.get('search') || '').trim().toLowerCase();

    const where = [];
    const params = [];
    if (customerId) {
      where.push('co.customer_id = ?');
      params.push(Number(customerId));
    }
    if (status) {
      where.push('co.status = ?');
      params.push(status);
    }
    if (search) {
      where.push('(LOWER(co.name) LIKE ? OR LOWER(co.tin) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const companies = db.query(
      `SELECT co.*, cu.name AS customer_name, cu.reference AS customer_reference,
              (SELECT COUNT(*) FROM sender_ids s WHERE s.company_id = co.id) AS sender_ids_count,
              (SELECT COUNT(*) FROM applications a WHERE a.company_id = co.id) AS applications_count,
              (SELECT COUNT(*) FROM sms_messages m WHERE m.company_id = co.id) AS sms_count
       FROM companies co
       JOIN customers cu ON cu.id = co.customer_id
       ${clause}
       ORDER BY co.id DESC`,
      params
    );

    sendJson(ctx.res, 200, { companies });
  });

  router.post('/api/companies', async (ctx) => {
    const actor = requirePermission(ctx, 'company:write');
    const body = await readJsonBody(ctx.req);

    const customerId = Number(body.customerId);
    const name = String(body.name || '').trim();
    const tin = String(body.tin || '').trim();
    const country = String(body.country || 'Ethiopia').trim();

    if (!customerId || !name || !tin) {
      throw new HttpError(400, 'Customer, company name, and TIN are required');
    }

    const customer = db.get('SELECT id FROM customers WHERE id = ?', [customerId]);
    if (!customer) throw new HttpError(404, 'Parent customer not found');

    const dupTin = db.get('SELECT id FROM companies WHERE LOWER(tin) = LOWER(?)', [tin]);
    if (dupTin) throw new HttpError(409, 'A company with this TIN already exists');

    const now = new Date().toISOString();
    const company = db.transaction(() => {
      const res = db.run(
        `INSERT INTO companies (customer_id, name, tin, registration_no, address, city, country, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          customerId,
          name,
          tin,
          body.registrationNo || '',
          body.address || '',
          body.city || '',
          country,
          body.status === 'suspended' ? 'suspended' : 'active',
          now,
          now
        ]
      );
      const companyId = Number(res.lastInsertRowid);

      if (body.contact && body.contact.name) {
        db.run(
          `INSERT INTO company_contacts (company_id, name, role, email, phone, is_primary, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`,
          [
            companyId,
            body.contact.name,
            body.contact.role || '',
            body.contact.email || '',
            body.contact.phone || '',
            now
          ]
        );
      }

      const created = db.get('SELECT * FROM companies WHERE id = ?', [companyId]);
      recordAudit(db, {
        actorId: actor.id,
        actorUsername: actor.username,
        entityType: 'company',
        entityId: companyId,
        action: 'create',
        after: created
      });
      return created;
    });

    sendJson(ctx.res, 201, { company });
  });

  router.get('/api/companies/:id', async (ctx) => {
    requirePermission(ctx, 'company:read');
    const id = Number(ctx.params.id);
    const company = db.get(
      `SELECT co.*, cu.name AS customer_name, cu.reference AS customer_reference
       FROM companies co
       JOIN customers cu ON cu.id = co.customer_id
       WHERE co.id = ?`,
      [id]
    );
    if (!company) throw new HttpError(404, 'Company not found');

    const contacts = db.query('SELECT * FROM company_contacts WHERE company_id = ? ORDER BY is_primary DESC, id ASC', [id]);
    const senderIds = db.query('SELECT * FROM sender_ids WHERE company_id = ? ORDER BY id DESC', [id]);
    const applications = db.query('SELECT * FROM applications WHERE company_id = ? ORDER BY id DESC', [id]);
    const siblingCompanies = db.query(
      'SELECT id, name, tin, status FROM companies WHERE customer_id = ? AND id != ? ORDER BY name ASC',
      [company.customer_id, id]
    );

    sendJson(ctx.res, 200, {
      company,
      contacts,
      senderIds,
      applications,
      siblingCompanies
    });
  });

  router.put('/api/companies/:id', async (ctx) => {
    const actor = requirePermission(ctx, 'company:write');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT * FROM companies WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'Company not found');

    const body = await readJsonBody(ctx.req);
    const tin = body.tin !== undefined ? String(body.tin).trim() : existing.tin;
    const dupTin = db.get('SELECT id FROM companies WHERE LOWER(tin) = LOWER(?) AND id != ?', [tin, id]);
    if (dupTin) throw new HttpError(409, 'Another company already uses this TIN');

    const now = new Date().toISOString();
    db.run(
      `UPDATE companies
       SET name = ?, tin = ?, registration_no = ?, address = ?, city = ?, country = ?, updated_at = ?
       WHERE id = ?`,
      [
        body.name ?? existing.name,
        tin,
        body.registrationNo ?? existing.registration_no,
        body.address ?? existing.address,
        body.city ?? existing.city,
        body.country ?? existing.country,
        now,
        id
      ]
    );
    const updated = db.get('SELECT * FROM companies WHERE id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'company',
      entityId: id,
      action: 'update',
      before: existing,
      after: updated
    });
    sendJson(ctx.res, 200, { company: updated });
  });

  router.post('/api/companies/:id/status', async (ctx) => {
    const actor = requirePermission(ctx, 'company:status');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT * FROM companies WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'Company not found');

    const body = await readJsonBody(ctx.req);
    const newStatus = body.status === 'suspended' ? 'suspended' : 'active';
    const now = new Date().toISOString();
    db.run('UPDATE companies SET status = ?, updated_at = ? WHERE id = ?', [newStatus, now, id]);
    const updated = db.get('SELECT * FROM companies WHERE id = ?', [id]);

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'company',
      entityId: id,
      action: 'status_change',
      before: { status: existing.status },
      after: { status: newStatus },
      reason: body.reason || ''
    });

    sendJson(ctx.res, 200, { company: updated });
  });

  router.post('/api/companies/:id/contacts', async (ctx) => {
    const actor = requirePermission(ctx, 'company:write');
    const id = Number(ctx.params.id);
    const body = await readJsonBody(ctx.req);
    if (!body.name) throw new HttpError(400, 'Contact name is required');
    const now = new Date().toISOString();

    const res = db.run(
      `INSERT INTO company_contacts (company_id, name, role, email, phone, is_primary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, body.name, body.role || '', body.email || '', body.phone || '', body.isPrimary ? 1 : 0, now]
    );
    const contact = db.get('SELECT * FROM company_contacts WHERE id = ?', [Number(res.lastInsertRowid)]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'company',
      entityId: id,
      action: 'add_contact',
      after: contact
    });
    sendJson(ctx.res, 201, { contact });
  });
}

module.exports = { registerCompanyRoutes };
