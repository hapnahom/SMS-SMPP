import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from '../api.js';

export async function renderCompaniesList(container, { navigate, can }) {
  const [compRes, custRes] = await Promise.all([api('/api/companies'), api('/api/customers')]);
  const companies = compRes.companies || [];
  const customers = custRes.customers || [];

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Companies <span class="pill pill-neutral">${companies.length}</span></h1>
      <div class="actions-row">
        ${can('company:write') ? `<button class="btn btn-primary" id="btn-add-company">+ Add Company</button>` : ''}
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="comp-search" placeholder="Search company name or TIN..." style="width: 240px;" />
          <select class="form-select" id="comp-customer" style="width: 210px;">
            <option value="">All customers</option>
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="comp-status" style="width: 140px;">
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </select>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Company Name</th><th>TIN</th><th>Parent Customer</th><th>Sender IDs</th><th>Apps</th><th>SMS Sent</th><th>Status</th></tr>
          </thead>
          <tbody id="companies-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  function renderRows() {
    const q = document.getElementById('comp-search').value.trim().toLowerCase();
    const cid = document.getElementById('comp-customer').value;
    const st = document.getElementById('comp-status').value;

    const filtered = companies.filter((co) => {
      if (cid && String(co.customer_id) !== cid) return false;
      if (st && co.status !== st) return false;
      if (q && !co.name.toLowerCase().includes(q) && !co.tin.toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = document.getElementById('companies-tbody');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No companies found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (co) => `
      <tr class="clickable" data-id="${co.id}">
        <td><strong>${escapeHtml(co.name)}</strong><div class="muted">${escapeHtml([co.city, co.country].filter(Boolean).join(', '))}</div></td>
        <td class="mono">${escapeHtml(co.tin)}</td>
        <td>${escapeHtml(co.customer_name)}</td>
        <td class="mono">${co.sender_ids_count}</td>
        <td class="mono">${co.applications_count}</td>
        <td class="mono">${co.sms_count}</td>
        <td>${statusPill(co.status)}</td>
      </tr>
    `
      )
      .join('');

    tbody.querySelectorAll('tr[data-id]').forEach((r) => {
      r.onclick = () => navigate(`/companies/${r.dataset.id}`);
    });
  }

  renderRows();
  document.getElementById('comp-search').oninput = renderRows;
  document.getElementById('comp-customer').onchange = renderRows;
  document.getElementById('comp-status').onchange = renderRows;

  const btn = document.getElementById('btn-add-company');
  if (btn) {
    btn.onclick = () => openAddCompanyModal({ onSaved: () => renderCompaniesList(container, { navigate, can }) });
  }
}

export async function openAddCompanyModal({ presetCustomerId = null, onSaved } = {}) {
  const { customers } = await api('/api/customers');
  openModal({
    title: 'Add Company / Subsidiary',
    bodyHtml: `
      <form id="add-comp-form" class="form-grid">
        <div class="form-field full">
          <label class="form-label">Parent Customer *</label>
          <select class="form-select" name="customerId" required ${presetCustomerId ? 'disabled' : ''}>
            ${customers
              .map(
                (c) => `<option value="${c.id}" ${Number(presetCustomerId) === c.id ? 'selected' : ''}>${escapeHtml(c.name)} (${escapeHtml(c.reference)})</option>`
              )
              .join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Company Name *</label>
          <input class="form-input" name="name" required placeholder="e.g. Horizon Logistics Ltd." />
        </div>
        <div class="form-field">
          <label class="form-label">TIN (Unique) *</label>
          <input class="form-input mono" name="tin" required placeholder="e.g. TIN-0011223344" />
        </div>
        <div class="form-field">
          <label class="form-label">City</label>
          <input class="form-input" name="city" placeholder="Addis Ababa" />
        </div>
        <div class="form-field">
          <label class="form-label">Country *</label>
          <input class="form-input" name="country" value="Ethiopia" required />
        </div>
        <div class="form-field">
          <label class="form-label">Contact Person</label>
          <input class="form-input" name="contactName" placeholder="Full name" />
        </div>
        <div class="form-field">
          <label class="form-label">Contact Phone</label>
          <input class="form-input mono" name="contactPhone" placeholder="+2519..." />
        </div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="co-cancel">Cancel</button><button class="btn btn-primary" id="co-save">Save Company</button>`,
    onMount(close) {
      document.getElementById('co-cancel').onclick = close;
      document.getElementById('co-save').onclick = async () => {
        const fd = new FormData(document.getElementById('add-comp-form'));
        try {
          await api('/api/companies', {
            method: 'POST',
            body: {
              customerId: presetCustomerId || Number(fd.get('customerId')),
              name: fd.get('name'),
              tin: fd.get('tin'),
              city: fd.get('city'),
              country: fd.get('country'),
              contact: fd.get('contactName')
                ? { name: fd.get('contactName'), phone: fd.get('contactPhone') }
                : null
            }
          });
          showToast('Company added');
          close();
          if (onSaved) onSaved();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  });
}

export async function renderCompanyDetail(container, companyId, { navigate, can }) {
  const data = await api(`/api/companies/${companyId}`);
  const { company, contacts, senderIds, applications, siblingCompanies } = data;

  container.innerHTML = `
    <div class="page-header">
      <div>
        <div class="muted">Customer: <a href="#" id="link-parent-cust">${escapeHtml(company.customer_name)}</a> · TIN <span class="mono">${escapeHtml(company.tin)}</span></div>
        <h1 class="page-title">${escapeHtml(company.name)} ${statusPill(company.status)}</h1>
      </div>
      <div class="actions-row">
        <button class="btn btn-secondary" id="btn-back-companies">← Companies</button>
        ${
          can('company:status')
            ? `<button class="btn ${company.status === 'active' ? 'btn-danger' : 'btn-primary'}" id="btn-toggle-comp-status">
                ${company.status === 'active' ? 'Suspend Company' : 'Reactivate Company'}
               </button>`
            : ''
        }
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="toolbar">
          <h3 class="section-header" style="margin:0;">Sender IDs (Number or Company Name)</h3>
          ${can('sender_id:request') ? `<button class="btn btn-primary btn-sm" id="btn-co-add-sender">+ Add Sender ID</button>` : ''}
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Sender ID</th><th>Type</th><th>Status</th><th>Activated</th></tr></thead>
            <tbody>
              ${
                senderIds.length === 0
                  ? `<tr><td colspan="4" class="empty-state">No sender IDs for this company yet.</td></tr>`
                  : senderIds
                      .map(
                        (s) => `
                  <tr class="clickable" data-sid="${s.id}">
                    <td class="mono"><strong>${escapeHtml(s.value)}</strong></td>
                    <td>${escapeHtml(s.type === 'numeric' ? 'Number' : 'Company Name')}</td>
                    <td>${statusPill(s.status)}</td>
                    <td class="muted">${fmtDate(s.activated_at)}</td>
                  </tr>
                `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <h3 class="section-header" style="margin:0;">Other Companies Under ${escapeHtml(company.customer_name)}</h3>
          ${can('company:write') ? `<button class="btn btn-secondary btn-sm" id="btn-add-sibling">+ Add Sibling Company</button>` : ''}
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Company</th><th>TIN</th><th>Status</th></tr></thead>
            <tbody>
              ${
                siblingCompanies.length === 0
                  ? `<tr><td colspan="3" class="empty-state">No other companies under this customer.</td></tr>`
                  : siblingCompanies
                      .map(
                        (sib) => `
                  <tr class="clickable" data-sib="${sib.id}">
                    <td><strong>${escapeHtml(sib.name)}</strong></td>
                    <td class="mono">${escapeHtml(sib.tin)}</td>
                    <td>${statusPill(sib.status)}</td>
                  </tr>
                `
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="toolbar">
          <h3 class="section-header" style="margin:0;">Contacts (${contacts.length})</h3>
          ${can('company:write') ? `<button class="btn btn-secondary btn-sm" id="btn-add-co-contact">+ Add Contact</button>` : ''}
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Role</th><th>Phone</th><th>Email</th></tr></thead>
            <tbody>
              ${
                contacts.length === 0
                  ? `<tr><td colspan="4" class="empty-state">No contacts yet.</td></tr>`
                  : contacts
                      .map(
                        (ct) => `<tr><td><strong>${escapeHtml(ct.name)}</strong></td><td>${escapeHtml(ct.role || '—')}</td><td class="mono">${escapeHtml(ct.phone || '—')}</td><td>${escapeHtml(ct.email || '—')}</td></tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3 class="section-header">Scoped Applications (${applications.length})</h3>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Application</th><th>Type</th><th>Status</th><th>Daily Limit</th></tr></thead>
            <tbody>
              ${
                applications.length === 0
                  ? `<tr><td colspan="4" class="empty-state">No company-scoped applications.</td></tr>`
                  : applications
                      .map(
                        (a) => `<tr><td><strong>${escapeHtml(a.name)}</strong></td><td>${escapeHtml(a.type)}</td><td>${statusPill(a.status)}</td><td class="mono">${a.daily_limit || 'Unlimited'}</td></tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  document.getElementById('link-parent-cust').onclick = (e) => {
    e.preventDefault();
    navigate(`/customers/${company.customer_id}`);
  };
  document.getElementById('btn-back-companies').onclick = () => navigate('/companies');
  container.querySelectorAll('tr[data-sid]').forEach((r) => {
    r.onclick = () => navigate(`/sender-ids/${r.dataset.sid}`);
  });
  container.querySelectorAll('tr[data-sib]').forEach((r) => {
    r.onclick = () => navigate(`/companies/${r.dataset.sib}`);
  });

  const addSid = document.getElementById('btn-co-add-sender');
  if (addSid) {
    addSid.onclick = () => {
      import('./senderIds.js').then(({ openAddSenderIdModal }) => {
        openAddSenderIdModal({
          presetCustomerId: company.customer_id,
          presetCompanyId: company.id,
          onSaved: () => renderCompanyDetail(container, companyId, { navigate, can })
        });
      });
    };
  }

  const addSib = document.getElementById('btn-add-sibling');
  if (addSib) {
    addSib.onclick = () => openAddCompanyModal({
      presetCustomerId: company.customer_id,
      onSaved: () => renderCompanyDetail(container, companyId, { navigate, can })
    });
  }

  const toggleBtn = document.getElementById('btn-toggle-comp-status');
  if (toggleBtn) {
    toggleBtn.onclick = async () => {
      const next = company.status === 'active' ? 'suspended' : 'active';
      try {
        await api(`/api/companies/${companyId}/status`, { method: 'POST', body: { status: next, reason: 'Admin toggle' } });
        showToast(`Company ${next}`);
        renderCompanyDetail(container, companyId, { navigate, can });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }

  const addContactBtn = document.getElementById('btn-add-co-contact');
  if (addContactBtn) {
    addContactBtn.onclick = () => {
      openModal({
        title: 'Add Company Contact',
        bodyHtml: `
          <div class="form-grid">
            <div class="form-field"><label class="form-label">Name *</label><input class="form-input" id="coc-name" /></div>
            <div class="form-field"><label class="form-label">Role</label><input class="form-input" id="coc-role" /></div>
            <div class="form-field"><label class="form-label">Phone</label><input class="form-input mono" id="coc-phone" /></div>
            <div class="form-field"><label class="form-label">Email</label><input class="form-input" id="coc-email" /></div>
          </div>
        `,
        footerHtml: `<button class="btn btn-secondary" id="coc-cancel">Cancel</button><button class="btn btn-primary" id="coc-save">Add</button>`,
        onMount(close) {
          document.getElementById('coc-cancel').onclick = close;
          document.getElementById('coc-save').onclick = async () => {
            try {
              await api(`/api/companies/${companyId}/contacts`, {
                method: 'POST',
                body: {
                  name: document.getElementById('coc-name').value,
                  role: document.getElementById('coc-role').value,
                  phone: document.getElementById('coc-phone').value,
                  email: document.getElementById('coc-email').value
                }
              });
              showToast('Contact added');
              close();
              renderCompanyDetail(container, companyId, { navigate, can });
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
        }
      });
    };
  }
}
