const MIGRATIONS = [
  {
    version: 1,
    name: '001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS roles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS role_permissions (
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        permission_key TEXT NOT NULL,
        allowed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (role_id, permission_key)
      );

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        role_id INTEGER NOT NULL REFERENCES roles(id),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        twofa_enabled INTEGER NOT NULL DEFAULT 0,
        password_hash TEXT NOT NULL,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        invite_token TEXT,
        invite_expires_at TEXT,
        last_login_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reference TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL UNIQUE,
        industry TEXT NOT NULL DEFAULT 'Other',
        billing_type TEXT NOT NULL CHECK (billing_type IN ('prepaid', 'postpaid')),
        account_manager_id INTEGER REFERENCES users(id),
        status TEXT NOT NULL DEFAULT 'lead' CHECK (status IN ('lead', 'active', 'suspended', 'terminated')),
        auto_suspend_zero_balance INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customer_contacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        is_primary INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customer_pricing (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        destination_group TEXT NOT NULL DEFAULT 'default',
        rate_per_segment REAL NOT NULL,
        effective_from TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending_approval', 'superseded', 'rejected')),
        requested_by INTEGER REFERENCES users(id),
        approved_by INTEGER REFERENCES users(id),
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS companies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        tin TEXT NOT NULL UNIQUE,
        registration_no TEXT NOT NULL DEFAULT '',
        address TEXT NOT NULL DEFAULT '',
        city TEXT NOT NULL DEFAULT '',
        country TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS company_contacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        is_primary INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contracts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        contract_no TEXT NOT NULL UNIQUE,
        start_date TEXT NOT NULL,
        end_date TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired')),
        document_path TEXT NOT NULL DEFAULT '',
        document_name TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sender_ids (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        value TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('numeric', 'alphanumeric')),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'under_review', 'approved', 'active', 'rejected', 'suspended', 'expired')),
        operators_json TEXT NOT NULL DEFAULT '[]',
        requested_by INTEGER REFERENCES users(id),
        reviewed_by INTEGER REFERENCES users(id),
        requested_at TEXT,
        activated_at TEXT,
        expiry_date TEXT,
        rejection_reason TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (company_id, value)
      );

      CREATE TABLE IF NOT EXISTS sender_id_documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_id_id INTEGER NOT NULL REFERENCES sender_ids(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        file_size INTEGER NOT NULL DEFAULT 0,
        uploaded_by INTEGER REFERENCES users(id),
        uploaded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sender_id_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender_id_id INTEGER NOT NULL REFERENCES sender_ids(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        actor_id INTEGER REFERENCES users(id),
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        company_id INTEGER REFERENCES companies(id),
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'Other',
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'terminated')),
        daily_limit INTEGER NOT NULL DEFAULT 0,
        rate_limit_per_min INTEGER NOT NULL DEFAULT 0,
        default_category TEXT NOT NULL DEFAULT 'Transactional',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS application_sender_ids (
        application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        sender_id_id INTEGER NOT NULL REFERENCES sender_ids(id) ON DELETE CASCADE,
        allowed INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (application_id, sender_id_id)
      );

      CREATE TABLE IF NOT EXISTS credentials (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        api_key TEXT NOT NULL UNIQUE,
        secret_hash TEXT NOT NULL,
        last4 TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
        test_flag INTEGER NOT NULL DEFAULT 0,
        generated_at TEXT NOT NULL,
        generated_by INTEGER REFERENCES users(id),
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS api_activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        application_id INTEGER REFERENCES applications(id) ON DELETE CASCADE,
        route TEXT NOT NULL,
        method TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error_code TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS smpp_routes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 2775,
        system_id TEXT NOT NULL DEFAULT '',
        password TEXT NOT NULL DEFAULT '',
        bind_type TEXT NOT NULL DEFAULT 'transceiver' CHECK (bind_type IN ('transceiver', 'transmitter')),
        throughput INTEGER NOT NULL DEFAULT 50,
        allow_alphanumeric INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'disconnected',
        last_bound_at TEXT,
        last_dlr_at TEXT,
        error_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bulk_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bulk_code TEXT NOT NULL UNIQUE,
        external_ref TEXT NOT NULL DEFAULT '',
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        application_id INTEGER NOT NULL REFERENCES applications(id),
        sender_id_id INTEGER NOT NULL REFERENCES sender_ids(id),
        category TEXT NOT NULL DEFAULT 'Transactional',
        text TEXT NOT NULL,
        encoding TEXT NOT NULL DEFAULT 'gsm7',
        segments_per_recipient INTEGER NOT NULL DEFAULT 1,
        segment_count_total INTEGER NOT NULL DEFAULT 0,
        recipient_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processing', 'completed', 'partial')),
        received_at TEXT NOT NULL,
        completed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sms_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bulk_request_id INTEGER REFERENCES bulk_requests(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL UNIQUE,
        smsc_message_id TEXT,
        smpp_route_id INTEGER REFERENCES smpp_routes(id),
        customer_id INTEGER REFERENCES customers(id),
        application_id INTEGER REFERENCES applications(id),
        sender_id_id INTEGER REFERENCES sender_ids(id),
        company_id INTEGER REFERENCES companies(id),
        recipient TEXT NOT NULL,
        text TEXT NOT NULL,
        encoding TEXT NOT NULL DEFAULT 'gsm7',
        segments INTEGER NOT NULL DEFAULT 1,
        category TEXT NOT NULL DEFAULT 'Transactional',
        status TEXT NOT NULL DEFAULT 'accepted' CHECK (status IN ('accepted', 'queued', 'submitted', 'delivered', 'failed', 'rejected', 'unknown')),
        billing_state TEXT NOT NULL DEFAULT 'none' CHECK (billing_state IN ('none', 'reserved', 'billable', 'unbilled', 'invoiced', 'released')),
        unit_rate REAL NOT NULL DEFAULT 0,
        reserved_amount REAL NOT NULL DEFAULT 0,
        billed_amount REAL NOT NULL DEFAULT 0,
        invoice_id INTEGER,
        dlr_callback_url TEXT NOT NULL DEFAULT '',
        error_code TEXT NOT NULL DEFAULT '',
        error_text TEXT NOT NULL DEFAULT '',
        retry_count INTEGER NOT NULL DEFAULT 0,
        retry_of INTEGER REFERENCES sms_messages(id),
        submitted_at TEXT,
        delivered_at TEXT,
        resolved_by INTEGER REFERENCES users(id),
        resolved_reason TEXT NOT NULL DEFAULT '',
        pending_resolution_status TEXT,
        pending_resolution_by INTEGER REFERENCES users(id),
        pending_resolution_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sms_smsc_id ON sms_messages(smsc_message_id);
      CREATE INDEX IF NOT EXISTS idx_sms_customer_status ON sms_messages(customer_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_sms_bulk ON sms_messages(bulk_request_id);

      CREATE TABLE IF NOT EXISTS sms_status_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sms_message_id INTEGER NOT NULL REFERENCES sms_messages(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'system',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS delivery_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sms_message_id INTEGER NOT NULL REFERENCES sms_messages(id) ON DELETE CASCADE,
        segment_no INTEGER NOT NULL DEFAULT 1,
        smsc_message_id TEXT NOT NULL,
        receipt_code TEXT NOT NULL DEFAULT '',
        receipt_text TEXT NOT NULL DEFAULT '',
        operator_timestamp TEXT,
        received_at TEXT NOT NULL,
        raw_pdu_ref TEXT NOT NULL DEFAULT '',
        UNIQUE (smsc_message_id, segment_no)
      );

      CREATE TABLE IF NOT EXISTS billing_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('prepaid', 'postpaid')),
        currency TEXT NOT NULL DEFAULT 'ETB',
        balance REAL NOT NULL DEFAULT 0,
        credit_limit REAL NOT NULL DEFAULT 0,
        unbilled_amount REAL NOT NULL DEFAULT 0,
        low_balance_threshold REAL NOT NULL DEFAULT 100,
        cycle_day INTEGER NOT NULL DEFAULT 1,
        statement_emails TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ledger_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entry_code TEXT NOT NULL UNIQUE,
        account_id INTEGER NOT NULL REFERENCES billing_accounts(id) ON DELETE CASCADE,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('purchase', 'reservation', 'release', 'delivery_deduction', 'adjustment', 'invoice_issue', 'payment', 'writeoff', 'refund')),
        amount REAL NOT NULL,
        balance_after REAL NOT NULL,
        reference_type TEXT NOT NULL DEFAULT '',
        reference_id TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_no TEXT NOT NULL UNIQUE,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        subtotal REAL NOT NULL DEFAULT 0,
        tax_rate REAL NOT NULL DEFAULT 0,
        tax_amount REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL DEFAULT 0,
        paid_amount REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'issued', 'part_paid', 'paid', 'void')),
        due_date TEXT NOT NULL,
        approved_by INTEGER REFERENCES users(id),
        issued_by INTEGER REFERENCES users(id),
        issued_at TEXT,
        void_reason TEXT NOT NULL DEFAULT '',
        created_by INTEGER REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invoice_line_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        company_id INTEGER REFERENCES companies(id),
        application_id INTEGER REFERENCES applications(id),
        segments INTEGER NOT NULL DEFAULT 0,
        rate REAL NOT NULL DEFAULT 0,
        amount REAL NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_no TEXT NOT NULL UNIQUE,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        amount REAL NOT NULL,
        method TEXT NOT NULL CHECK (method IN ('Bank transfer', 'Cheque', 'Cash', 'Other')),
        reference TEXT NOT NULL DEFAULT '',
        paid_at TEXT NOT NULL,
        applied_invoice_id INTEGER REFERENCES invoices(id),
        applied_type TEXT NOT NULL CHECK (applied_type IN ('credit_purchase', 'invoice_payment', 'unapplied')),
        attachment_path TEXT NOT NULL DEFAULT '',
        attachment_name TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved')),
        recorded_by INTEGER REFERENCES users(id),
        approved_by INTEGER REFERENCES users(id),
        approved_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_id INTEGER REFERENCES users(id),
        actor_username TEXT NOT NULL DEFAULT 'system',
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        action TEXT NOT NULL,
        before_json TEXT,
        after_json TEXT,
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_by INTEGER REFERENCES users(id),
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_stats (
        date TEXT NOT NULL,
        customer_id INTEGER NOT NULL DEFAULT 0,
        company_id INTEGER NOT NULL DEFAULT 0,
        application_id INTEGER NOT NULL DEFAULT 0,
        sender_id_id INTEGER NOT NULL DEFAULT 0,
        submitted INTEGER NOT NULL DEFAULT 0,
        delivered INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0,
        rejected INTEGER NOT NULL DEFAULT 0,
        unknown INTEGER NOT NULL DEFAULT 0,
        billable_segments INTEGER NOT NULL DEFAULT 0,
        revenue REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (date, customer_id, company_id, application_id, sender_id_id)
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id),
        target_role TEXT,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        link TEXT NOT NULL DEFAULT '',
        entity_type TEXT NOT NULL DEFAULT '',
        entity_id TEXT NOT NULL DEFAULT '',
        read_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS saved_views (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        report_type TEXT NOT NULL,
        name TEXT NOT NULL,
        params_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS job_runs (
        job_name TEXT PRIMARY KEY,
        last_run_at TEXT NOT NULL,
        status TEXT NOT NULL,
        summary_json TEXT NOT NULL DEFAULT '{}'
      );
    `
  },
  {
    version: 2,
    name: '002_company_hierarchy_and_portal',
    sql: `
      ALTER TABLE customers ADD COLUMN parent_customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL;
      ALTER TABLE customers ADD COLUMN linked_company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL;
      ALTER TABLE customers ADD COLUMN tin TEXT NOT NULL DEFAULT '';
      ALTER TABLE customers ADD COLUMN city TEXT NOT NULL DEFAULT '';
      ALTER TABLE customers ADD COLUMN country TEXT NOT NULL DEFAULT 'Ethiopia';
      ALTER TABLE customers ADD COLUMN portal_enabled INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE customers ADD COLUMN portal_permissions_json TEXT NOT NULL DEFAULT '["overview","sub_customers","sender_ids","send_sms","messages","reports"]';
      ALTER TABLE customers ADD COLUMN can_create_api INTEGER NOT NULL DEFAULT 0;

      CREATE INDEX IF NOT EXISTS idx_customers_parent ON customers(parent_customer_id);

      CREATE TABLE IF NOT EXISTS portal_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        username TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        permissions_json TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        last_login_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS portal_sessions (
        token TEXT PRIMARY KEY,
        portal_user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `
  },
  {
    version: 3,
    name: '003_test_sms_mode',
    sql: `
      ALTER TABLE sms_messages ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sms_messages ADD COLUMN original_text TEXT NOT NULL DEFAULT '';
      ALTER TABLE bulk_requests ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE credentials ADD COLUMN label TEXT NOT NULL DEFAULT '';
      CREATE INDEX IF NOT EXISTS idx_sms_test ON sms_messages(is_test, customer_id, created_at);

      UPDATE customers
      SET portal_permissions_json = json_insert(portal_permissions_json, '$[#]', 'test_sms')
      WHERE json_valid(portal_permissions_json)
        AND portal_permissions_json LIKE '%send_sms%'
        AND portal_permissions_json NOT LIKE '%test_sms%';
    `
  }
];

function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  for (const m of MIGRATIONS) {
    const existing = db.get('SELECT version FROM schema_migrations WHERE version = ?', [m.version]);
    if (!existing) {
      db.transaction(() => {
        db.exec(m.sql);
        db.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)', [
          m.version,
          m.name,
          new Date().toISOString()
        ]);
      });
    }
  }
}

module.exports = { runMigrations };
