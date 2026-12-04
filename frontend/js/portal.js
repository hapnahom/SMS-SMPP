import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from './api.js';

const state = {
  user: null,
  tab: 'overview',
  theme: localStorage.getItem('sms_theme') || 'light',
  sidebarCollapsed: false,
  mobileNavOpen: false
};

if (state.theme === 'dark') {
  document.documentElement.setAttribute('data-theme', 'dark');
}

function hasPerm(p) {
  return state.user && Array.isArray(state.user.permissions) && state.user.permissions.includes(p);
}

function renderPortalLogin() {
  document.getElementById('portal-app').innerHTML = `
    <div class="login-wrap">
      <div class="login-card">
        <div class="brand-mark" style="margin-bottom:14px;">
          <div class="brand-badge">CO</div>
          <div>
            <div style="font-weight:700;font-size:15px;">Company SMS Portal</div>
            <div class="muted">Self-Service Bulk SMS & Sub-Company Workspace</div>
          </div>
        </div>
        <form id="portal-login-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="form-field">
            <label class="form-label">Portal Username or Email</label>
            <input class="form-input" id="pl-user" value="horizon_portal" required />
          </div>
          <div class="form-field">
            <label class="form-label">Password</label>
            <input class="form-input" id="pl-pass" type="password" value="Portal123!" required />
          </div>
          <button class="btn btn-primary" type="submit">Sign In to Portal</button>
        </form>
        <div class="muted" style="margin-top:14px;border-top:1px solid var(--border);padding-top:10px;">
          Sample Company Login: <span class="mono">horizon_portal</span> / <span class="mono">Portal123!</span>
        </div>
      </div>
    </div>
  `;

  document.getElementById('portal-login-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/portal/login', {
        method: 'POST',
        body: {
          username: document.getElementById('pl-user').value,
          password: document.getElementById('pl-pass').value
        }
      });
      state.user = res.user;
      state.tab = (state.user.permissions && state.user.permissions[0]) || 'overview';
      showToast(`Welcome, ${res.user.fullName}`);
      renderPortal();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

async function renderPortal() {
  if (!state.user) {
    try {
      const me = await api('/api/portal/me');
      state.user = me.user;
    } catch {
      renderPortalLogin();
      return;
    }
  }

  const navItems = [
    { id: 'overview', icon: '◈', label: 'Overview', show: hasPerm('overview') },
    { id: 'sub_customers', icon: '▤', label: 'Sub-Companies', show: hasPerm('sub_customers') },
    { id: 'sender_ids', icon: '✦', label: 'Sender IDs', show: hasPerm('sender_ids') },
    { id: 'send_sms', icon: '✉', label: 'Send Bulk SMS', show: hasPerm('send_sms') },
    { id: 'messages', icon: '☰', label: 'Message Logs', show: hasPerm('messages') },
    { id: 'api_keys', icon: '⚙', label: 'API Keys', show: hasPerm('api_keys') },
    { id: 'billing', icon: '₿', label: 'Billing & Balance', show: hasPerm('billing') },
    { id: 'reports', icon: '◔', label: 'Reports', show: hasPerm('reports') }
  ].filter((i) => i.show);

  if (!navItems.some((n) => n.id === state.tab) && navItems.length > 0) {
    state.tab = navItems[0].id;
  }

  document.getElementById('portal-app').innerHTML = `
    <div class="shell">
      <div class="sidebar-backdrop ${state.mobileNavOpen ? 'open' : ''}" id="p-backdrop"></div>
      <aside class="sidebar ${state.sidebarCollapsed ? 'collapsed' : ''} ${state.mobileNavOpen ? 'mobile-open' : ''}" id="p-sidebar">
        <div class="brand">
          <span class="brand-mark">
            <span class="brand-badge">CO</span>
            <span class="brand-text">${escapeHtml(state.user.parentCompanyName)}</span>
          </span>
        </div>
        <nav class="nav">
          <div class="nav-group-label">Company Portal</div>
          ${navItems
            .map(
              (n) => `
            <a class="nav-item ${state.tab === n.id ? 'active' : ''}" href="#" data-ptab="${n.id}" title="${escapeHtml(n.label)}">
              <span class="nav-icon">${n.icon}</span>
              <span class="nav-label">${escapeHtml(n.label)}</span>
            </a>
          `
            )
            .join('')}
        </nav>
      </aside>

      <div class="main-col">
        <header class="topbar">
          <div class="topbar-left">
            <button class="hamburger-btn" id="p-hamburger" type="button" aria-label="Toggle menu">☰</button>
            <div class="breadcrumb">
              <span>${escapeHtml(state.user.parentCompanyName)}</span>
              <span>/</span>
              <strong>${escapeHtml((navItems.find((n) => n.id === state.tab) || {}).label || 'Portal')}</strong>
            </div>
          </div>
          <div class="topbar-right">
            <div class="header-pill-group">
              <button class="icon-btn" id="p-theme" type="button">${state.theme === 'dark' ? '☀' : '☾'}</button>
            </div>
            <span class="muted">${escapeHtml(state.user.fullName)}</span>
            <button class="btn btn-secondary btn-sm" id="p-logout">Logout</button>
          </div>
        </header>
        <main class="content" id="portal-content">
          <div class="card muted">Loading...</div>
        </main>
      </div>
    </div>
  `;

  const sidebar = document.getElementById('p-sidebar');
  const backdrop = document.getElementById('p-backdrop');
  document.getElementById('p-hamburger').onclick = () => {
    if (window.innerWidth < 900) {
      state.mobileNavOpen = !state.mobileNavOpen;
      sidebar.classList.toggle('mobile-open', state.mobileNavOpen);
      backdrop.classList.toggle('open', state.mobileNavOpen);
    } else {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
    }
  };
  backdrop.onclick = () => {
    state.mobileNavOpen = false;
    sidebar.classList.remove('mobile-open');
    backdrop.classList.remove('open');
  };
  document.getElementById('p-theme').onclick = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('sms_theme', state.theme);
    document.documentElement.setAttribute('data-theme', state.theme === 'dark' ? 'dark' : '');
    renderPortal();
  };
  document.getElementById('p-logout').onclick = async () => {
    await api('/api/portal/logout', { method: 'POST' });
    state.user = null;
    renderPortalLogin();
  };
  document.querySelectorAll('[data-ptab]').forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      state.tab = a.dataset.ptab;
      state.mobileNavOpen = false;
      renderPortal();
    };
  });

  const content = document.getElementById('portal-content');
  try {
    if (state.tab === 'overview') await renderOverviewTab(content);
    else if (state.tab === 'sub_customers') await renderSubsTab(content);
    else if (state.tab === 'sender_ids') await renderSendersTab(content);
    else if (state.tab === 'send_sms') await renderSendTab(content);
    else if (state.tab === 'messages') await renderMessagesTab(content);
    else if (state.tab === 'api_keys') await renderApiKeysTab(content);
    else if (state.tab === 'billing') await renderBillingTab(content);
    else if (state.tab === 'reports') await renderReportsTab(content);
  } catch (err) {
    if (err.status === 401) {
      state.user = null;
      renderPortalLogin();
      return;
    }
    content.innerHTML = `<div class="card" style="color:var(--danger);">${escapeHtml(err.message)}</div>`;
  }
}

