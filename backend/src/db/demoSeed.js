const { generateApiCredentials, generateId, hashPassword } = require('../utils/crypto');

/**
 * Seeds a clean, ready-to-use sample customer/company hierarchy so users immediately see:
 * - Parent Company (Ethio Horizon Group) with Portal enabled + can_create_api = 1
 * - 2 Sub-Companies managed inside the parent company (Horizon Retail Co. & Horizon Pay Ltd.)
 * - Numeric Sender ID (6301) + Alphanumeric Company Name Sender IDs (HORIZON, HORIZONPAY)
 * - Active Application + sandbox API credentials + sample Portal Login (horizon_portal / Portal123!)
 */
function ensureSampleCustomerSeeded(db) {
  const existingCustomer = db.get('SELECT COUNT(*) AS cnt FROM customers').cnt;
  if (existingCustomer > 0) return null;

  const amUser = db.get("SELECT id FROM users WHERE username = 'am_user'") || db.get('SELECT id FROM users LIMIT 1');
  const opsUser = db.get("SELECT id FROM users WHERE username = 'ops_user'") || amUser;
  const now = new Date().toISOString();
  const fullPortalPerms = JSON.stringify([
    'overview',
    'sub_customers',
    'sender_ids',
    'send_sms',
    'test_sms',
    'messages',
    'api_keys',
    'billing',
    'reports'
  ]);

  return db.transaction(() => {
    const custRes = db.run(
      `INSERT INTO customers (reference, name, industry, billing_type, account_manager_id, status, tin, city, country, portal_enabled, portal_permissions_json, can_create_api, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 1, ?, 1, ?, ?, ?)`,
      [
        'CUS-1001',
        'Ethio Horizon Group',
        'Other',
        'prepaid',
        amUser ? amUser.id : null,
        'TIN-0098765430',
        'Addis Ababa',
        'Ethiopia',
        fullPortalPerms,
        'Sample parent company managing sub-companies, numeric & company-name sender IDs, and company portal access.',
        now,
        now
      ]
    );
    const customerId = Number(custRes.lastInsertRowid);

    db.run(
      `INSERT INTO customer_contacts (customer_id, name, role, email, phone, is_primary, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [customerId, 'Abebe Kebede', 'Head of IT', 'abebe@horizon.example', '+251911000001', now]
    );

    db.run(
      `INSERT INTO contracts (customer_id, contract_no, start_date, end_date, status, summary, created_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)`,
      [customerId, 'CTR-2026-001', '2026-01-01', '2027-12-31', 'Standard Enterprise Bulk SMS Agreement', now]
    );

    db.run(
      `INSERT INTO customer_pricing (customer_id, destination_group, rate_per_segment, effective_from, status, requested_by, approved_by, reason, created_at)
       VALUES (?, 'default', 0.45, ?, 'active', ?, ?, 'Initial contract rate', ?)`,
      [customerId, now, amUser ? amUser.id : null, amUser ? amUser.id : null, now]
    );

    const accRes = db.run(
      `INSERT INTO billing_accounts (customer_id, type, currency, balance, credit_limit, unbilled_amount, low_balance_threshold, cycle_day, status, created_at, updated_at)
       VALUES (?, 'prepaid', 'ETB', 5000, 0, 0, 500, 1, 'active', ?, ?)`,
      [customerId, now, now]
    );
    const accountId = Number(accRes.lastInsertRowid);

    db.run(
      `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
       VALUES (?, ?, ?, 'purchase', 5000, 5000, 'sample_seed', 'INIT-5000', 'Initial sample prepaid credit', ?, ?)`,
      [generateId('LED'), accountId, customerId, amUser ? amUser.id : null, now]
    );

    // Sub-company 1: Horizon Retail Co. (linked in both companies & child customers)
    const comp1Res = db.run(
      `INSERT INTO companies (customer_id, name, tin, registration_no, address, city, country, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [customerId, 'Horizon Retail Co.', 'TIN-0098765431', 'REG-HR-01', 'Bole Road, Bldg 12', 'Addis Ababa', 'Ethiopia', now, now]
    );
    const comp1Id = Number(comp1Res.lastInsertRowid);
    db.run(
      `INSERT INTO customers (reference, name, industry, billing_type, account_manager_id, status, parent_customer_id, linked_company_id, tin, city, country, portal_enabled, portal_permissions_json, can_create_api, notes, created_at, updated_at)
       VALUES (?, ?, 'Other', 'prepaid', ?, 'active', ?, ?, ?, 'Addis Ababa', 'Ethiopia', 1, '["overview","sender_ids","test_sms","send_sms","messages","reports"]', 0, 'Sub-company under Ethio Horizon Group', ?, ?)`,
      ['CUS-1001-1', 'Horizon Retail Co.', amUser ? amUser.id : null, customerId, comp1Id, 'TIN-0098765431', now, now]
    );
    db.run(
      `INSERT INTO company_contacts (company_id, name, role, email, phone, is_primary, created_at)
       VALUES (?, 'Sara Tadesse', 'Operations Lead', 'sara@horizonretail.example', '+251911000002', 1, ?)`,
      [comp1Id, now]
    );

    // Sub-company 2: Horizon Pay Ltd.
    const comp2Res = db.run(
      `INSERT INTO companies (customer_id, name, tin, registration_no, address, city, country, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [customerId, 'Horizon Pay Ltd.', 'TIN-0098765432', 'REG-HP-02', 'Kazanchis Business Hub', 'Addis Ababa', 'Ethiopia', now, now]
    );
    const comp2Id = Number(comp2Res.lastInsertRowid);
    db.run(
      `INSERT INTO customers (reference, name, industry, billing_type, account_manager_id, status, parent_customer_id, linked_company_id, tin, city, country, portal_enabled, portal_permissions_json, can_create_api, notes, created_at, updated_at)
       VALUES (?, ?, 'Banks', 'prepaid', ?, 'active', ?, ?, ?, 'Addis Ababa', 'Ethiopia', 1, '["overview","sender_ids","test_sms","send_sms","messages","reports"]', 0, 'Sub-company under Ethio Horizon Group', ?, ?)`,
      ['CUS-1001-2', 'Horizon Pay Ltd.', amUser ? amUser.id : null, customerId, comp2Id, 'TIN-0098765432', now, now]
    );
    db.run(
      `INSERT INTO company_contacts (company_id, name, role, email, phone, is_primary, created_at)
       VALUES (?, 'Mikiyas Alemu', 'Platform Owner', 'mikiyas@horizonpay.example', '+251911000003', 1, ?)`,
      [comp2Id, now]
    );

    // Sender IDs: numeric (6301) and company names (HORIZON, HORIZONPAY)
    const s1 = db.run(
      `INSERT INTO sender_ids (company_id, value, type, status, operators_json, requested_by, reviewed_by, requested_at, activated_at, notes, created_at, updated_at)
       VALUES (?, '6301', 'numeric', 'active', '["Ethio Telecom","Safaricom ET"]', ?, ?, ?, ?, 'Numeric shortcode sender ID', ?, ?)`,
      [comp1Id, amUser ? amUser.id : null, opsUser ? opsUser.id : null, now, now, now, now]
    );
    const s2 = db.run(
      `INSERT INTO sender_ids (company_id, value, type, status, operators_json, requested_by, reviewed_by, requested_at, activated_at, notes, created_at, updated_at)
       VALUES (?, 'HORIZON', 'alphanumeric', 'active', '["Ethio Telecom","Safaricom ET"]', ?, ?, ?, ?, 'Company name sender ID', ?, ?)`,
      [comp1Id, amUser ? amUser.id : null, opsUser ? opsUser.id : null, now, now, now, now]
    );
    const s3 = db.run(
      `INSERT INTO sender_ids (company_id, value, type, status, operators_json, requested_by, reviewed_by, requested_at, activated_at, notes, created_at, updated_at)
       VALUES (?, 'HORIZONPAY', 'alphanumeric', 'active', '["Ethio Telecom"]', ?, ?, ?, ?, 'Subsidiary company name sender ID', ?, ?)`,
      [comp2Id, amUser ? amUser.id : null, opsUser ? opsUser.id : null, now, now, now, now]
    );

    const s1Id = Number(s1.lastInsertRowid);
    const s2Id = Number(s2.lastInsertRowid);
    const s3Id = Number(s3.lastInsertRowid);

    for (const sid of [s1Id, s2Id, s3Id]) {
      db.run(
        `INSERT INTO sender_id_history (sender_id_id, from_status, to_status, actor_id, reason, created_at)
         VALUES (?, 'draft', 'active', ?, 'Sample active sender ID', ?)`,
        [sid, opsUser ? opsUser.id : null, now]
      );
    }

    // Application scoped to customer (can use all active sender IDs)
    const appRes = db.run(
      `INSERT INTO applications (customer_id, company_id, name, type, description, status, daily_limit, rate_limit_per_min, default_category, created_at, updated_at)
       VALUES (?, NULL, 'Horizon Notification Gateway', 'Notification', 'Primary API application for Horizon Group companies', 'active', 10000, 120, 'Transactional', ?, ?)`,
      [customerId, now, now]
    );
    const appId = Number(appRes.lastInsertRowid);

    for (const sid of [s1Id, s2Id, s3Id]) {
      db.run('INSERT INTO application_sender_ids (application_id, sender_id_id, allowed) VALUES (?, ?, 1)', [appId, sid]);
    }

    const creds = generateApiCredentials(true);
    db.run(
      `INSERT INTO credentials (application_id, api_key, secret_hash, last4, status, test_flag, generated_at, generated_by)
       VALUES (?, ?, ?, ?, 'active', 1, ?, ?)`,
      [appId, creds.apiKey, creds.secretHash, creds.last4, now, opsUser ? opsUser.id : null]
    );

    // Sample Company Portal login
    db.run(
      `INSERT INTO portal_users (customer_id, username, full_name, email, password_hash, status, created_at, updated_at)
       VALUES (?, 'horizon_portal', 'Horizon Portal Admin', 'portal@horizon.example', ?, 'active', ?, ?)`,
      [customerId, hashPassword('Portal123!'), now, now]
    );

    return { customerId, appId, sampleApiKey: creds.apiKey };
  });
}

function ensureSamplePortalBackfill(db) {
  const sample = db.get("SELECT * FROM customers WHERE reference = 'CUS-1001'");
  if (!sample) return;
  const now = new Date().toISOString();
  const fullPortalPerms = JSON.stringify([
    'overview',
    'sub_customers',
    'sender_ids',
    'send_sms',
    'test_sms',
    'messages',
    'api_keys',
    'billing',
    'reports'
  ]);
  if (!sample.portal_enabled || !sample.can_create_api) {
    db.run(
      `UPDATE customers SET portal_enabled = 1, can_create_api = 1, portal_permissions_json = ?, tin = COALESCE(NULLIF(tin, ''), 'TIN-0098765430') WHERE id = ?`,
      [fullPortalPerms, sample.id]
    );
  }
  const hasPortalUser = db.get('SELECT id FROM portal_users WHERE customer_id = ?', [sample.id]);
  if (!hasPortalUser) {
    db.run(
      `INSERT OR IGNORE INTO portal_users (customer_id, username, full_name, email, password_hash, status, created_at, updated_at)
       VALUES (?, 'horizon_portal', 'Horizon Portal Admin', 'portal@horizon.example', ?, 'active', ?, ?)`,
      [sample.id, hashPassword('Portal123!'), now, now]
    );
  }
  // Link existing companies under CUS-1001 as sub-customers if not yet linked
  const comps = db.query('SELECT * FROM companies WHERE customer_id = ?', [sample.id]);
  for (let i = 0; i < comps.length; i++) {
    const co = comps[i];
    const linked = db.get('SELECT id FROM customers WHERE linked_company_id = ? OR (parent_customer_id = ? AND name = ?)', [
      co.id,
      sample.id,
      co.name
    ]);
    if (!linked) {
      db.run(
        `INSERT OR IGNORE INTO customers (reference, name, industry, billing_type, account_manager_id, status, parent_customer_id, linked_company_id, tin, city, country, portal_enabled, portal_permissions_json, can_create_api, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '["overview","sender_ids","test_sms","send_sms","messages","reports"]', 0, 'Sub-company', ?, ?)`,
        [
          `${sample.reference}-${i + 1}`,
          co.name,
          sample.industry,
          sample.billing_type,
          sample.account_manager_id,
          co.status,
          sample.id,
          co.id,
          co.tin,
          co.city,
          co.country || 'Ethiopia',
          now,
          now
        ]
      );
    }
  }
}

module.exports = { ensureSampleCustomerSeeded, ensureSamplePortalBackfill };
