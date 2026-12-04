import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from '../api.js';

export async function renderSenderIdsList(container, { navigate, can }) {
  const [res, custRes] = await Promise.all([api('/api/sender-ids'), api('/api/customers')]);
  const senderIds = res.senderIds || [];
  const customers = custRes.customers || [];

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Sender IDs (Number & Company Name) <span class="pill pill-neutral" id="sid-count-pill">${senderIds.length}</span></h1>
      <div class="actions-row">
        ${can('sender_id:request') ? `<button class="btn btn-primary" id="btn-add-sender">+ Configure Sender ID</button>` : ''}
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="sid-search" placeholder="Search sender ID, company..." style="width: 210px;" />
          <select class="form-select" id="sid-customer" style="width: 190px;">
            <option value="">All Companies / Customers</option>
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="sid-type" style="width: 160px;">
            <option value="">All Formats</option>
            <option value="numeric">Number (Numeric)</option>
            <option value="alphanumeric">Company Name (Alpha)</option>
          </select>
          <select class="form-select" id="sid-status" style="width: 145px;">
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="submitted">Submitted</option>
            <option value="under_review">Under Review</option>
            <option value="draft">Draft</option>
            <option value="suspended">Suspended</option>
            <option value="rejected">Rejected</option>
            <option value="expired">Expired</option>
          </select>
          <input class="form-input" id="sid-operator" placeholder="Operator (e.g. Ethio)" style="width: 150px;" />
          <input class="form-input mono" type="date" id="sid-from" style="width: 140px;" title="Created from" />
          <input class="form-input mono" type="date" id="sid-to" style="width: 140px;" title="Created to" />
          <button class="btn btn-secondary btn-sm" id="sid-reset">Reset</button>
        </div>
      </div>

      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead>
            <tr>
              <th>Sender ID Value</th>
              <th>Format</th>
              <th>Owner / Sub-Company</th>
              <th>Parent Company</th>
              <th>Status</th>
              <th>Apps</th>
              <th>SMS Sent</th>
              <th>Activated</th>
            </tr>
          </thead>
          <tbody id="sid-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  function renderRows() {
    const q = document.getElementById('sid-search').value.trim().toLowerCase();
    const cid = document.getElementById('sid-customer').value;
    const tp = document.getElementById('sid-type').value;
    const st = document.getElementById('sid-status').value;
    const op = document.getElementById('sid-operator').value.trim().toLowerCase();
    const from = document.getElementById('sid-from').value;
    const to = document.getElementById('sid-to').value;

    const filtered = senderIds.filter((s) => {
      if (cid && String(s.customer_id) !== cid) return false;
      if (tp && s.type !== tp) return false;
      if (st && s.status !== st) return false;
      if (op && !String(s.operators_json || '').toLowerCase().includes(op)) return false;
      if (from && s.created_at < from) return false;
      if (to && s.created_at > to + 'T23:59:59.999Z') return false;
      if (q && !s.value.toLowerCase().includes(q) && !s.company_name.toLowerCase().includes(q) && !(s.parent_company_name || '').toLowerCase().includes(q)) return false;
      return true;
    });

    document.getElementById('sid-count-pill').textContent = filtered.length;
    const tbody = document.getElementById('sid-tbody');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No Sender IDs found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (s) => `
      <tr class="clickable" data-id="${s.id}">
        <td class="mono"><strong>${escapeHtml(s.value)}</strong></td>
        <td>${s.type === 'numeric' ? 'Number (Numeric)' : 'Company Name'}</td>
        <td>${escapeHtml(s.company_name)}</td>
        <td>${escapeHtml(s.parent_company_name || s.customer_name)}</td>
        <td>${statusPill(s.status)}</td>
        <td class="mono">${s.apps_count}</td>
        <td class="mono">${s.sms_count}</td>
        <td class="muted">${fmtDate(s.activated_at)}</td>
      </tr>
    `
      )
      .join('');

    tbody.querySelectorAll('tr[data-id]').forEach((r) => {
      r.onclick = () => navigate(`/sender-ids/${r.dataset.id}`);
    });
  }

  renderRows();
  ['sid-search', 'sid-customer', 'sid-type', 'sid-status', 'sid-operator', 'sid-from', 'sid-to'].forEach((id) => {
    const el = document.getElementById(id);
    el.oninput = renderRows;
    el.onchange = renderRows;
  });
  document.getElementById('sid-reset').onclick = () => {
    ['sid-search', 'sid-customer', 'sid-type', 'sid-status', 'sid-operator', 'sid-from', 'sid-to'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    renderRows();
  };

  const addBtn = document.getElementById('btn-add-sender');
  if (addBtn) {
    addBtn.onclick = () => openAddSenderIdModal({ onSaved: () => renderSenderIdsList(container, { navigate, can }) });
  }
}

