const { hashPassword } = require('../utils/crypto');

const ALL_PERMISSIONS = [
  'dashboard:view',
  'dashboard:system_status',
  'customer:read',
  'customer:write',
  'customer:status',
  'customer:billing_read',
  'customer:billing_write',
  'customer:pricing_read',
  'customer:pricing_write',
  'customer:pricing_approve',
  'company:read',
  'company:write',
  'company:status',
  'sender_id:read',
  'sender_id:request',
  'sender_id:review',
  'sender_id:approve',
  'sender_id:suspend',
  'sender_id:override_duplicate',
  'application:read',
  'application:write',
  'application:activate',
  'application:credentials',
  'sms:read',
  'sms:retry',
  'sms:resolve_failed',
  'sms:resolve_delivered',
  'sms:resolve_delivered_approve',
  'sms:bulk_resolve',
  'billing:dashboard',
  'billing:account_read',
  'billing:account_type_change',
  'billing:ledger',
  'billing:payment_record',
  'billing:payment_approve',
  'billing:invoice_read',
  'billing:invoice_approve',
  'billing:invoice_issue',
  'billing:invoice_void',
  'billing:credit_purchase',
  'billing:statement',
  'billing:cycle_run',
  'report:sms',
  'report:financial',
  'user:read',
  'user:write',
  'role:read',
  'role:write',
  'settings:read',
  'settings:message',
  'settings:pricing',
  'settings:integration',
  'settings:user_auth',
  'audit:read'
];

const ROLE_DEFINITIONS = [
  {
    slug: 'super_admin',
    name: 'Super Admin',
    description: 'Full platform access including system settings, roles, overrides, and audit logs.',
    permissions: ALL_PERMISSIONS
  },
  {
    slug: 'account_manager',
    name: 'Account Manager',
    description: 'Onboard and manage customers, companies, applications, and sender ID requests.',
    permissions: [
      'dashboard:view',
      'customer:read',
      'customer:write',
      'customer:status',
      'customer:billing_read',
      'customer:pricing_read',
      'company:read',
      'company:write',
      'company:status',
      'sender_id:read',
      'sender_id:request',
      'application:read',
      'application:write',
      'sms:read',
      'billing:dashboard',
      'billing:account_read',
      'billing:invoice_read',
      'billing:statement',
      'report:sms'
    ]
  },
  {
    slug: 'tech_ops',
    name: 'Technical Operations',
    description: 'Manage API credentials, SMPP routes, sender ID review/approval, retries, and Unknown resolution.',
    permissions: [
      'dashboard:view',
      'dashboard:system_status',
      'customer:read',
      'company:read',
      'sender_id:read',
      'sender_id:request',
      'sender_id:review',
      'sender_id:approve',
      'sender_id:suspend',
      'application:read',
      'application:write',
      'application:activate',
      'application:credentials',
      'sms:read',
      'sms:retry',
      'sms:resolve_failed',
      'sms:resolve_delivered',
      'report:sms',
      'settings:read',
      'settings:message',
      'settings:integration'
    ]
  },
  {
    slug: 'finance_officer',
    name: 'Finance Officer',
    description: 'Manage billing configs, pricing proposals, credit purchases, payments, billing cycles, and statements.',
    permissions: [
      'dashboard:view',
      'customer:read',
      'customer:billing_read',
      'customer:billing_write',
      'customer:pricing_read',
      'customer:pricing_write',
      'company:read',
      'sender_id:read',
      'application:read',
      'sms:read',
      'billing:dashboard',
      'billing:account_read',
      'billing:ledger',
      'billing:payment_record',
      'billing:invoice_read',
      'billing:credit_purchase',
      'billing:statement',
      'billing:cycle_run',
      'report:sms',
      'report:financial'
    ]
  },
  {
    slug: 'finance_approver',
    name: 'Finance Approver',
    description: 'Approve invoices, payments, pricing changes, and Unknown-to-Delivered resolutions.',
    permissions: [
      'dashboard:view',
      'customer:read',
      'customer:billing_read',
      'customer:pricing_read',
      'customer:pricing_write',
      'customer:pricing_approve',
      'company:read',
      'sender_id:read',
      'application:read',
      'sms:read',
      'sms:resolve_delivered_approve',
      'billing:dashboard',
      'billing:account_read',
      'billing:ledger',
      'billing:payment_approve',
      'billing:invoice_read',
      'billing:invoice_approve',
      'billing:invoice_issue',
      'billing:statement',
      'report:sms',
      'report:financial'
    ]
  },
  {
    slug: 'management',
    name: 'Management',
    description: 'Read-only access to dashboards, customer/company/SMS summaries, and reports.',
    permissions: [
      'dashboard:view',
      'customer:read',
      'company:read',
      'sender_id:read',
      'application:read',
      'sms:read',
      'billing:dashboard',
      'billing:account_read',
      'billing:ledger',
      'billing:invoice_read',
      'billing:statement',
      'report:sms',
      'report:financial'
    ]
  }
];

