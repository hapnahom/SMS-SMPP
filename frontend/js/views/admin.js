import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from '../api.js';

export async function renderReports(container, { can }) {
  const today = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

  const [custRes, sidRes, appRes] = await Promise.all([
    api('/api/customers'),
    api('/api/sender-ids'),
    api('/api/applications')
  ]);
  const customers = custRes.customers || [];
  const senderIds = sidRes.senderIds || [];
  const apps = appRes.applications || [];

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Reports & Analytics</h1>
      <div class="actions-row">
        <a class="btn btn-secondary" id="rep-csv" href="#">Export CSV</a>
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <select class="form-select" id="rep-type" style="width:190px;">
            <option value="sms">SMS Consumption</option>
            <option value="delivery">Delivery Performance</option>
            <option value="applications">Application Usage</option>
            <option value="sender-ids">Sender ID Usage</option>
            ${can('report:financial') ? `<option value="finance">Financial Revenue</option><option value="balances">Customer Balances</option>` : ''}
          </select>
          <select class="form-select" id="rep-customer" style="width:170px;">
            <option value="">All Companies</option>
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="rep-sender" style="width:140px;">
            <option value="">All Senders</option>
            ${senderIds.map((s) => `<option value="${s.id}">${escapeHtml(s.value)}</option>`).join('')}
          </select>
          <select class="form-select" id="rep-app" style="width:155px;">
            <option value="">All Applications</option>
            ${apps.map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="rep-cat" style="width:135px;">
            <option value="">All Categories</option>
            <option>Transactional</option><option>OTP</option><option>Alert</option><option>Marketing</option>
          </select>
          <select class="form-select" id="rep-status" style="width:130px;">
            <option value="">All Statuses</option>
            <option value="delivered">Delivered</option>
            <option value="submitted">Submitted</option>
            <option value="failed">Failed</option>
            <option value="rejected">Rejected</option>
            <option value="unknown">Unknown</option>
          </select>
          <input class="form-input mono" type="date" id="rep-from" value="${start}" style="width:138px;" />
          <input class="form-input mono" type="date" id="rep-to" value="${today}" style="width:138px;" />
          <button class="btn btn-primary btn-sm" id="rep-run">Apply</button>
          <button class="btn btn-secondary btn-sm" id="rep-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap table-wrap-tall" id="rep-table-wrap"></div>
    </div>
  `;

  async function loadReport() {
    const type = document.getElementById('rep-type').value;
    const params = new URLSearchParams({
      from: document.getElementById('rep-from').value || '2000-01-01',
      to: document.getElementById('rep-to').value || today
    });
    const cid = document.getElementById('rep-customer').value;
    const sid = document.getElementById('rep-sender').value;
    const aid = document.getElementById('rep-app').value;
    const cat = document.getElementById('rep-cat').value;
    const st = document.getElementById('rep-status').value;
    if (cid) params.set('customerId', cid);
    if (sid) params.set('senderId', sid);
    if (aid) params.set('applicationId', aid);
    if (cat) params.set('category', cat);
    if (st) params.set('status', st);

    document.getElementById('rep-csv').href = `/api/reports/${type}?${params.toString()}&format=csv`;
    const data = await api(`/api/reports/${type}?${params.toString()}`);
    const wrap = document.getElementById('rep-table-wrap');
    if (!data.rows || data.rows.length === 0) {
      wrap.innerHTML = `<div class="empty-state">No data for selected filters.</div>`;
      return;
    }
    wrap.innerHTML = `
      <table class="data-table">
        <thead><tr>${data.headers.map((h) => `<th>${escapeHtml(h.label)}</th>`).join('')}</tr></thead>
        <tbody>
          ${data.rows.map((r) => `<tr>${data.headers.map((h) => `<td class="mono">${escapeHtml(r[h.key] ?? '—')}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table>
    `;
  }

  document.getElementById('rep-run').onclick = loadReport;
  ['rep-type', 'rep-customer', 'rep-sender', 'rep-app', 'rep-cat', 'rep-status'].forEach((id) => {
    document.getElementById(id).onchange = loadReport;
  });
  document.getElementById('rep-reset').onclick = () => {
    ['rep-customer', 'rep-sender', 'rep-app', 'rep-cat', 'rep-status'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    document.getElementById('rep-from').value = start;
    document.getElementById('rep-to').value = today;
    loadReport();
  };
  await loadReport();
}

export async function renderUsersAndRoles(container, { can }) {
  const [usersRes, rolesRes] = await Promise.all([api('/api/users'), api('/api/roles')]);
  const users = usersRes.users || [];
  const roles = rolesRes.roles || [];

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Users & Roles</h1>
      <div class="actions-row">
        ${can('user:write') ? `<button class="btn btn-primary" id="btn-add-user">+ Add User</button>` : ''}
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <h3 class="section-header" style="margin:0;">Internal Platform Users (${users.length})</h3>
        <div class="toolbar-left">
          <input class="form-input" id="usr-search" placeholder="Search username, name, email..." style="width:220px;" />
          <select class="form-select" id="usr-role" style="width:170px;">
            <option value="">All Roles</option>
            ${roles.map((r) => `<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="usr-status" style="width:130px;">
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="disabled">Disabled</option>
          </select>
          <button class="btn btn-secondary btn-sm" id="usr-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Username</th><th>Full Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last Login</th><th>Actions</th></tr></thead>
          <tbody id="users-tbody"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h3 class="section-header">Roles</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Role</th><th>Slug</th><th>Description</th></tr></thead>
          <tbody>
            ${roles.map((r) => `<tr><td><strong>${escapeHtml(r.name)}</strong></td><td class="mono">${escapeHtml(r.slug)}</td><td class="muted">${escapeHtml(r.description)}</td></tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  function renderUserRows() {
    const q = document.getElementById('usr-search').value.trim().toLowerCase();
    const rId = document.getElementById('usr-role').value;
    const st = document.getElementById('usr-status').value;
    const filtered = users.filter((u) => {
      if (rId && String(u.role_id) !== rId) return false;
      if (st && u.status !== st) return false;
      if (q && !u.username.toLowerCase().includes(q) && !u.full_name.toLowerCase().includes(q) && !u.email.toLowerCase().includes(q)) return false;
      return true;
    });
    const tbody = document.getElementById('users-tbody');
    tbody.innerHTML =
      filtered.length === 0
        ? `<tr><td colspan="7" class="empty-state">No users match your filters.</td></tr>`
        : filtered
            .map(
              (u) => `
          <tr>
            <td class="mono"><strong>${escapeHtml(u.username)}</strong></td>
            <td>${escapeHtml(u.full_name)}</td>
            <td>${escapeHtml(u.email)}</td>
            <td>${escapeHtml(u.role_name)}</td>
            <td>${statusPill(u.status)}</td>
            <td class="muted">${fmtDate(u.last_login_at)}</td>
            <td>
              ${can('user:write') && u.username !== 'admin' ? `<button class="btn btn-secondary btn-sm" data-toggle-user="${u.id}" data-status="${u.status}">${u.status === 'active' ? 'Deactivate' : 'Activate'}</button>` : ''}
            </td>
          </tr>
        `
            )
            .join('');

    tbody.querySelectorAll('button[data-toggle-user]').forEach((btn) => {
      btn.onclick = async () => {
        const next = btn.dataset.status === 'active' ? 'disabled' : 'active';
        await api(`/api/users/${btn.dataset.toggleUser}/deactivate`, { method: 'POST', body: { status: next } });
        showToast(`User ${next}`);
        renderUsersAndRoles(container, { can });
      };
    });
  }

  renderUserRows();
  ['usr-search', 'usr-role', 'usr-status'].forEach((id) => {
    const el = document.getElementById(id);
    el.oninput = renderUserRows;
    el.onchange = renderUserRows;
  });
  document.getElementById('usr-reset').onclick = () => {
    ['usr-search', 'usr-role', 'usr-status'].forEach((id) => { document.getElementById(id).value = ''; });
    renderUserRows();
  };

  const addBtn = document.getElementById('btn-add-user');
  if (addBtn) {
    addBtn.onclick = () => {
      openModal({
        title: 'Create Internal User',
        bodyHtml: `
          <form id="new-user-form" class="form-grid">
            <div class="form-field"><label class="form-label">Username *</label><input class="form-input mono" name="username" required /></div>
            <div class="form-field"><label class="form-label">Full Name *</label><input class="form-input" name="fullName" required /></div>
            <div class="form-field"><label class="form-label">Email *</label><input class="form-input" name="email" type="email" required /></div>
            <div class="form-field">
              <label class="form-label">Role *</label>
              <select class="form-select" name="roleId">${roles.map((r) => `<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('')}</select>
            </div>
            <div class="form-field full"><label class="form-label">Initial Password *</label><input class="form-input" name="password" type="password" value="Welcome123!" required /></div>
          </form>
        `,
        footerHtml: `<button class="btn btn-secondary" id="nu-cancel">Cancel</button><button class="btn btn-primary" id="nu-save">Create User</button>`,
        onMount(close) {
          document.getElementById('nu-cancel').onclick = close;
          document.getElementById('nu-save').onclick = async () => {
            const fd = new FormData(document.getElementById('new-user-form'));
            try {
              await api('/api/users', {
                method: 'POST',
                body: {
                  username: fd.get('username'),
                  fullName: fd.get('fullName'),
                  email: fd.get('email'),
                  roleId: Number(fd.get('roleId')),
                  password: fd.get('password')
                }
              });
              showToast('User created');
              close();
              renderUsersAndRoles(container, { can });
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
        }
      });
    };
  }
}

export async function renderAuditAndJobs(container, { can }) {
  const [auditRes, jobsRes] = await Promise.all([
    can('audit:read') ? api('/api/audit-log?limit=200') : Promise.resolve({ rows: [] }),
    can('dashboard:system_status') ? api('/api/jobs') : Promise.resolve({ jobs: [] })
  ]);
  const logs = auditRes.rows || [];
  const entities = [...new Set(logs.map((l) => l.entity_type).filter(Boolean))];

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Audit Log & Background Jobs</h1>
      <div class="actions-row">
        ${can('dashboard:system_status') ? `<button class="btn btn-secondary" id="btn-run-auto-resend">Run Auto-Resend Sweep</button><button class="btn btn-primary" id="btn-run-all-jobs">Run Maintenance Jobs Now</button>` : ''}
      </div>
    </div>

    ${
      can('dashboard:system_status')
        ? `<div class="card">
            <h3 class="section-header">Background Jobs</h3>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Job</th><th>Last Run</th><th>Status</th><th>Summary</th></tr></thead>
                <tbody>
                  ${
                    jobsRes.jobs.length === 0
                      ? `<tr><td colspan="4" class="empty-state">No jobs executed yet. Click "Run Maintenance Jobs Now".</td></tr>`
                      : jobsRes.jobs.map((j) => `<tr><td class="mono">${escapeHtml(j.job_name)}</td><td class="muted">${fmtDate(j.last_run_at)}</td><td>${statusPill(j.status)}</td><td class="mono">${escapeHtml(j.summary_json)}</td></tr>`).join('')
                  }
                </tbody>
              </table>
            </div>
          </div>`
        : ''
    }

    <div class="card">
      <div class="toolbar">
        <h3 class="section-header" style="margin:0;">Audit Trail (<span id="aud-count">${logs.length}</span>)</h3>
        <div class="toolbar-left">
          <input class="form-input" id="aud-search" placeholder="Search actor, action, reason..." style="width:210px;" />
          <select class="form-select" id="aud-entity" style="width:155px;">
            <option value="">All Entities</option>
            ${entities.map((e) => `<option value="${escapeHtml(e)}">${escapeHtml(e)}</option>`).join('')}
          </select>
          <input class="form-input mono" type="date" id="aud-from" style="width:138px;" />
          <input class="form-input mono" type="date" id="aud-to" style="width:138px;" />
          <button class="btn btn-secondary btn-sm" id="aud-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>When</th><th>Actor</th><th>Entity</th><th>Action</th><th>Reason</th></tr></thead>
          <tbody id="aud-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  function renderAuditRows() {
    const q = document.getElementById('aud-search').value.trim().toLowerCase();
    const ent = document.getElementById('aud-entity').value;
    const from = document.getElementById('aud-from').value;
    const to = document.getElementById('aud-to').value;
    const filtered = logs.filter((a) => {
      if (ent && a.entity_type !== ent) return false;
      if (from && a.created_at < from) return false;
      if (to && a.created_at > to + 'T23:59:59.999Z') return false;
      if (q && !`${a.actor_username} ${a.action} ${a.entity_type} ${a.reason || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
    document.getElementById('aud-count').textContent = filtered.length;
    const tbody = document.getElementById('aud-tbody');
    tbody.innerHTML =
      filtered.length === 0
        ? `<tr><td colspan="5" class="empty-state">No audit records match your filters.</td></tr>`
        : filtered
            .map(
              (a) => `
          <tr>
            <td class="muted">${fmtDate(a.created_at)}</td>
            <td class="mono">${escapeHtml(a.actor_username)}</td>
            <td class="mono">${escapeHtml(a.entity_type)}#${escapeHtml(a.entity_id)}</td>
            <td><strong>${escapeHtml(a.action)}</strong></td>
            <td>${escapeHtml(a.reason || '—')}</td>
          </tr>
        `
            )
            .join('');
  }

  renderAuditRows();
  ['aud-search', 'aud-entity', 'aud-from', 'aud-to'].forEach((id) => {
    const el = document.getElementById(id);
    el.oninput = renderAuditRows;
    el.onchange = renderAuditRows;
  });
  document.getElementById('aud-reset').onclick = () => {
    ['aud-search', 'aud-entity', 'aud-from', 'aud-to'].forEach((id) => { document.getElementById(id).value = ''; });
    renderAuditRows();
  };

  const runAutoResendBtn = document.getElementById('btn-run-auto-resend');
  if (runAutoResendBtn) {
    runAutoResendBtn.onclick = async () => {
      try {
        const res = await api('/api/jobs/run', { method: 'POST', body: { job: 'auto_resend_sweep' } });
        const s = res.result || {};
        showToast(`Auto-resend complete: ${s.resentCount || 0} resent (${s.resentPending || 0} pending, ${s.resentFailed || 0} failed)`);
        renderAuditAndJobs(container, { can });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  const runBtn = document.getElementById('btn-run-all-jobs');
  if (runBtn) {
    runBtn.onclick = async () => {
      await api('/api/jobs/run', { method: 'POST', body: { job: 'all' } });
      showToast('All background jobs executed');
      renderAuditAndJobs(container, { can });
    };
  }
}