export async function openAddSenderIdModal({ presetCustomerId = null, presetCompanyId = null, onSaved } = {}) {
  const custRes = await api('/api/customers');
  const customers = custRes.customers || [];

  openModal({
    title: 'Configure Sender ID (Number or Company Name)',
    bodyHtml: `
      <form id="add-sid-form" class="form-grid">
        <div class="form-field full">
          <label class="form-label">Company / Customer *</label>
          <select class="form-select" id="sid-cust-select" ${presetCustomerId ? 'disabled' : ''}>
            ${customers
              .map(
                (c) => `<option value="${c.id}" ${Number(presetCustomerId) === c.id ? 'selected' : ''}>${escapeHtml(c.name)}${c.parent_customer_name ? ` (Sub of ${escapeHtml(c.parent_customer_name)})` : ''}</option>`
              )
              .join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Sender ID Format *</label>
          <select class="form-select" id="sid-type-select" name="type">
            <option value="numeric">Number (4–15 digits, e.g. 6301)</option>
            <option value="alphanumeric">Company Name (1–11 chars, e.g. HORIZON)</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Sender ID Value *</label>
          <input class="form-input mono" id="sid-value-input" name="value" required placeholder="e.g. 6301 or HORIZON" />
          <div class="form-help" id="sid-format-hint">Digits only (4–15 digits)</div>
        </div>
        <div class="form-field full">
          <label class="form-label">Notes / Purpose</label>
          <input class="form-input" name="notes" placeholder="e.g. OTP & Transactional alerts" />
        </div>
        <div class="form-field full">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input type="checkbox" name="activateNow" checked />
            <span>Activate immediately (if permitted, otherwise submits for review)</span>
          </label>
        </div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="sid-cancel">Cancel</button><button class="btn btn-primary" id="sid-save">Save Sender ID</button>`,
    onMount(close) {
      const custSel = document.getElementById('sid-cust-select');
      const typeSel = document.getElementById('sid-type-select');
      const valInput = document.getElementById('sid-value-input');
      const hint = document.getElementById('sid-format-hint');

      valInput.oninput = () => {
        const v = valInput.value.trim();
        if (v && /^\d+$/.test(v)) typeSel.value = 'numeric';
        else if (v) typeSel.value = 'alphanumeric';
        updateHint();
      };
      function updateHint() {
        hint.textContent =
          typeSel.value === 'numeric'
            ? 'Numeric shortcode/number: 4 to 15 digits (e.g. 6301 or 251911000001)'
            : 'Company name / brand: 1 to 11 letters, digits, or spaces (e.g. ACMEBANK)';
      }
      typeSel.onchange = updateHint;

      document.getElementById('sid-cancel').onclick = close;
      document.getElementById('sid-save').onclick = async () => {
        const fd = new FormData(document.getElementById('add-sid-form'));
        const customerId = presetCustomerId || Number(custSel.value);
        try {
          await api('/api/sender-ids', {
            method: 'POST',
            body: {
              customerId,
              companyId: presetCompanyId || null,
              value: fd.get('value'),
              type: typeSel.value,
              notes: fd.get('notes'),
              activateNow: Boolean(fd.get('activateNow')),
              submitNow: true
            }
          });
          showToast('Sender ID configured');
          close();
          if (onSaved) onSaved();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  });
}

export async function renderSenderIdDetail(container, senderId, { navigate, can }) {
  const data = await api(`/api/sender-ids/${senderId}`);
  const { senderId: s, history, applications } = data;

  container.innerHTML = `
    <div class="page-header">
      <div>
        <div class="muted">${escapeHtml(s.customer_name)} → <a href="#" id="link-co">${escapeHtml(s.company_name)}</a></div>
        <h1 class="page-title"><span class="mono">${escapeHtml(s.value)}</span> ${statusPill(s.status)}</h1>
      </div>
      <div class="actions-row">
        <button class="btn btn-secondary" id="btn-back-sids">← Sender IDs</button>
        ${s.status === 'draft' && can('sender_id:request') ? `<button class="btn btn-primary" data-act="submit">Submit for Review</button>` : ''}
        ${s.status === 'submitted' && can('sender_id:review') ? `<button class="btn btn-secondary" data-act="review">Take Under Review</button>` : ''}
        ${['submitted', 'under_review', 'draft'].includes(s.status) && can('sender_id:approve') ? `<button class="btn btn-primary" data-act="approve">Approve & Activate</button>` : ''}
        ${s.status === 'active' && can('sender_id:suspend') ? `<button class="btn btn-danger" data-act="suspend">Suspend</button>` : ''}
        ${s.status === 'suspended' && can('sender_id:suspend') ? `<button class="btn btn-primary" data-act="reactivate">Reactivate</button>` : ''}
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3 class="section-header">Sender ID Details</h3>
        <table class="data-table">
          <tbody>
            <tr><td class="muted">Kind</td><td>${s.type === 'numeric' ? 'Number (Numeric)' : 'Company Name (Alphanumeric)'}</td></tr>
            <tr><td class="muted">Company</td><td>${escapeHtml(s.company_name)}</td></tr>
            <tr><td class="muted">Customer</td><td>${escapeHtml(s.customer_name)}</td></tr>
            <tr><td class="muted">Activated At</td><td class="muted">${fmtDate(s.activated_at)}</td></tr>
            <tr><td class="muted">Notes</td><td>${escapeHtml(s.notes || '—')}</td></tr>
          </tbody>
        </table>
      </div>

      <div class="card">
        <h3 class="section-header">Applications Allowed to Send (${applications.length})</h3>
        ${
          applications.length === 0
            ? `<div class="empty-state">Not yet assigned to any application.</div>`
            : `<ul style="margin:0;padding-left:18px;">${applications
                .map((a) => `<li><strong>${escapeHtml(a.name)}</strong> ${statusPill(a.status)}</li>`)
                .join('')}</ul>`
        }
      </div>
    </div>

    <div class="card">
      <h3 class="section-header">Lifecycle History</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>When</th><th>From</th><th>To</th><th>Actor</th><th>Reason</th></tr></thead>
          <tbody>
            ${history
              .map(
                (h) => `
              <tr>
                <td class="muted">${fmtDate(h.created_at)}</td>
                <td>${h.from_status ? statusPill(h.from_status) : '—'}</td>
                <td>${statusPill(h.to_status)}</td>
                <td>${escapeHtml(h.actor_name || h.actor_username || 'system')}</td>
                <td>${escapeHtml(h.reason || '—')}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById('btn-back-sids').onclick = () => navigate('/sender-ids');
  document.getElementById('link-co').onclick = (e) => {
    e.preventDefault();
    navigate(`/companies/${s.company_id}`);
  };

  container.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.onclick = async () => {
      const action = btn.dataset.act;
      let reason = '';
      if (action === 'suspend' || action === 'reject') {
        reason = window.prompt(`Reason for ${action}:`) || '';
        if (!reason.trim()) return;
      }
      try {
        await api(`/api/sender-ids/${senderId}/transition`, {
          method: 'POST',
          body: { action, reason }
        });
        showToast(`Sender ID updated (${action})`);
        renderSenderIdDetail(container, senderId, { navigate, can });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
}