const DEFAULT_SETTINGS = {
  general: {
    platformName: 'Enterprise Bulk SMS Platform',
    timezone: 'Africa/Addis_Ababa',
    locale: 'en-US',
    retentionMessagesDays: 90,
    retentionDlrsMonths: 12,
    retentionAuditMonths: 24,
    idleTimeoutMin: 30
  },
  pricing: {
    defaultRatePerSegment: 0.45,
    destinationGroups: [
      { name: 'default', label: 'National Standard', prefixes: ['+251'], rate: 0.45 },
      { name: 'international', label: 'International', prefixes: ['+'], rate: 1.5 }
    ],
    effectiveDateHandling: 'immediate_or_scheduled'
  },
  billing: {
    dlrWindowHours: 24,
    autoSuspendOnZeroBalance: true,
    postpaidLimitBehavior: 'block',
    invoiceDueDays: 30,
    statementFooter: 'Thank you for your business. Billing is strictly based on confirmed delivered SMS segments.'
  },
  currency_tax: {
    currency: 'ETB',
    taxLabel: 'VAT',
    taxRate: 15,
    taxId: 'TIN-0001234567'
  },
  message: {
    maxRecipientsPerRequest: 1000,
    retryLimit: 2,
    retryBackoffSeconds: 60,
    autoResendEnabled: true,
    pendingResendMinutes: 5,
    failedResendDelaySeconds: 60,
    autoResendIntervalSeconds: 60,
    queueWarningThreshold: 1000,
    pendingDlrAlertThreshold: 50,
    rejectedAlertPct: 10,
    categories: ['OTP', 'Transactional', 'Alert', 'Marketing'],
    encodingMode: 'auto',
    gsm7SingleLimit: 160,
    gsm7ConcatLimit: 153,
    ucs2SingleLimit: 70,
    ucs2ConcatLimit: 67,
    requireE164: true,
    defaultPrefix: '',
    defaultFooter: ''
  },
  sender_ids: {
    maxPerCompany: 20,
    defaultExpiryMonths: 12,
    alphanumericAllowedRoutes: ['default'],
    conflictOverrideNote: 'Duplicate sender IDs across companies require regulatory proof and Super Admin override.'
  },
  users_auth: {
    minPasswordLength: 8,
    requireComplexity: true,
    twofaRequired: false,
    loginLockoutAttempts: 5
  },
  test_mode: {
    enabled: true,
    label: 'TEST SMS - NOT A REAL TRANSACTION',
    labelPosition: 'prefix',
    maskChar: '*',
    maskStyle: 'fixed',
    fixedMaskLength: 2,
    maskNumbers: true,
    maskCurrency: true,
    currencyTokens: ['ETB', 'Birr', 'Br', 'USD', 'EUR', 'GBP', '$', '€', '£'],
    deliveryMode: 'live_masked',
    maxRecipientsPerRequest: 5,
    dailyLimitPerCustomer: 50,
    requireTestBeforeLive: true
  },
  integrations: {
    apiBaseUrl: 'http://localhost:3000',
    sandboxMode: true,
    dlrEsmClassMask: 4
  }
};