async function renderOverviewTab(content) {
  const { account, subCount, senderCount, smsStats, recentMessages } = await api('/api/portal/overview');
  content.innerHTML = `
    <div class="page-header"><h1 class="page-title">${escapeHtml(state.user.parentCompanyName)} — Portal Overview</h1></div>
    <div class="metrics-grid">
      <div class="metric-card"><div class="metric-label">${account?.type === 'postpaid' ? 'Unbilled Usage' : 'Available Balance'}</div><div class="metric-value">${account ? (account.type === 'postpaid' ? account.unbilled_amount : account.balance).toFixed(2) : '0.00'}</div><div class="metric-sub">${escapeHtml(account?.currency || 'ETB')} (${escapeHtml(account?.type || 'prepaid')})</div></div>
      <div class="metric-card"><div class="metric-label">Sub-Companies</div><div class="metric-value">${subCount}</div></div>
      <div class="metric-card"><div class="metric-label">Active Sender IDs</div><div class="metric-value">${senderCount}</div></div>
      <div class="metric-card"><div class="metric-label">Total SMS / Delivered</div><div class="metric-value">${smsStats.total || 0} / ${smsStats.delivered || 0}</div><div class="metric-sub">${smsStats.failed || 0} failed</div></div>
    </div>
    <div class="card">
      <h3 class="section-header">Recent Messages</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Message ID</th><th>Parent Company</th><th>Sender ID</th><th>Recipient</th><th>Segs</th><th>Status</th><th>Time</th></tr></thead>
          <tbody>
            ${
              recentMessages.length === 0
                ? `<tr><td colspan="7" class="empty-state">No messages sent yet.</td></tr>`
                : recentMessages.map((m) => `<tr><td class="mono">${escapeHtml(m.message_id)}</td><td><strong>${escapeHtml(m.parent_company_name)}</strong></td><td class="mono">${escapeHtml(m.sender_value)}</td><td class="mono">${escapeHtml(m.recipient)}</td><td class="mono">${m.segments}</td><td>${statusPill(m.status)}</td><td class="muted">${fmtDate(m.created_at)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

async function renderSubsTab(content) {
  const { subCustomers } = await api('/api/portal/sub-customers');
  content.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Sub-Companies / Customers (${subCustomers.length})</h1>
      <button class="btn btn-primary" id="p-add-sub">+ Add Sub-Company</button>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Ref</th><th>Name</th><th>TIN</th><th>City</th><th>Sender IDs</th><th>Status</th></tr></thead>
          <tbody>
            ${
              subCustomers.length === 0
                ? `<tr><td colspan="6" class="empty-state">No sub-companies created yet.</td></tr>`
                : subCustomers.map((s) => `<tr><td class="mono">${escapeHtml(s.reference)}</td><td><strong>${escapeHtml(s.name)}</strong></td><td class="mono">${escapeHtml(s.tin)}</td><td>${escapeHtml(s.city || '—')}</td><td class="mono">${s.sender_ids_count}</td><td>${statusPill(s.status)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
  document.getElementById('p-add-sub').onclick = () => {
    openModal({
      title: 'Add Sub-Company / Customer',
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field"><label class="form-label">Name *</label><input class="form-input" id="ps-name" required /></div>
          <div class="form-field"><label class="form-label">TIN *</label><input class="form-input mono" id="ps-tin" required /></div>
          <div class="form-field"><label class="form-label">City</label><input class="form-input" id="ps-city" /></div>
          <div class="form-field"><label class="form-label">Country</label><input class="form-input" id="ps-country" value="Ethiopia" /></div>
        </div>
      `,
      footerHtml: `<button class="btn btn-secondary" id="ps-cancel">Cancel</button><button class="btn btn-primary" id="ps-save">Create</button>`,
      onMount(close) {
        document.getElementById('ps-cancel').onclick = close;
        document.getElementById('ps-save').onclick = async () => {
          try {
            await api('/api/portal/sub-customers', {
              method: 'POST',
              body: {
                name: document.getElementById('ps-name').value,
                tin: document.getElementById('ps-tin').value,
                city: document.getElementById('ps-city').value,
                country: document.getElementById('ps-country').value
              }
            });
            showToast('Sub-company created');
            close();
            renderPortal();
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      }
    });
  };
}

async function renderSendersTab(content) {
  const { senderIds } = await api('/api/portal/sender-ids');
  content.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Sender IDs (${senderIds.length})</h1>
      <button class="btn btn-primary" id="p-req-sid">+ Request Sender ID</button>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Value</th><th>Type</th><th>Owner</th><th>Status</th><th>Activated</th></tr></thead>
          <tbody>
            ${
              senderIds.length === 0
                ? `<tr><td colspan="5" class="empty-state">No sender IDs yet.</td></tr>`
                : senderIds.map((s) => `<tr><td class="mono"><strong>${escapeHtml(s.value)}</strong></td><td>${s.type === 'numeric' ? 'Number' : 'Company Name'}</td><td>${escapeHtml(s.company_name)}</td><td>${statusPill(s.status)}</td><td class="muted">${fmtDate(s.activated_at)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
  document.getElementById('p-req-sid').onclick = () => {
    openModal({
      title: 'Request Sender ID',
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field"><label class="form-label">Type</label><select class="form-select" id="psid-type"><option value="numeric">Number (4–15 digits)</option><option value="alphanumeric">Company Name (1–11 chars)</option></select></div>
          <div class="form-field"><label class="form-label">Value *</label><input class="form-input mono" id="psid-val" placeholder="6301 or MYBRAND" /></div>
          <div class="form-field full"><label class="form-label">Notes</label><input class="form-input" id="psid-notes" /></div>
        </div>
      `,
      footerHtml: `<button class="btn btn-secondary" id="psid-cancel">Cancel</button><button class="btn btn-primary" id="psid-save">Submit Request</button>`,
      onMount(close) {
        document.getElementById('psid-cancel').onclick = close;
        document.getElementById('psid-save').onclick = async () => {
          try {
            await api('/api/portal/sender-ids', {
              method: 'POST',
              body: {
                type: document.getElementById('psid-type').value,
                value: document.getElementById('psid-val').value,
                notes: document.getElementById('psid-notes').value
              }
            });
            showToast('Sender ID request submitted for review');
            close();
            renderPortal();
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      }
    });
  };
}

async function renderSendTab(content) {
  const { senderIds } = await api('/api/portal/sender-ids');
  const activeSenders = senderIds.filter((s) => s.status === 'active');
  let imported = [];

  content.innerHTML = `
    <div class="page-header"><h1 class="page-title">Send Bulk SMS (${escapeHtml(state.user.parentCompanyName)})</h1></div>
    <div class="card">
      <form id="p-send-form" class="form-grid">
        <div class="form-field">
          <label class="form-label">Sender ID *</label>
          <select class="form-select" name="senderId" required>
            ${
              activeSenders.length === 0
                ? `<option value="">No active sender IDs</option>`
                : activeSenders.map((s) => `<option value="${escapeHtml(s.value)}">${escapeHtml(s.value)} (${s.type === 'numeric' ? 'Number' : 'Company Name'})</option>`).join('')
            }
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Category</label>
          <select class="form-select" name="category"><option>Transactional</option><option>OTP</option><option>Alert</option><option>Marketing</option></select>
        </div>
        <div class="form-field full">
          <label class="form-label">Recipients (paste numbers OR import CSV/TXT below)</label>
          <textarea class="form-textarea mono" id="p-recipients" rows="2" placeholder="+251911000001, +251911000002">+251911000001</textarea>
        </div>
        <div class="form-field full">
          <label class="form-label">Import CSV / TXT File (optional)</label>
          <input class="form-input" type="file" id="p-file-import" accept=".csv,.txt" style="height:auto;padding:8px;" />
          <div class="form-help" id="p-file-info">Parsed numbers will populate the recipients box.</div>
        </div>
        <div class="form-field full">
          <label class="form-label">Message Text *</label>
          <textarea class="form-textarea" name="text" required>Hello from ${escapeHtml(state.user.parentCompanyName)}!</textarea>
        </div>
        <div class="form-field full">
          <button class="btn btn-primary" type="submit" style="width:fit-content;">Send Bulk SMS</button>
        </div>
      </form>
    </div>
  `;

  document.getElementById('p-file-import').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const nums = [];
    for (const line of text.split(/\r?\n/)) {
      for (const tok of line.split(/[,;\t]/)) {
        const clean = tok.trim().replace(/^["']|["']$/g, '');
        if (/^\+?\d{7,15}$/.test(clean.replace(/[\s\-()]/g, ''))) nums.push(clean);
      }
    }
    imported = [...new Set(nums)];
    document.getElementById('p-recipients').value = imported.join(', ');
    document.getElementById('p-file-info').textContent = `Imported ${imported.length} numbers from ${file.name}`;
  };

  document.getElementById('p-send-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const recipients = String(document.getElementById('p-recipients').value)
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await api('/api/portal/sms/send', {
        method: 'POST',
        body: { senderId: fd.get('senderId'), category: fd.get('category'), recipients, text: fd.get('text') }
      });
      showToast(`Sent ${res.recipientCount} message(s) as ${res.parentCompanyName}`);
      state.tab = 'messages';
      renderPortal();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

async function renderMessagesTab(content) {
  const { messages } = await api('/api/portal/messages');
  content.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Message Logs (<span id="pm-count">${messages.length}</span>)</h1>
      <a class="btn btn-secondary" href="/api/portal/messages?format=csv">Export CSV</a>
    </div>
    <div class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="pm-search" placeholder="Search recipient, sender, ID..." style="width:220px;" />
          <select class="form-select" id="pm-status" style="width:140px;">
            <option value="">All Statuses</option>
            <option value="delivered">Delivered</option><option value="submitted">Submitted</option><option value="failed">Failed</option><option value="rejected">Rejected</option>
          </select>
          <input class="form-input mono" type="date" id="pm-from" style="width:140px;" />
          <input class="form-input mono" type="date" id="pm-to" style="width:140px;" />
          <button class="btn btn-secondary btn-sm" id="pm-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>Message ID</th><th>Parent Company</th><th>Sender ID</th><th>Recipient</th><th>Segs</th><th>Status</th><th>Time</th><th>Action</th></tr></thead>
          <tbody id="pm-tbody"></tbody>
        </table>
      </div>
    </div>
  `;
  function renderRows() {
    const q = document.getElementById('pm-search').value.trim().toLowerCase();
    const st = document.getElementById('pm-status').value;
    const from = document.getElementById('pm-from').value;
    const to = document.getElementById('pm-to').value;
    const filtered = messages.filter((m) => {
      if (st && m.status !== st) return false;
      if (from && m.created_at < from) return false;
      if (to && m.created_at > to + 'T23:59:59.999Z') return false;
      if (q && !`${m.message_id} ${m.recipient} ${m.sender_value || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
    document.getElementById('pm-count').textContent = filtered.length;
    document.getElementById('pm-tbody').innerHTML =
      filtered.length === 0
        ? `<tr><td colspan="8" class="empty-state">No messages match filters.</td></tr>`
        : filtered
            .map(
              (m) => `<tr>
                <td class="mono">${escapeHtml(m.message_id)}</td>
                <td><strong>${escapeHtml(m.parent_company_name)}</strong></td>
                <td class="mono">${escapeHtml(m.sender_value)}</td>
                <td class="mono">${escapeHtml(m.recipient)}</td>
                <td class="mono">${m.segments}</td>
                <td>${statusPill(m.status)}</td>
                <td class="muted">${fmtDate(m.created_at)}</td>
                <td>${['accepted', 'queued', 'submitted', 'unknown', 'failed'].includes(m.status) ? `<button class="btn btn-sm btn-secondary" data-portal-retry="${m.id}">Resend</button>` : ''}</td>
              </tr>`
            )
            .join('');
    document.querySelectorAll('button[data-portal-retry]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api(`/api/portal/messages/${btn.dataset.portalRetry}/retry`, { method: 'POST', body: {} });
          showToast('Message resent');
          renderMessagesTab(content);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    });
  }
  renderRows();
  ['pm-search', 'pm-status', 'pm-from', 'pm-to'].forEach((id) => { const el = document.getElementById(id); el.oninput = renderRows; el.onchange = renderRows; });
  document.getElementById('pm-reset').onclick = () => { ['pm-search', 'pm-status', 'pm-from', 'pm-to'].forEach((id) => { document.getElementById(id).value = ''; }); renderRows(); };
}

async function renderApiKeysTab(content) {
  const { canCreateApi, applications } = await api('/api/portal/api-keys');
  content.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">API Keys & Applications (${applications.length})</h1>
        <div class="muted">${canCreateApi ? 'Your company is enabled to create API keys for itself and sub-customers.' : 'API keys are managed by Platform Admin (read-only).'}</div>
      </div>
      ${canCreateApi ? `<button class="btn btn-primary" id="p-new-api">+ Create API Key</button>` : ''}
    </div>
    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Application</th><th>API Key</th><th>Mode</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>
            ${
              applications.length === 0
                ? `<tr><td colspan="5" class="empty-state">No API applications issued yet.</td></tr>`
                : applications.map((a) => `<tr><td><strong>${escapeHtml(a.name)}</strong></td><td class="mono">${escapeHtml(a.active_api_key || '—')}</td><td>${a.test_flag ? 'Sandbox' : 'Live'}</td><td>${statusPill(a.status)}</td><td class="muted">${fmtDate(a.created_at)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
  const btn = document.getElementById('p-new-api');
  if (btn) {
    btn.onclick = () => {
      openModal({
        title: 'Create Portal API Key',
        bodyHtml: `
          <div class="form-grid">
            <div class="form-field full"><label class="form-label">Application Name *</label><input class="form-input" id="pa-name" placeholder="e.g. CRM Alerts API" required /></div>
            <div class="form-field"><label class="form-label">Default Category</label><select class="form-select" id="pa-cat"><option>Transactional</option><option>OTP</option><option>Alert</option></select></div>
            <div class="form-field"><label class="form-label">Mode</label><select class="form-select" id="pa-test"><option value="1">Sandbox</option><option value="0">Live</option></select></div>
          </div>
        `,
        footerHtml: `<button class="btn btn-secondary" id="pa-cancel">Cancel</button><button class="btn btn-primary" id="pa-save">Generate API Key</button>`,
        onMount(close) {
          document.getElementById('pa-cancel').onclick = close;
          document.getElementById('pa-save').onclick = async () => {
            try {
              const res = await api('/api/portal/api-keys', {
                method: 'POST',
                body: {
                  name: document.getElementById('pa-name').value,
                  defaultCategory: document.getElementById('pa-cat').value,
                  testFlag: document.getElementById('pa-test').value === '1'
                }
              });
              close();
              openModal({
                title: 'API Key Created (Save Secret Now)',
                bodyHtml: `<div class="code-box">Key: ${escapeHtml(res.credentials.apiKey)}<br/>Secret: ${escapeHtml(res.credentials.apiSecret)}</div>`,
                footerHtml: `<button class="btn btn-primary" id="pa-ok">Done</button>`,
                onMount(c2) { document.getElementById('pa-ok').onclick = () => { c2(); renderPortal(); }; }
              });
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
        }
      });
    };
  }
}

async function renderBillingTab(content) {
  const { account, invoices } = await api('/api/portal/billing');
  content.innerHTML = `
    <div class="page-header"><h1 class="page-title">Billing & Invoices</h1></div>
    <div class="metrics-grid">
      <div class="metric-card"><div class="metric-label">Billing Type</div><div class="metric-value" style="font-size:18px;text-transform:capitalize;">${escapeHtml(account?.type || 'prepaid')}</div></div>
      <div class="metric-card"><div class="metric-label">Balance</div><div class="metric-value">${Number(account?.balance || 0).toFixed(2)}</div></div>
      <div class="metric-card"><div class="metric-label">Unbilled</div><div class="metric-value">${Number(account?.unbilled_amount || 0).toFixed(2)}</div></div>
      <div class="metric-card"><div class="metric-label">Credit Limit</div><div class="metric-value">${Number(account?.credit_limit || 0).toFixed(2)}</div></div>
    </div>
    <div class="card">
      <h3 class="section-header">Invoices (${invoices.length})</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Invoice No</th><th>Period</th><th>Total</th><th>Paid</th><th>Due Date</th><th>Status</th></tr></thead>
          <tbody>
            ${
              invoices.length === 0
                ? `<tr><td colspan="6" class="empty-state">No invoices issued yet.</td></tr>`
                : invoices.map((i) => `<tr><td class="mono">${escapeHtml(i.invoice_no)}</td><td class="mono">${escapeHtml(i.period_start)} → ${escapeHtml(i.period_end)}</td><td class="mono">${i.total.toFixed(2)}</td><td class="mono">${i.paid_amount.toFixed(2)}</td><td class="mono">${escapeHtml(i.due_date)}</td><td>${statusPill(i.status)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

async function renderReportsTab(content) {
  const { rows } = await api('/api/portal/reports');
  content.innerHTML = `
    <div class="page-header"><h1 class="page-title">Daily SMS Consumption Report</h1></div>
    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Day</th><th>Submitted</th><th>Delivered</th><th>Failed</th><th>Billable Segments</th></tr></thead>
          <tbody>
            ${
              rows.length === 0
                ? `<tr><td colspan="5" class="empty-state">No SMS traffic yet.</td></tr>`
                : rows.map((r) => `<tr><td class="mono">${escapeHtml(r.day)}</td><td class="mono">${r.submitted}</td><td class="mono">${r.delivered}</td><td class="mono">${r.failed}</td><td class="mono">${r.billable_segments}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
}

renderPortal();
