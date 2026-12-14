import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from '../api.js';

const PORTAL_MODULES = [
  { key: 'overview', label: 'Portal Overview' },
  { key: 'sub_customers', label: 'Sub-Companies / Customers' },
  { key: 'sender_ids', label: 'Sender IDs' },
  { key: 'test_sms', label: 'Test SMS (free, masked)' },
  { key: 'send_sms', label: 'Send Live SMS' },
  { key: 'messages', label: 'Message Logs' },
  { key: 'api_keys', label: 'API Keys (test & live)' },
  { key: 'billing', label: 'Billing, Balance & Ledger' },
  { key: 'reports', label: 'Usage Reports & KPIs' }
];

export async function renderCustomersList(container, { navigate, can }) {
  const res = await api('/api/customers');
  const allCustomers = res.customers || [];
  const rootCompanies = allCustomers.filter((c) => !c.parent_customer_id);
  const industries = [...new Set(allCustomers.map((c) => c.industry).filter(Boolean))];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Customers & Companies <span class="pill pill-neutral" id="cust-count-pill">${allCustomers.length}</span></h1>
        <div class="muted">Manage top-level companies, sub-companies/customers under them, portal access, and API permissions.</div>
      </div>
      <div class="actions-row">
        <a class="btn btn-secondary" href="/portal" target="_blank">Open Company Portal ↗</a>
        ${can('customer:write') ? `<button class="btn btn-primary" id="btn-add-customer">+ Add Company / Customer</button>` : ''}
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="cust-search" placeholder="Search name, CUS-ref, TIN, city..." style="width: 220px;" />
          <select class="form-select" id="cust-hierarchy" style="width: 170px;">
            <option value="">All Levels</option>
            <option value="root">Top-Level Companies</option>
            <option value="sub">Sub-Companies Only</option>
          </select>
          <select class="form-select" id="cust-status" style="width: 135px;">
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="lead">Lead</option>
            <option value="suspended">Suspended</option>
            <option value="terminated">Terminated</option>
          </select>
          <select class="form-select" id="cust-type" style="width: 135px;">
            <option value="">All Billing</option>
            <option value="prepaid">Prepaid</option>
            <option value="postpaid">Postpaid</option>
          </select>
          <select class="form-select" id="cust-industry" style="width: 140px;">
            <option value="">All Industries</option>
            ${industries.map((i) => `<option value="${escapeHtml(i)}">${escapeHtml(i)}</option>`).join('')}
          </select>
          <select class="form-select" id="cust-portal" style="width: 140px;">
            <option value="">All Portal</option>
            <option value="1">Portal Enabled</option>
            <option value="0">Portal Off</option>
          </select>
          <input class="form-input mono" type="date" id="cust-from" title="Created from" style="width: 140px;" />
          <input class="form-input mono" type="date" id="cust-to" title="Created to" style="width: 140px;" />
          <button class="btn btn-secondary btn-sm" id="cust-reset">Reset</button>
        </div>
      </div>

      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead>
            <tr>
              <th>Ref</th>
              <th>Company / Customer</th>
              <th>Parent Company</th>
              <th>Status</th>
              <th>Billing</th>
              <th>Sub-Cos</th>
              <th>Sender IDs</th>
              <th>Portal & API Policy</th>
              <th>Balance / Limit</th>
              <th>Last SMS</th>
            </tr>
          </thead>
          <tbody id="customers-tbody"></tbody>
        </table>
      </div>
    </div>
  `;

  function renderRows() {
    const q = document.getElementById('cust-search').value.trim().toLowerCase();
    const hier = document.getElementById('cust-hierarchy').value;
    const st = document.getElementById('cust-status').value;
    const tp = document.getElementById('cust-type').value;
    const ind = document.getElementById('cust-industry').value;
    const port = document.getElementById('cust-portal').value;
    const from = document.getElementById('cust-from').value;
    const to = document.getElementById('cust-to').value;

    const filtered = allCustomers.filter((c) => {
      if (hier === 'root' && c.parent_customer_id) return false;
      if (hier === 'sub' && !c.parent_customer_id) return false;
      if (st && c.status !== st) return false;
      if (tp && c.billing_type !== tp) return false;
      if (ind && c.industry !== ind) return false;
      if (port === '1' && !c.portal_enabled) return false;
      if (port === '0' && c.portal_enabled) return false;
      if (from && c.created_at < from) return false;
      if (to && c.created_at > to + 'T23:59:59.999Z') return false;
      if (q) {
        const hay = `${c.name} ${c.reference} ${c.tin || ''} ${c.city || ''} ${c.parent_customer_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    document.getElementById('cust-count-pill').textContent = filtered.length;
    const tbody = document.getElementById('customers-tbody');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="empty-state">No matching companies/customers found.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (c) => `
      <tr class="clickable" data-id="${c.id}">
        <td class="mono">${escapeHtml(c.reference)}</td>
        <td>
          <strong>${escapeHtml(c.name)}</strong>
          <div class="muted">${escapeHtml(c.industry)}${c.tin ? ` · ${escapeHtml(c.tin)}` : ''}</div>
        </td>
        <td>${c.parent_customer_name ? `<span class="pill pill-info">${escapeHtml(c.parent_customer_name)}</span>` : '<span class="muted">Top-level</span>'}</td>
        <td>${statusPill(c.status)}</td>
        <td>${escapeHtml(c.billing_type)}</td>
        <td class="mono">${Math.max(c.sub_companies_count || 0, c.companies_count || 0)}</td>
        <td class="mono">${c.sender_ids_count || 0}</td>
        <td>
          ${c.portal_enabled ? '<span class="pill pill-success">Portal On</span>' : '<span class="pill pill-neutral">Portal Off</span>'}
          <div class="muted">${c.can_create_api ? 'Self-create API' : 'Admin API only'}</div>
        </td>
        <td class="mono">${
          c.billing_type === 'prepaid'
            ? `${Number(c.balance || 0).toFixed(2)} ${escapeHtml(c.currency || 'ETB')}`
            : `Limit ${Number(c.credit_limit || 0).toFixed(0)} (Used ${Number(c.unbilled_amount || 0).toFixed(2)})`
        }</td>
        <td class="muted">${fmtDate(c.last_sms_at)}</td>
      </tr>
    `
      )
      .join('');

    tbody.querySelectorAll('tr[data-id]').forEach((row) => {
      row.onclick = () => navigate(`/customers/${row.dataset.id}`);
    });
  }

  renderRows();
  ['cust-search', 'cust-hierarchy', 'cust-status', 'cust-type', 'cust-industry', 'cust-portal', 'cust-from', 'cust-to'].forEach((id) => {
    const el = document.getElementById(id);
    el.oninput = renderRows;
    el.onchange = renderRows;
  });
  document.getElementById('cust-reset').onclick = () => {
    ['cust-search', 'cust-hierarchy', 'cust-status', 'cust-type', 'cust-industry', 'cust-portal', 'cust-from', 'cust-to'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    renderRows();
  };

  const addBtn = document.getElementById('btn-add-customer');
  if (addBtn) {
    addBtn.onclick = () => openAddCustomerModal({ navigate, rootCompanies, onSaved: () => renderCustomersList(container, { navigate, can }) });
  }
}