function ensureSeeded(db, config = {}) {
  const now = new Date().toISOString();

  db.transaction(() => {
    for (const roleDef of ROLE_DEFINITIONS) {
      let role = db.get('SELECT id FROM roles WHERE slug = ?', [roleDef.slug]);
      if (!role) {
        const res = db.run('INSERT INTO roles (slug, name, description) VALUES (?, ?, ?)', [
          roleDef.slug,
          roleDef.name,
          roleDef.description
        ]);
        role = { id: Number(res.lastInsertRowid) };
      }

      const existingCount = db.get('SELECT COUNT(*) AS cnt FROM role_permissions WHERE role_id = ?', [role.id]).cnt;
      if (existingCount === 0) {
        const allowedSet = new Set(roleDef.permissions);
        for (const perm of ALL_PERMISSIONS) {
          db.run(
            'INSERT INTO role_permissions (role_id, permission_key, allowed) VALUES (?, ?, ?)',
            [role.id, perm, allowedSet.has(perm) ? 1 : 0]
          );
        }
      }
    }

    const userCount = db.get('SELECT COUNT(*) AS cnt FROM users').cnt;
    if (userCount === 0) {
      const defaultUsers = [
        { username: 'admin', fullName: 'Platform Super Admin', email: 'admin@smsplatform.local', roleSlug: 'super_admin' },
        { username: 'am_user', fullName: 'Selam Account Manager', email: 'am@smsplatform.local', roleSlug: 'account_manager' },
        { username: 'ops_user', fullName: 'Dawit Tech Ops', email: 'ops@smsplatform.local', roleSlug: 'tech_ops' },
        { username: 'fo_user', fullName: 'Hanna Finance Officer', email: 'fo@smsplatform.local', roleSlug: 'finance_officer' },
        { username: 'fa_user', fullName: 'Yonas Finance Approver', email: 'fa@smsplatform.local', roleSlug: 'finance_approver' },
        { username: 'mgmt_user', fullName: 'Blen Management', email: 'mgmt@smsplatform.local', roleSlug: 'management' }
      ];
      const defaultPwHash = hashPassword('Admin123!');
      for (const u of defaultUsers) {
        const role = db.get('SELECT id FROM roles WHERE slug = ?', [u.roleSlug]);
        db.run(
          `INSERT INTO users (username, full_name, email, role_id, status, twofa_enabled, password_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'active', 0, ?, ?, ?)`,
          [u.username, u.fullName, u.email, role.id, defaultPwHash, now, now]
        );
      }
    }

    for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
      const existing = db.get('SELECT key FROM settings WHERE key = ?', [key]);
      if (!existing) {
        db.run('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)', [
          key,
          JSON.stringify(val),
          now
        ]);
      }
    }

    const routeCount = db.get('SELECT COUNT(*) AS cnt FROM smpp_routes').cnt;
    if (routeCount === 0 && config.smppDefaults && config.smppDefaults.host) {
      db.run(
        `INSERT INTO smpp_routes (name, host, port, system_id, password, bind_type, throughput, allow_alphanumeric, enabled, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'transceiver', 50, 1, 1, 'disconnected', ?, ?)`,
        [
          'Primary SMSC',
          config.smppDefaults.host,
          config.smppDefaults.port || 2775,
          config.smppDefaults.systemId || '',
          config.smppDefaults.password || '',
          now,
          now
        ]
      );
    }
  });
}

module.exports = {
  ALL_PERMISSIONS,
  ROLE_DEFINITIONS,
  DEFAULT_SETTINGS,
  ensureSeeded
};
