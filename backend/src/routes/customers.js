const { generateId, hashPassword } = require('../utils/crypto');
const { recordAudit } = require('../services/audit');
const { getSetting } = require('../services/settings');
const { requirePermission } = require('../middleware/auth');
const { HttpError, readJsonBody, sendJson } = require('../http/router');

const DEFAULT_PORTAL_PERMS = ['overview', 'sub_customers', 'sender_ids', 'test_sms', 'send_sms', 'messages', 'billing', 'reports'];

function nextCustomerReference(db) {
  const row = db.get('SELECT MAX(id) AS maxId FROM customers');
  const nextNum = 1001 + Number((row && row.maxId) || 0);
  return `CUS-${nextNum}`;
}

function registerCustomerRoutes(router, { db }) {
  router.get('/api/customers', async (ctx) => {
    requirePermission(ctx, 'customer:read');
    const sp = ctx.url.searchParams;
    const search = String(sp.get('search') || '').trim().toLowerCase();
    const status = String(sp.get('status') || '').trim();
    const type = String(sp.get('type') || '').trim();
    const industry = String(sp.get('industry') || '').trim();
    const accountManagerId = String(sp.get('accountManagerId') || '').trim();
    const parentCustomerId = String(sp.get('parentCustomerId') || '').trim();
    const portalEnabled = String(sp.get('portalEnabled') || '').trim();
    const dateFrom = String(sp.get('dateFrom') || '').trim();
    const dateTo = String(sp.get('dateTo') || '').trim();

    const where = [];
    const params = [];
    if (status) { where.push('c.status = ?'); params.push(status); }
    if (type) { where.push('c.billing_type = ?'); params.push(type); }
    if (industry) { where.push('c.industry = ?'); params.push(industry); }
    if (accountManagerId) { where.push('c.account_manager_id = ?'); params.push(Number(accountManagerId)); }
    if (parentCustomerId === 'root') {
      where.push('c.parent_customer_id IS NULL');
    } else if (parentCustomerId) {
      where.push('c.parent_customer_id = ?');
      params.push(Number(parentCustomerId));
    }
    if (portalEnabled === '1' || portalEnabled === '0') {
      where.push('c.portal_enabled = ?');
      params.push(Number(portalEnabled));
    }
    if (dateFrom) { where.push('c.created_at >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('c.created_at <= ?'); params.push(dateTo + 'T23:59:59.999Z'); }
    if (search) {
      where.push('(LOWER(c.name) LIKE ? OR LOWER(c.reference) LIKE ? OR LOWER(c.tin) LIKE ? OR LOWER(c.city) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const customers = db.query(
      `SELECT c.*, u.full_name AS account_manager_name,
              pc.name AS parent_customer_name,
              COALESCE(ba.balance, pba.balance, 0) AS balance,
              COALESCE(ba.credit_limit, pba.credit_limit, 0) AS credit_limit,
              COALESCE(ba.unbilled_amount, pba.unbilled_amount, 0) AS unbilled_amount,
              COALESCE(ba.currency, pba.currency, 'ETB') AS currency,
              (SELECT COUNT(*) FROM companies co WHERE co.customer_id = c.id) AS companies_count,
              (SELECT COUNT(*) FROM customers sc WHERE sc.parent_customer_id = c.id) AS sub_companies_count,
              (SELECT COUNT(*) FROM applications ap WHERE ap.customer_id = c.id) AS applications_count,
              (SELECT COUNT(*) FROM sender_ids s JOIN companies co ON co.id = s.company_id WHERE co.customer_id = c.id OR co.id = c.linked_company_id) AS sender_ids_count,
              (SELECT MAX(m.created_at) FROM sms_messages m WHERE m.customer_id = c.id) AS last_sms_at
       FROM customers c
       LEFT JOIN users u ON u.id = c.account_manager_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       LEFT JOIN billing_accounts ba ON ba.customer_id = c.id
       LEFT JOIN billing_accounts pba ON pba.customer_id = c.parent_customer_id
       ${clause}
       ORDER BY c.id DESC`,
      params
    );

    sendJson(ctx.res, 200, { customers });
  });

  router.post('/api/customers', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:write');
    const body = await readJsonBody(ctx.req);

    const name = String(body.name || '').trim();
    const parentCustomerId = body.parentCustomerId ? Number(body.parentCustomerId) : null;
    let parentCustomer = null;
    if (parentCustomerId) {
      parentCustomer = db.get('SELECT * FROM customers WHERE id = ?', [parentCustomerId]);
      if (!parentCustomer) throw new HttpError(404, 'Parent company not found');
    }

    // Sub-companies always bill through the parent's account, so they inherit its billing type.
    const parentAccount = parentCustomer ? db.get('SELECT type FROM billing_accounts WHERE customer_id = ?', [parentCustomer.id]) : null;
    const billingType = parentCustomer
      ? ((parentAccount && parentAccount.type) || parentCustomer.billing_type)
      : (body.billingType || 'prepaid');
    if (!name) throw new HttpError(400, 'Customer/Company name is required', 'VALIDATION_ERROR');
    if (!['prepaid', 'postpaid'].includes(billingType)) {
      throw new HttpError(400, 'Billing type must be prepaid or postpaid', 'VALIDATION_ERROR');
    }

    const dup = db.get('SELECT id FROM customers WHERE LOWER(name) = LOWER(?)', [name]);
    if (dup) throw new HttpError(409, 'A customer/company with this name already exists', 'DUPLICATE_CUSTOMER');

    const reference = String(body.reference || '').trim() || nextCustomerReference(db);
    const dupRef = db.get('SELECT id FROM customers WHERE reference = ?', [reference]);
    if (dupRef) throw new HttpError(409, 'Reference code already exists', 'DUPLICATE_REFERENCE');

    const tin = String(body.tin || '').trim();
    if (tin) {
      const dupTin = db.get('SELECT id FROM companies WHERE LOWER(tin) = LOWER(?)', [tin]);
      if (dupTin) throw new HttpError(409, 'TIN is already registered to another company');
    }

    const pricingSettings = getSetting(db, 'pricing');
    const currencySettings = getSetting(db, 'currency_tax');
    const rate = Number(body.ratePerSegment ?? pricingSettings.defaultRatePerSegment ?? 0.45);
    const initialStatus = ['lead', 'active'].includes(body.status) ? body.status : (parentCustomer ? 'active' : 'lead');
    const portalEnabled = body.portalEnabled ? 1 : 0;
    const canCreateApi = body.canCreateApi ? 1 : 0;
    const portalPerms = Array.isArray(body.portalPermissions) && body.portalPermissions.length > 0
      ? body.portalPermissions
      : (canCreateApi ? [...DEFAULT_PORTAL_PERMS, 'api_keys'] : DEFAULT_PORTAL_PERMS);
    const now = new Date().toISOString();

    const customer = db.transaction(() => {
      let linkedCompanyId = null;
      if (parentCustomer) {
        const compTin = tin || `TIN-${reference}`;
        const compRes = db.run(
          `INSERT INTO companies (customer_id, name, tin, city, country, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            parentCustomer.id,
            name,
            compTin,
            body.city || '',
            body.country || 'Ethiopia',
            initialStatus === 'suspended' ? 'suspended' : 'active',
            now,
            now
          ]
        );
        linkedCompanyId = Number(compRes.lastInsertRowid);
      }

      const res = db.run(
        `INSERT INTO customers (reference, name, industry, billing_type, account_manager_id, status, parent_customer_id, linked_company_id, tin, city, country, portal_enabled, portal_permissions_json, can_create_api, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          reference,
          name,
          body.industry || (parentCustomer ? parentCustomer.industry : 'Other'),
          billingType,
          body.accountManagerId ? Number(body.accountManagerId) : actor.id,
          initialStatus,
          parentCustomerId,
          linkedCompanyId,
          tin,
          body.city || '',
          body.country || 'Ethiopia',
          portalEnabled,
          JSON.stringify(portalPerms),
          canCreateApi,
          body.notes || '',
          now,
          now
        ]
      );
      const customerId = Number(res.lastInsertRowid);

      // Top-level customers get their own billing account & pricing
      if (!parentCustomer) {
        const initialBalance = billingType === 'prepaid' ? Number(body.initialBalance || 0) : 0;
        const creditLimit = billingType === 'postpaid' ? Number(body.creditLimit || 10000) : 0;
        const accRes = db.run(
          `INSERT INTO billing_accounts (customer_id, type, currency, balance, credit_limit, unbilled_amount, low_balance_threshold, cycle_day, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'active', ?, ?)`,
          [
            customerId,
            billingType,
            currencySettings.currency || 'ETB',
            initialBalance,
            creditLimit,
            Number(body.lowBalanceThreshold || 100),
            Number(body.cycleDay || 1),
            now,
            now
          ]
        );

        if (initialBalance > 0) {
          db.run(
            `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
             VALUES (?, ?, ?, 'purchase', ?, ?, 'customer_setup', ?, 'Initial balance on registration', ?, ?)`,
            [generateId('LED'), Number(accRes.lastInsertRowid), customerId, initialBalance, initialBalance, reference, actor.id, now]
          );
        }

        db.run(
          `INSERT INTO customer_pricing (customer_id, destination_group, rate_per_segment, effective_from, status, requested_by, approved_by, reason, created_at)
           VALUES (?, 'default', ?, ?, 'active', ?, ?, 'Initial rate', ?)`,
          [customerId, rate, now, actor.id, actor.id, now]
        );
      }

      if (body.primaryContact && body.primaryContact.name) {
        db.run(
          `INSERT INTO customer_contacts (customer_id, name, role, email, phone, is_primary, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`,
          [
            customerId,
            body.primaryContact.name,
            body.primaryContact.role || '',
            body.primaryContact.email || '',
            body.primaryContact.phone || '',
            now
          ]
        );
      }

      if (portalEnabled && body.portalUser && body.portalUser.username && body.portalUser.password) {
        db.run(
          `INSERT INTO portal_users (customer_id, username, full_name, email, password_hash, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
          [
            customerId,
            String(body.portalUser.username).trim(),
            body.portalUser.fullName || name,
            body.portalUser.email || '',
            hashPassword(body.portalUser.password),
            now,
            now
          ]
        );
      }

      recordAudit(db, {
        actorId: actor.id,
        actorUsername: actor.username,
        entityType: 'customer',
        entityId: customerId,
        action: 'create',
        after: { reference, name, billingType, status: initialStatus, parentCustomerId, portalEnabled, canCreateApi }
      });

      return db.get('SELECT * FROM customers WHERE id = ?', [customerId]);
    });

    sendJson(ctx.res, 201, { customer });
  });

  router.get('/api/customers/:id', async (ctx) => {
    requirePermission(ctx, 'customer:read');
    const id = Number(ctx.params.id);
    const customer = db.get(
      `SELECT c.*, u.full_name AS account_manager_name, pc.name AS parent_customer_name
       FROM customers c
       LEFT JOIN users u ON u.id = c.account_manager_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       WHERE c.id = ?`,
      [id]
    );
    if (!customer) throw new HttpError(404, 'Customer not found');

    const billingCustId = customer.parent_customer_id || id;
    const contacts = db.query('SELECT * FROM customer_contacts WHERE customer_id = ? ORDER BY is_primary DESC, id ASC', [id]);
    const companies = db.query(
      `SELECT co.*,
              (SELECT COUNT(*) FROM sender_ids s WHERE s.company_id = co.id) AS sender_ids_count,
              (SELECT COUNT(*) FROM applications a WHERE a.company_id = co.id) AS applications_count
       FROM companies co WHERE co.customer_id = ? ORDER BY co.id DESC`,
      [id]
    );
    const subCompanies = db.query(
      `SELECT sc.*,
              (SELECT COUNT(*) FROM sender_ids s WHERE s.company_id = sc.linked_company_id) AS sender_ids_count,
              (SELECT COUNT(*) FROM portal_users pu WHERE pu.customer_id = sc.id) AS portal_users_count
       FROM customers sc WHERE sc.parent_customer_id = ? ORDER BY sc.id DESC`,
      [id]
    );
    const portalUsers = db.query(
      `SELECT id, customer_id, username, full_name, email, permissions_json, status, last_login_at, created_at
       FROM portal_users WHERE customer_id = ? ORDER BY id DESC`,
      [id]
    );
    const contracts = db.query('SELECT * FROM contracts WHERE customer_id = ? ORDER BY id DESC', [billingCustId]);
    const pricing = db.query('SELECT * FROM customer_pricing WHERE customer_id = ? ORDER BY id DESC', [billingCustId]);
    const billingAccount = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [billingCustId]);
    const applications = db.query(
      `SELECT a.*, co.name AS company_name
       FROM applications a LEFT JOIN companies co ON co.id = a.company_id
       WHERE a.customer_id = ? ORDER BY a.id DESC`,
      [id]
    );
    const senderIds = db.query(
      `SELECT s.*, co.name AS company_name
       FROM sender_ids s JOIN companies co ON co.id = s.company_id
       WHERE co.customer_id = ? OR co.id = ? ORDER BY s.id DESC`,
      [id, customer.linked_company_id || -1]
    );
    const activity = db.query(
      `SELECT * FROM audit_log WHERE entity_type = 'customer' AND entity_id = ? ORDER BY id DESC LIMIT 50`,
      [String(id)]
    );

    sendJson(ctx.res, 200, {
      customer,
      contacts,
      companies,
      subCompanies,
      portalUsers,
      contracts,
      pricing,
      billingAccount,
      applications,
      senderIds,
      activity
    });
  });

  router.put('/api/customers/:id', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:write');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT * FROM customers WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'Customer not found');

    const body = await readJsonBody(ctx.req);
    const name = body.name !== undefined ? String(body.name).trim() : existing.name;
    if (!name) throw new HttpError(400, 'Customer name is required');
    const dup = db.get('SELECT id FROM customers WHERE LOWER(name) = LOWER(?) AND id != ?', [name, id]);
    if (dup) throw new HttpError(409, 'Customer name already exists');

    const now = new Date().toISOString();
    db.run(
      `UPDATE customers
       SET name = ?, industry = ?, account_manager_id = ?, tin = ?, city = ?, country = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
      [
        name,
        body.industry ?? existing.industry,
        body.accountManagerId !== undefined ? Number(body.accountManagerId) : existing.account_manager_id,
        body.tin ?? existing.tin,
        body.city ?? existing.city,
        body.country ?? existing.country,
        body.notes ?? existing.notes,
        now,
        id
      ]
    );

    const updated = db.get('SELECT * FROM customers WHERE id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer',
      entityId: id,
      action: 'update',
      before: existing,
      after: updated
    });
    sendJson(ctx.res, 200, { customer: updated });
  });

  router.put('/api/customers/:id/portal-config', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:write');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT * FROM customers WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'Customer not found');

    const body = await readJsonBody(ctx.req);
    const portalEnabled = body.portalEnabled !== undefined ? (body.portalEnabled ? 1 : 0) : existing.portal_enabled;
    const canCreateApi = body.canCreateApi !== undefined ? (body.canCreateApi ? 1 : 0) : existing.can_create_api;
    const perms = Array.isArray(body.portalPermissions)
      ? JSON.stringify(body.portalPermissions)
      : existing.portal_permissions_json;
    const now = new Date().toISOString();

    db.run(
      `UPDATE customers SET portal_enabled = ?, can_create_api = ?, portal_permissions_json = ?, updated_at = ? WHERE id = ?`,
      [portalEnabled, canCreateApi, perms, now, id]
    );
    const updated = db.get('SELECT * FROM customers WHERE id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer',
      entityId: id,
      action: 'update_portal_config',
      before: { portal_enabled: existing.portal_enabled, can_create_api: existing.can_create_api },
      after: { portal_enabled: portalEnabled, can_create_api: canCreateApi, portal_permissions_json: perms }
    });
    sendJson(ctx.res, 200, { customer: updated });
  });

  router.post('/api/customers/:id/portal-users', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:write');
    const id = Number(ctx.params.id);
    const customer = db.get('SELECT * FROM customers WHERE id = ?', [id]);
    if (!customer) throw new HttpError(404, 'Customer not found');

    const body = await readJsonBody(ctx.req);
    const username = String(body.username || '').trim();
    const fullName = String(body.fullName || '').trim();
    const password = String(body.password || 'Portal123!');
    if (!username || !fullName) throw new HttpError(400, 'Portal username and full name are required');

    const dup = db.get('SELECT id FROM portal_users WHERE username = ?', [username]);
    if (dup) throw new HttpError(409, 'Portal username already exists');

    const now = new Date().toISOString();
    const permsJson = Array.isArray(body.permissions) && body.permissions.length > 0 ? JSON.stringify(body.permissions) : null;
    const res = db.run(
      `INSERT INTO portal_users (customer_id, username, full_name, email, password_hash, permissions_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [id, username, fullName, body.email || '', hashPassword(password), permsJson, now, now]
    );
    if (!customer.portal_enabled) {
      db.run('UPDATE customers SET portal_enabled = 1, updated_at = ? WHERE id = ?', [now, id]);
    }
    const portalUser = db.get(
      'SELECT id, customer_id, username, full_name, email, permissions_json, status, created_at FROM portal_users WHERE id = ?',
      [Number(res.lastInsertRowid)]
    );
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'portal_user',
      entityId: portalUser.id,
      action: 'create',
      after: portalUser
    });
    sendJson(ctx.res, 201, { portalUser });
  });

  router.post('/api/customers/:id/portal-users/:portalUserId/toggle', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:write');
    const portalUserId = Number(ctx.params.portalUserId);
    const existing = db.get('SELECT * FROM portal_users WHERE id = ? AND customer_id = ?', [portalUserId, Number(ctx.params.id)]);
    if (!existing) throw new HttpError(404, 'Portal user not found');

    const next = existing.status === 'active' ? 'disabled' : 'active';
    const now = new Date().toISOString();
    db.transaction(() => {
      db.run('UPDATE portal_users SET status = ?, updated_at = ? WHERE id = ?', [next, now, portalUserId]);
      if (next === 'disabled') {
        db.run('DELETE FROM portal_sessions WHERE portal_user_id = ?', [portalUserId]);
      }
    });
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'portal_user',
      entityId: portalUserId,
      action: 'toggle_status',
      before: { status: existing.status },
      after: { status: next }
    });
    sendJson(ctx.res, 200, { status: next });
  });

  router.post('/api/customers/:id/status', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:status');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT * FROM customers WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'Customer not found');

    const body = await readJsonBody(ctx.req);
    const newStatus = String(body.status || '').trim();
    const reason = String(body.reason || '').trim();
    if (!['lead', 'active', 'suspended', 'terminated'].includes(newStatus)) {
      throw new HttpError(400, 'Invalid customer status');
    }

    if (newStatus === 'active') {
      const compCount = db.get("SELECT COUNT(*) AS cnt FROM companies WHERE customer_id = ? AND status = 'active'", [id]).cnt;
      if (compCount === 0) {
        throw new HttpError(400, 'Customer must have at least one active company before activation', 'GUARDRAIL_NO_COMPANY');
      }
    }

    if (newStatus === 'terminated') {
      const activeApps = db.get("SELECT COUNT(*) AS cnt FROM applications WHERE customer_id = ? AND status = 'active'", [id]).cnt;
      const activeSenders = db.get(
        `SELECT COUNT(*) AS cnt FROM sender_ids s JOIN companies c ON c.id = s.company_id
         WHERE c.customer_id = ? AND s.status = 'active'`,
        [id]
      ).cnt;
      if (activeApps > 0 || activeSenders > 0) {
        throw new HttpError(400, 'Cannot terminate customer with active applications or sender IDs', 'GUARDRAIL_ACTIVE_RESOURCES');
      }
    }

    const now = new Date().toISOString();
    db.run('UPDATE customers SET status = ?, updated_at = ? WHERE id = ?', [newStatus, now, id]);
    const updated = db.get('SELECT * FROM customers WHERE id = ?', [id]);

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer',
      entityId: id,
      action: 'status_change',
      before: { status: existing.status },
      after: { status: newStatus },
      reason
    });

    sendJson(ctx.res, 200, { customer: updated });
  });

  router.post('/api/customers/:id/contacts', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:write');
    const id = Number(ctx.params.id);
    const body = await readJsonBody(ctx.req);
    if (!body.name) throw new HttpError(400, 'Contact name is required');
    const now = new Date().toISOString();

    const res = db.run(
      `INSERT INTO customer_contacts (customer_id, name, role, email, phone, is_primary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, body.name, body.role || '', body.email || '', body.phone || '', body.isPrimary ? 1 : 0, now]
    );
    const contact = db.get('SELECT * FROM customer_contacts WHERE id = ?', [Number(res.lastInsertRowid)]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer',
      entityId: id,
      action: 'add_contact',
      after: contact
    });
    sendJson(ctx.res, 201, { contact });
  });

  router.post('/api/customers/:id/contracts', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:write');
    const id = Number(ctx.params.id);
    const body = await readJsonBody(ctx.req);
    if (!body.contractNo || !body.startDate) {
      throw new HttpError(400, 'Contract number and start date are required');
    }
    const now = new Date().toISOString();
    const res = db.run(
      `INSERT INTO contracts (customer_id, contract_no, start_date, end_date, status, summary, created_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)`,
      [id, body.contractNo, body.startDate, body.endDate || null, body.summary || '', now]
    );
    const contract = db.get('SELECT * FROM contracts WHERE id = ?', [Number(res.lastInsertRowid)]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer',
      entityId: id,
      action: 'add_contract',
      after: contract
    });
    sendJson(ctx.res, 201, { contract });
  });

  router.put('/api/customers/:id/billing-config', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:billing_write');
    const id = Number(ctx.params.id);
    const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [id]);
    if (!account) throw new HttpError(404, 'Billing account not found');

    const body = await readJsonBody(ctx.req);
    const now = new Date().toISOString();
    db.run(
      `UPDATE billing_accounts
       SET credit_limit = ?, low_balance_threshold = ?, cycle_day = ?, statement_emails = ?, updated_at = ?
       WHERE customer_id = ?`,
      [
        Number(body.creditLimit ?? account.credit_limit),
        Number(body.lowBalanceThreshold ?? account.low_balance_threshold),
        Number(body.cycleDay ?? account.cycle_day),
        body.statementEmails ?? account.statement_emails,
        now,
        id
      ]
    );

    if (body.ratePerSegment !== undefined) {
      db.run("UPDATE customer_pricing SET status = 'superseded' WHERE customer_id = ? AND status = 'active'", [id]);
      db.run(
        `INSERT INTO customer_pricing (customer_id, destination_group, rate_per_segment, effective_from, status, requested_by, approved_by, reason, created_at)
         VALUES (?, 'default', ?, ?, 'active', ?, ?, ?, ?)`,
        [id, Number(body.ratePerSegment), now, actor.id, actor.id, body.reason || 'Updated rate', now]
      );
    }

    const updated = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer',
      entityId: id,
      action: 'update_billing_config',
      before: account,
      after: updated
    });
    sendJson(ctx.res, 200, { billingAccount: updated });
  });

  // Simple top-up helper for prepaid sample customer configuration
  router.post('/api/customers/:id/topup', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:credit_purchase');
    const id = Number(ctx.params.id);
    const body = await readJsonBody(ctx.req);
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new HttpError(400, 'Top-up amount must be greater than 0');
    }

    const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [id]);
    if (!account) throw new HttpError(404, 'Billing account not found');
    const now = new Date().toISOString();

    const newBalance = Number((account.balance + amount).toFixed(4));
    db.transaction(() => {
      db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBalance, now, account.id]);
      db.run(
        `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
         VALUES (?, ?, ?, 'purchase', ?, ?, 'topup', ?, ?, ?, ?)`,
        [generateId('LED'), account.id, id, amount, newBalance, body.reference || 'MANUAL', body.reason || 'Prepaid credit top-up', actor.id, now]
      );
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'billing_account',
      entityId: account.id,
      action: 'topup',
      before: { balance: account.balance },
      after: { balance: newBalance },
      reason: body.reason || ''
    });

    sendJson(ctx.res, 200, { balance: newBalance });
  });

  // Pricing request & Finance Approver approval workflow
  router.post('/api/customers/:id/pricing', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:pricing_write');
    const id = Number(ctx.params.id);
    const body = await readJsonBody(ctx.req);
    const rate = Number(body.ratePerSegment);
    if (!Number.isFinite(rate) || rate < 0) {
      throw new HttpError(400, 'Valid ratePerSegment is required');
    }

    const pricingSettings = getSetting(db, 'pricing');
    const defaultRate = Number(pricingSettings.defaultRatePerSegment || 0.45);
    const needsApproval = Math.abs(rate - defaultRate) > 0.0001 && actor.roleSlug !== 'super_admin' && actor.roleSlug !== 'finance_approver';
    const status = needsApproval ? 'pending_approval' : 'active';
    const now = new Date().toISOString();

    const pricing = db.transaction(() => {
      if (status === 'active') {
        db.run("UPDATE customer_pricing SET status = 'superseded' WHERE customer_id = ? AND status = 'active' AND destination_group = ?", [
          id,
          body.destinationGroup || 'default'
        ]);
      }
      const res = db.run(
        `INSERT INTO customer_pricing (customer_id, destination_group, rate_per_segment, effective_from, status, requested_by, approved_by, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          body.destinationGroup || 'default',
          rate,
          body.effectiveFrom || now,
          status,
          actor.id,
          status === 'active' ? actor.id : null,
          body.reason || '',
          now
        ]
      );
      return db.get('SELECT * FROM customer_pricing WHERE id = ?', [Number(res.lastInsertRowid)]);
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer_pricing',
      entityId: pricing.id,
      action: 'propose_rate',
      after: pricing,
      reason: body.reason || ''
    });

    sendJson(ctx.res, 201, { pricing });
  });

  router.post('/api/customers/:id/pricing/:pricingId/approve', async (ctx) => {
    const actor = requirePermission(ctx, 'customer:pricing_approve');
    const customerId = Number(ctx.params.id);
    const pricingId = Number(ctx.params.pricingId);
    const row = db.get('SELECT * FROM customer_pricing WHERE id = ? AND customer_id = ?', [pricingId, customerId]);
    if (!row) throw new HttpError(404, 'Pricing record not found');
    if (row.status !== 'pending_approval') {
      throw new HttpError(400, `Pricing status is "${row.status}"`);
    }

    const body = await readJsonBody(ctx.req);
    const approve = body.approve !== false;

    db.transaction(() => {
      if (approve) {
        db.run(
          "UPDATE customer_pricing SET status = 'superseded' WHERE customer_id = ? AND status = 'active' AND destination_group = ?",
          [customerId, row.destination_group]
        );
        db.run("UPDATE customer_pricing SET status = 'active', approved_by = ? WHERE id = ?", [actor.id, pricingId]);
      } else {
        db.run("UPDATE customer_pricing SET status = 'rejected', approved_by = ? WHERE id = ?", [actor.id, pricingId]);
      }
    });

    const updated = db.get('SELECT * FROM customer_pricing WHERE id = ?', [pricingId]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'customer_pricing',
      entityId: pricingId,
      action: approve ? 'approve' : 'reject',
      after: updated,
      reason: body.reason || ''
    });
    sendJson(ctx.res, 200, { pricing: updated });
  });
}

module.exports = { registerCustomerRoutes };