export async function openAddCustomerModal({ navigate, presetParentId = null, rootCompanies = null, onSaved } = {}) {
  if (!rootCompanies) {
    const r = await api('/api/customers?parentCustomerId=root');
    rootCompanies = r.customers || [];
  }
  // Defaults come from the same admin settings the portal shows (pricing, currency)
  let defaults = { rate: 0.45, currency: 'ETB' };
  try {
    const st = (await api('/api/settings')).settings;
    defaults = { rate: Number(st.pricing.defaultRatePerSegment || 0.45), currency: st.currency_tax.currency || 'ETB' };
  } catch (_) {}

  openModal({
    title: presetParentId ? 'Add Sub-Company / Customer' : 'New Company / Customer',
    bodyHtml: `
      <form id="add-customer-form" class="form-grid">
        <div class="form-field full">
          <label class="form-label">Parent Company (optional — leave blank for Top-Level Company)</label>
          <select class="form-select" name="parentCustomerId" id="new-parent-sel" ${presetParentId ? 'disabled' : ''}>
            <option value="">None (Top-Level Parent Company)</option>
            ${rootCompanies
              .map(
                (p) => `<option value="${p.id}" ${Number(presetParentId) === p.id ? 'selected' : ''}>${escapeHtml(p.name)} (${escapeHtml(p.reference)})</option>`
              )
              .join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Company / Customer Name *</label>
          <input class="form-input" name="name" required placeholder="e.g. Abyssinia Bank S.C." />
        </div>
        <div class="form-field">
          <label class="form-label">TIN</label>
          <input class="form-input mono" name="tin" placeholder="e.g. TIN-0011223344" />
        </div>
        <div class="form-field">
          <label class="form-label">City / Country</label>
          <div style="display:flex;gap:8px;">
            <input class="form-input" name="city" placeholder="Addis Ababa" />
            <input class="form-input" name="country" value="Ethiopia" />
          </div>
        </div>
        <div class="form-field">
          <label class="form-label">Industry</label>
          <select class="form-select" name="industry">
            <option>Banks</option>
            <option>Insurance</option>
            <option>Government</option>
            <option>Telecom</option>
            <option>Healthcare</option>
            <option>Education</option>
            <option selected>Other</option>
          </select>
        </div>
        <div class="form-field" id="billing-type-field">
          <label class="form-label">Billing Type *</label>
          <select class="form-select" name="billingType" id="new-cust-billing-type">
            <option value="prepaid">Prepaid</option>
            <option value="postpaid">Postpaid</option>
          </select>
        </div>
        <div class="form-field" id="rate-field">
          <label class="form-label">Rate per Delivered Segment (${escapeHtml(defaults.currency)})</label>
          <input class="form-input mono" name="ratePerSegment" type="number" step="0.01" value="${defaults.rate}" />
        </div>
        <div class="form-field" id="prepaid-bal-wrap">
          <label class="form-label">Initial Prepaid Credit (${escapeHtml(defaults.currency)})</label>
          <input class="form-input mono" name="initialBalance" type="number" step="0.01" value="1000" />
        </div>
        <div class="form-field" id="postpaid-limit-wrap" style="display:none;">
          <label class="form-label">Postpaid Credit Limit (${escapeHtml(defaults.currency)})</label>
          <input class="form-input mono" name="creditLimit" type="number" step="1" value="25000" />
        </div>
        <div class="form-field" id="threshold-wrap">
          <label class="form-label">Low-Balance Alert Threshold (${escapeHtml(defaults.currency)})</label>
          <input class="form-input mono" name="lowBalanceThreshold" type="number" step="1" value="100" />
          <div class="form-help">Shown to the customer in their portal.</div>
        </div>
        <div class="form-field">
          <label class="form-label">Status</label>
          <select class="form-select" name="status">
            <option value="active">Active</option>
            <option value="lead">Lead</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Primary Contact (Name / Phone)</label>
          <div style="display:flex;gap:8px;">
            <input class="form-input" name="contactName" placeholder="Full name" />
            <input class="form-input mono" name="contactPhone" placeholder="+2519..." />
          </div>
        </div>

        <div class="form-field full" style="border-top:1px solid var(--border);padding-top:12px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;">
            <input type="checkbox" name="portalEnabled" id="new-portal-toggle" checked />
            <span>Enable Separate Company Portal (/portal)</span>
          </label>
        </div>

        <div id="portal-setup-fields" class="form-field full" style="display:grid;grid-template-columns:1fr 1fr;gap:10px;background:var(--surface-2);padding:10px;border-radius:6px;border:1px solid var(--border);">
          <div class="form-field full">
            <label class="form-label">API Key Generation Policy</label>
            <select class="form-select" name="canCreateApi">
              <option value="0">Admin-generated API keys only (Company uses issued key)</option>
              <option value="1">Company can create API keys for itself & sub-customers</option>
            </select>
          </div>
          <div class="form-field full">
            <label class="form-label">Portal Module Permissions</label>
            <div style="display:flex;flex-wrap:wrap;gap:10px;">
              ${PORTAL_MODULES.map(
                (m) => `
                <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;">
                  <input type="checkbox" name="portalPerms" value="${m.key}" ${['overview', 'sub_customers', 'sender_ids', 'test_sms', 'send_sms', 'messages', 'reports', 'api_keys', 'billing'].includes(m.key) ? 'checked' : ''} />
                  ${escapeHtml(m.label)}
                </label>
              `
              ).join('')}
            </div>
          </div>
          <div class="form-field">
            <label class="form-label">Portal Username (optional)</label>
            <input class="form-input mono" name="portalUsername" placeholder="e.g. company_portal" />
          </div>
          <div class="form-field">
            <label class="form-label">Portal Password</label>
            <input class="form-input" name="portalPassword" type="password" placeholder="Portal123!" />
          </div>
        </div>
      </form>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="modal-cancel">Cancel</button>
      <button class="btn btn-primary" id="modal-save">Create</button>
    `,
    onMount(close) {
      const sel = document.getElementById('new-cust-billing-type');
      const parentSel = document.getElementById('new-parent-sel');
      const portalToggle = document.getElementById('new-portal-toggle');
      const portalBox = document.getElementById('portal-setup-fields');

      const syncParentFields = () => {
        const hasParent = Boolean(presetParentId || parentSel.value);
        document.getElementById('billing-type-field').style.display = hasParent ? 'none' : 'flex';
        document.getElementById('rate-field').style.display = hasParent ? 'none' : 'flex';
        document.getElementById('prepaid-bal-wrap').style.display = hasParent || sel.value === 'postpaid' ? 'none' : 'flex';
        document.getElementById('postpaid-limit-wrap').style.display = !hasParent && sel.value === 'postpaid' ? 'flex' : 'none';
        document.getElementById('threshold-wrap').style.display = hasParent ? 'none' : 'flex';
      };
      syncParentFields();
      parentSel.onchange = syncParentFields;
      sel.onchange = syncParentFields;
      portalToggle.onchange = () => {
        portalBox.style.display = portalToggle.checked ? 'grid' : 'none';
      };

      document.getElementById('modal-cancel').onclick = close;
      document.getElementById('modal-save').onclick = async () => {
        const form = document.getElementById('add-customer-form');
        const fd = new FormData(form);
        const portalPermissions = [...form.querySelectorAll('input[name="portalPerms"]:checked')].map((el) => el.value);
        const pUser = String(fd.get('portalUsername') || '').trim();
        const pPass = String(fd.get('portalPassword') || '');
        try {
          const res = await api('/api/customers', {
            method: 'POST',
            body: {
              parentCustomerId: presetParentId || (fd.get('parentCustomerId') ? Number(fd.get('parentCustomerId')) : null),
              name: fd.get('name'),
              tin: fd.get('tin'),
              city: fd.get('city'),
              country: fd.get('country'),
              billingType: fd.get('billingType'),
              industry: fd.get('industry'),
              ratePerSegment: Number(fd.get('ratePerSegment')),
              initialBalance: Number(fd.get('initialBalance') || 0),
              creditLimit: Number(fd.get('creditLimit') || 0),
              lowBalanceThreshold: Number(fd.get('lowBalanceThreshold') || 100),
              status: fd.get('status'),
              portalEnabled: Boolean(fd.get('portalEnabled')),
              canCreateApi: fd.get('canCreateApi') === '1',
              portalPermissions,
              portalUser: pUser ? { username: pUser, password: pPass || 'Portal123!', fullName: fd.get('name') } : null,
              primaryContact: fd.get('contactName') ? { name: fd.get('contactName'), phone: fd.get('contactPhone') } : null
            }
          });
          showToast('Saved successfully');
          close();
          if (onSaved) onSaved(res.customer);
          else if (navigate) navigate(`/customers/${res.customer.id}`);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  });
}

export async function renderCustomerDetail(container, customerId, { navigate, can, state }) {
  const data = await api(`/api/customers/${customerId}`);
  const { customer, subCompanies, companies, contacts, pricing, billingAccount, senderIds, applications, portalUsers } = data;
  const activeTab = state.customerTab || (customer.parent_customer_id ? 'senders' : 'sub_companies');
  const activeRate = pricing.find((p) => p.status === 'active');
  let portalPerms = [];
  try {
    portalPerms = JSON.parse(customer.portal_permissions_json || '[]');
  } catch {}

  const subList = subCompanies && subCompanies.length > 0 ? subCompanies : [];

  container.innerHTML = `
    <div class="page-header">
      <div>
        <div class="muted mono">
          ${escapeHtml(customer.reference)} · ${escapeHtml(customer.industry)}
          ${customer.tin ? `· TIN ${escapeHtml(customer.tin)}` : ''}
          ${customer.parent_customer_name ? `· Parent: <a href="#" id="link-parent-co">${escapeHtml(customer.parent_customer_name)}</a>` : ''}
        </div>
        <h1 class="page-title">${escapeHtml(customer.name)} ${statusPill(customer.status)}</h1>
      </div>
      <div class="actions-row">
        <button class="btn btn-secondary" id="btn-back-customers">← Customers & Companies</button>
        ${can('customer:status') ? `<button class="btn btn-secondary" id="btn-cust-status">Change Status</button>` : ''}
        ${
          can('billing:credit_purchase') && customer.billing_type === 'prepaid' && !customer.parent_customer_id
            ? `<button class="btn btn-primary" id="btn-cust-topup">+ Top Up Credit</button>`
            : ''
        }
      </div>
    </div>

    <div class="metrics-grid">
      <div class="metric-card">
        <div class="metric-label">Account Type & Parent Billing</div>
        <div class="metric-value" style="font-size:18px;text-transform:capitalize;">${escapeHtml(customer.billing_type)}</div>
        <div class="metric-sub">${
          customer.parent_customer_name
            ? `Billed to parent: ${escapeHtml(customer.parent_customer_name)}`
            : `Rate: ${activeRate ? activeRate.rate_per_segment : '0.45'} ${escapeHtml(billingAccount?.currency || 'ETB')}/seg`
        }</div>
      </div>
      <div class="metric-card">
        <div class="metric-label">${customer.billing_type === 'prepaid' ? 'Available Balance' : 'Unbilled / Limit'}</div>
        <div class="metric-value">${
          customer.billing_type === 'prepaid'
            ? `${Number(billingAccount?.balance || 0).toFixed(2)}`
            : `${Number(billingAccount?.unbilled_amount || 0).toFixed(2)}`
        }</div>
        <div class="metric-sub">${
          customer.billing_type === 'prepaid'
            ? `Alert < ${Number(billingAccount?.low_balance_threshold || 0)}`
            : `Limit: ${Number(billingAccount?.credit_limit || 0)}`
        }</div>
      </div>
      <div class="metric-card">
        <div class="metric-label">Sub-Companies / Customers</div>
        <div class="metric-value">${Math.max(subList.length, companies.length)}</div>
        <div class="metric-sub">Messages report under parent company</div>
      </div>
      <div class="metric-card">
        <div class="metric-label">Portal & API Policy</div>
        <div class="metric-value" style="font-size:16px;">${customer.portal_enabled ? 'Portal Enabled' : 'Portal Off'}</div>
        <div class="metric-sub">${customer.can_create_api ? 'Company can create APIs' : 'Admin-generated API only'}</div>
      </div>
    </div>

    <div class="card">
      <div class="tabs">
        ${!customer.parent_customer_id ? `<button class="tab ${activeTab === 'sub_companies' ? 'active' : ''}" data-tab="sub_companies">Sub-Companies / Customers (${subList.length})</button>` : ''}
        <button class="tab ${activeTab === 'senders' ? 'active' : ''}" data-tab="senders">Sender IDs (${senderIds.length})</button>
        <button class="tab ${activeTab === 'portal' ? 'active' : ''}" data-tab="portal">Portal & API Permissions (${portalUsers.length})</button>
        <button class="tab ${activeTab === 'apps' ? 'active' : ''}" data-tab="apps">Applications (${applications.length})</button>
        <button class="tab ${activeTab === 'profile' ? 'active' : ''}" data-tab="profile">Profile & Billing Config</button>
        <button class="tab ${activeTab === 'contacts' ? 'active' : ''}" data-tab="contacts">Contacts (${contacts.length})</button>
      </div>
      <div id="cust-tab-body"></div>
    </div>
  `;

  document.getElementById('btn-back-customers').onclick = () => navigate('/customers');
  const pLink = document.getElementById('link-parent-co');
  if (pLink) {
    pLink.onclick = (e) => {
      e.preventDefault();
      navigate(`/customers/${customer.parent_customer_id}`);
    };
  }
  container.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => {
      state.customerTab = btn.dataset.tab;
      renderCustomerDetail(container, customerId, { navigate, can, state });
    };
  });

  const statusBtn = document.getElementById('btn-cust-status');
  if (statusBtn) {
    statusBtn.onclick = () => {
      openModal({
        title: 'Change Status',
        bodyHtml: `
          <div class="form-grid">
            <div class="form-field full">
              <label class="form-label">New Status</label>
              <select class="form-select" id="cust-new-status">
                <option value="active" ${customer.status === 'active' ? 'selected' : ''}>Active</option>
                <option value="lead" ${customer.status === 'lead' ? 'selected' : ''}>Lead</option>
                <option value="suspended" ${customer.status === 'suspended' ? 'selected' : ''}>Suspended</option>
                <option value="terminated" ${customer.status === 'terminated' ? 'selected' : ''}>Terminated</option>
              </select>
            </div>
            <div class="form-field full">
              <label class="form-label">Reason</label>
              <textarea class="form-textarea" id="cust-status-reason" placeholder="Reason"></textarea>
            </div>
          </div>
        `,
        footerHtml: `<button class="btn btn-secondary" id="st-cancel">Cancel</button><button class="btn btn-primary" id="st-save">Save</button>`,
        onMount(close) {
          document.getElementById('st-cancel').onclick = close;
          document.getElementById('st-save').onclick = async () => {
            try {
              await api(`/api/customers/${customerId}/status`, {
                method: 'POST',
                body: {
                  status: document.getElementById('cust-new-status').value,
                  reason: document.getElementById('cust-status-reason').value
                }
              });
              showToast('Status updated');
              close();
              renderCustomerDetail(container, customerId, { navigate, can, state });
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
        }
      });
    };
  }

  const topupBtn = document.getElementById('btn-cust-topup');
  if (topupBtn) {
    topupBtn.onclick = () => {
      openModal({
        title: `Add Prepaid Credit — ${customer.name}`,
        bodyHtml: `
          <div class="form-grid">
            <div class="form-field"><label class="form-label">Amount</label><input class="form-input mono" id="topup-amt" type="number" step="0.01" value="1000" /></div>
            <div class="form-field"><label class="form-label">Reference</label><input class="form-input" id="topup-ref" /></div>
          </div>
        `,
        footerHtml: `<button class="btn btn-secondary" id="tu-cancel">Cancel</button><button class="btn btn-primary" id="tu-save">Add Credit</button>`,
        onMount(close) {
          document.getElementById('tu-cancel').onclick = close;
          document.getElementById('tu-save').onclick = async () => {
            try {
              await api(`/api/customers/${customerId}/topup`, {
                method: 'POST',
                body: { amount: Number(document.getElementById('topup-amt').value), reference: document.getElementById('topup-ref').value }
              });
              showToast('Credit added');
              close();
              renderCustomerDetail(container, customerId, { navigate, can, state });
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
        }
      });
    };
  }

  const tabBody = document.getElementById('cust-tab-body');

  if (activeTab === 'sub_companies') {
    tabBody.innerHTML = `
      <div class="toolbar">
        <div class="muted">Sub-companies / customers managed under <strong>${escapeHtml(customer.name)}</strong>. All SMS outputs are tagged with parent company <strong>${escapeHtml(customer.name)}</strong>.</div>
        ${can('customer:write') ? `<button class="btn btn-primary btn-sm" id="btn-add-sub-co">+ Add Sub-Company / Customer</button>` : ''}
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Ref</th><th>Sub-Company Name</th><th>TIN</th><th>City / Country</th><th>Sender IDs</th><th>Portal</th><th>Status</th></tr></thead>
          <tbody>
            ${
              subList.length === 0
                ? `<tr><td colspan="7" class="empty-state">No sub-companies yet. Click "+ Add Sub-Company / Customer" to create one.</td></tr>`
                : subList
                    .map(
                      (sc) => `
                <tr class="clickable" data-sub-id="${sc.id}">
                  <td class="mono">${escapeHtml(sc.reference)}</td>
                  <td><strong>${escapeHtml(sc.name)}</strong></td>
                  <td class="mono">${escapeHtml(sc.tin || '—')}</td>
                  <td>${escapeHtml([sc.city, sc.country].filter(Boolean).join(', ') || '—')}</td>
                  <td class="mono">${sc.sender_ids_count || 0}</td>
                  <td>${sc.portal_enabled ? '<span class="pill pill-success">On</span>' : '<span class="pill pill-neutral">Off</span>'}</td>
                  <td>${statusPill(sc.status)}</td>
                </tr>
              `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    `;
    tabBody.querySelectorAll('tr[data-sub-id]').forEach((r) => {
      r.onclick = () => navigate(`/customers/${r.dataset.subId}`);
    });
    const addSubBtn = document.getElementById('btn-add-sub-co');
    if (addSubBtn) {
      addSubBtn.onclick = () =>
        openAddCustomerModal({
          presetParentId: customer.id,
          onSaved: () => renderCustomerDetail(container, customerId, { navigate, can, state })
        });
    }
  } else if (activeTab === 'portal') {
    tabBody.innerHTML = `
      <div class="grid-2">
        <form id="portal-cfg-form" class="form-grid">
          <div class="form-field full">
            <h3 class="section-header" style="margin:0;">Company Portal & API Access Settings</h3>
          </div>
          <div class="form-field full">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;">
              <input type="checkbox" name="portalEnabled" ${customer.portal_enabled ? 'checked' : ''} />
              <span>Enable Company Portal Access (/portal)</span>
            </label>
          </div>
          <div class="form-field full">
            <label class="form-label">API Key Policy</label>
            <select class="form-select" name="canCreateApi">
              <option value="0" ${!customer.can_create_api ? 'selected' : ''}>Admin-generated API keys only</option>
              <option value="1" ${customer.can_create_api ? 'selected' : ''}>Company can create API keys for itself & sub-customers</option>
            </select>
          </div>
          <div class="form-field full">
            <label class="form-label">Allowed Portal Modules</label>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:10px;border:1px solid var(--border);border-radius:6px;">
              ${PORTAL_MODULES.map(
                (m) => `
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                  <input type="checkbox" name="pPerms" value="${m.key}" ${portalPerms.includes(m.key) ? 'checked' : ''} />
                  <span>${escapeHtml(m.label)}</span>
                </label>
              `
              ).join('')}
            </div>
          </div>
          <div class="form-field full">
            <button class="btn btn-primary" type="submit" style="width:fit-content;" ${can('customer:write') ? '' : 'disabled'}>Save Portal Settings</button>
          </div>
        </form>

        <div>
          <div class="toolbar">
            <h3 class="section-header" style="margin:0;">Portal Login Users (${portalUsers.length})</h3>
            ${can('customer:write') ? `<button class="btn btn-primary btn-sm" id="btn-add-portal-user">+ Add Portal User</button>` : ''}
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Username</th><th>Full Name</th><th>Status</th><th>Last Login</th><th>Action</th></tr></thead>
              <tbody>
                ${
                  portalUsers.length === 0
                    ? `<tr><td colspan="5" class="empty-state">No portal logins yet.</td></tr>`
                    : portalUsers
                        .map(
                          (pu) => `
                    <tr>
                      <td class="mono"><strong>${escapeHtml(pu.username)}</strong></td>
                      <td>${escapeHtml(pu.full_name)}</td>
                      <td>${statusPill(pu.status)}</td>
                      <td class="muted">${fmtDate(pu.last_login_at)}</td>
                      <td>
                        ${can('customer:write') ? `<button class="btn btn-secondary btn-sm" data-pu-toggle="${pu.id}">${pu.status === 'active' ? 'Disable' : 'Enable'}</button>` : ''}
                      </td>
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
    `;

    document.getElementById('portal-cfg-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const portalPermissions = [...e.target.querySelectorAll('input[name="pPerms"]:checked')].map((el) => el.value);
      try {
        await api(`/api/customers/${customerId}/portal-config`, {
          method: 'PUT',
          body: {
            portalEnabled: Boolean(fd.get('portalEnabled')),
            canCreateApi: fd.get('canCreateApi') === '1',
            portalPermissions
          }
        });
        showToast('Portal & API permissions updated');
        renderCustomerDetail(container, customerId, { navigate, can, state });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    const addPu = document.getElementById('btn-add-portal-user');
    if (addPu) {
      addPu.onclick = () => {
        openModal({
          title: `Add Portal Login — ${customer.name}`,
          bodyHtml: `
            <div class="form-grid">
              <div class="form-field"><label class="form-label">Username *</label><input class="form-input mono" id="pu-user" required /></div>
              <div class="form-field"><label class="form-label">Full Name *</label><input class="form-input" id="pu-name" required /></div>
              <div class="form-field"><label class="form-label">Email</label><input class="form-input" id="pu-email" /></div>
              <div class="form-field"><label class="form-label">Password *</label><input class="form-input" id="pu-pass" type="password" value="Portal123!" /></div>
            </div>
          `,
          footerHtml: `<button class="btn btn-secondary" id="pu-cancel">Cancel</button><button class="btn btn-primary" id="pu-save">Create Login</button>`,
          onMount(close) {
            document.getElementById('pu-cancel').onclick = close;
            document.getElementById('pu-save').onclick = async () => {
              try {
                await api(`/api/customers/${customerId}/portal-users`, {
                  method: 'POST',
                  body: {
                    username: document.getElementById('pu-user').value,
                    fullName: document.getElementById('pu-name').value,
                    email: document.getElementById('pu-email').value,
                    password: document.getElementById('pu-pass').value
                  }
                });
                showToast('Portal user created');
                close();
                renderCustomerDetail(container, customerId, { navigate, can, state });
              } catch (err) {
                showToast(err.message, 'error');
              }
            };
          }
        });
      };
    }

    tabBody.querySelectorAll('button[data-pu-toggle]').forEach((b) => {
      b.onclick = async () => {
        await api(`/api/customers/${customerId}/portal-users/${b.dataset.puToggle}/toggle`, { method: 'POST', body: {} });
        showToast('Portal user status updated');
        renderCustomerDetail(container, customerId, { navigate, can, state });
      };
    });
  } else if (activeTab === 'senders') {
    tabBody.innerHTML = `
      <div class="toolbar">
        <div class="muted">Numeric shortcodes and Company Name (alphanumeric) sender IDs.</div>
        ${can('sender_id:request') ? `<button class="btn btn-primary btn-sm" id="btn-cust-add-sender">+ Add Sender ID</button>` : ''}
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Sender ID</th><th>Type</th><th>Owner Company</th><th>Status</th><th>Activated</th></tr></thead>
          <tbody>
            ${
              senderIds.length === 0
                ? `<tr><td colspan="5" class="empty-state">No sender IDs configured yet.</td></tr>`
                : senderIds
                    .map(
                      (s) => `
                <tr class="clickable" data-sid="${s.id}">
                  <td class="mono"><strong>${escapeHtml(s.value)}</strong></td>
                  <td>${escapeHtml(s.type === 'numeric' ? 'Number' : 'Company Name')}</td>
                  <td>${escapeHtml(s.company_name)}</td>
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
    `;
    tabBody.querySelectorAll('tr[data-sid]').forEach((r) => {
      r.onclick = () => navigate(`/sender-ids/${r.dataset.sid}`);
    });
    const addSidBtn = document.getElementById('btn-cust-add-sender');
    if (addSidBtn) {
      addSidBtn.onclick = () => {
        import('./senderIds.js').then(({ openAddSenderIdModal }) => {
          openAddSenderIdModal({
            presetCustomerId: customer.id,
            onSaved: () => renderCustomerDetail(container, customerId, { navigate, can, state })
          });
        });
      };
    }
  } else if (activeTab === 'apps') {
    tabBody.innerHTML = `
      <div class="toolbar">
        <div class="muted">API applications for this customer.</div>
        <button class="btn btn-primary btn-sm" id="btn-go-sms-config">Configure Apps & SMS →</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Application</th><th>Scope</th><th>Type</th><th>Status</th><th>Daily Limit</th></tr></thead>
          <tbody>
            ${
              applications.length === 0
                ? `<tr><td colspan="5" class="empty-state">No applications yet.</td></tr>`
                : applications
                    .map(
                      (a) => `
                <tr>
                  <td><strong>${escapeHtml(a.name)}</strong></td>
                  <td>${escapeHtml(a.company_name || 'All sub-companies')}</td>
                  <td>${escapeHtml(a.type)}</td>
                  <td>${statusPill(a.status)}</td>
                  <td class="mono">${a.daily_limit === 0 ? 'Unlimited' : a.daily_limit}</td>
                </tr>
              `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    `;
    document.getElementById('btn-go-sms-config').onclick = () => navigate('/sms-config');
  } else if (activeTab === 'profile') {
    tabBody.innerHTML = `
      <form id="cust-profile-form" class="form-grid">
        <div class="form-field">
          <label class="form-label">Name</label>
          <input class="form-input" name="name" value="${escapeHtml(customer.name)}" />
        </div>
        <div class="form-field">
          <label class="form-label">TIN</label>
          <input class="form-input mono" name="tin" value="${escapeHtml(customer.tin || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label">City</label>
          <input class="form-input" name="city" value="${escapeHtml(customer.city || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label">Industry</label>
          <input class="form-input" name="industry" value="${escapeHtml(customer.industry)}" />
        </div>
        ${
          !customer.parent_customer_id
            ? `
          <div class="form-field">
            <label class="form-label">Rate per Segment (${escapeHtml(billingAccount?.currency || 'ETB')})</label>
            <input class="form-input mono" name="ratePerSegment" type="number" step="0.01" value="${activeRate ? activeRate.rate_per_segment : 0.45}" />
          </div>
          <div class="form-field">
            <label class="form-label">${customer.billing_type === 'prepaid' ? 'Low Balance Threshold' : 'Credit Limit'}</label>
            <input class="form-input mono" name="limitOrThreshold" type="number" step="0.01" value="${
              customer.billing_type === 'prepaid' ? Number(billingAccount?.low_balance_threshold || 100) : Number(billingAccount?.credit_limit || 10000)
            }" />
          </div>
        `
            : ''
        }
        <div class="form-field full">
          <label class="form-label">Notes</label>
          <textarea class="form-textarea" name="notes">${escapeHtml(customer.notes || '')}</textarea>
        </div>
        <div class="form-field full">
          <button type="submit" class="btn btn-primary" style="width: fit-content;">Save Changes</button>
        </div>
      </form>
    `;
    document.getElementById('cust-profile-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api(`/api/customers/${customerId}`, {
          method: 'PUT',
          body: {
            name: fd.get('name'),
            tin: fd.get('tin'),
            city: fd.get('city'),
            industry: fd.get('industry'),
            notes: fd.get('notes')
          }
        });
        if (!customer.parent_customer_id && can('customer:billing_write')) {
          const val = Number(fd.get('limitOrThreshold'));
          await api(`/api/customers/${customerId}/billing-config`, {
            method: 'PUT',
            body: {
              ratePerSegment: Number(fd.get('ratePerSegment')),
              ...(customer.billing_type === 'prepaid' ? { lowBalanceThreshold: val } : { creditLimit: val })
            }
          });
        }
        showToast('Configuration saved');
        renderCustomerDetail(container, customerId, { navigate, can, state });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  } else if (activeTab === 'contacts') {
    tabBody.innerHTML = `
      <div class="toolbar">
        <div class="muted">Contacts</div>
        ${can('customer:write') ? `<button class="btn btn-primary btn-sm" id="btn-add-cust-contact">+ Add Contact</button>` : ''}
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Role</th><th>Email</th><th>Phone</th><th>Primary</th></tr></thead>
          <tbody>
            ${
              contacts.length === 0
                ? `<tr><td colspan="5" class="empty-state">No contacts yet.</td></tr>`
                : contacts
                    .map(
                      (ct) => `
                <tr>
                  <td><strong>${escapeHtml(ct.name)}</strong></td>
                  <td>${escapeHtml(ct.role || '—')}</td>
                  <td>${escapeHtml(ct.email || '—')}</td>
                  <td class="mono">${escapeHtml(ct.phone || '—')}</td>
                  <td>${ct.is_primary ? statusPill('active') : '—'}</td>
                </tr>
              `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    `;
    const btn = document.getElementById('btn-add-cust-contact');
    if (btn) {
      btn.onclick = () => {
        openModal({
          title: 'Add Contact',
          bodyHtml: `
            <div class="form-grid">
              <div class="form-field"><label class="form-label">Name *</label><input class="form-input" id="cc-name" /></div>
              <div class="form-field"><label class="form-label">Role</label><input class="form-input" id="cc-role" /></div>
              <div class="form-field"><label class="form-label">Email</label><input class="form-input" id="cc-email" /></div>
              <div class="form-field"><label class="form-label">Phone</label><input class="form-input mono" id="cc-phone" /></div>
            </div>
          `,
          footerHtml: `<button class="btn btn-secondary" id="cc-cancel">Cancel</button><button class="btn btn-primary" id="cc-save">Add</button>`,
          onMount(close) {
            document.getElementById('cc-cancel').onclick = close;
            document.getElementById('cc-save').onclick = async () => {
              try {
                await api(`/api/customers/${customerId}/contacts`, {
                  method: 'POST',
                  body: {
                    name: document.getElementById('cc-name').value,
                    role: document.getElementById('cc-role').value,
                    email: document.getElementById('cc-email').value,
                    phone: document.getElementById('cc-phone').value
                  }
                });
                showToast('Contact added');
                close();
                renderCustomerDetail(container, customerId, { navigate, can, state });
              } catch (err) {
                showToast(err.message, 'error');
              }
            };
          }
        });
      };
    }
  }
}
