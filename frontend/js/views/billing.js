import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from '../api.js';

export async function renderBilling(container, { can, state }) {
  const activeTab = state.billingTab || 'dashboard';
  const [dashRes, custRes] = await Promise.all([
    api('/api/billing/dashboard'),
    api('/api/customers')
  ]);
  const customers = custRes.customers || [];
  const { cards, lowBalanceCustomers, overLimitCustomers, recentPayments, recentInvoices } = dashRes;

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Billing & Finance</h1>
      <div class="actions-row">
        ${can('billing:payment_record') ? `<button class="btn btn-secondary" id="btn-rec-payment">+ Record Payment</button>` : ''}
        ${can('billing:cycle_run') ? `<button class="btn btn-primary" id="btn-run-cycle">Run Billing Cycle</button>` : ''}
      </div>
    </div>

    <div class="metrics-grid">
      <div class="metric-card"><div class="metric-label">Prepaid Balances</div><div class="metric-value">${cards.totalPrepaidBalance.toFixed(2)}</div></div>
      <div class="metric-card"><div class="metric-label">Postpaid Unbilled</div><div class="metric-value">${cards.totalPostpaidUnbilled.toFixed(2)}</div></div>
      <div class="metric-card"><div class="metric-label">Outstanding Invoices</div><div class="metric-value">${cards.outstandingReceivables.toFixed(2)}</div><div class="metric-sub">${cards.outstandingInvoicesCount} open</div></div>
      <div class="metric-card"><div class="metric-label">Payments This Month</div><div class="metric-value">${cards.paymentsThisMonth.toFixed(2)}</div><div class="metric-sub">Unknown segs: ${cards.unknownSegments}</div></div>
    </div>

    <div class="card">
      <div class="tabs">
        <button class="tab ${activeTab === 'dashboard' ? 'active' : ''}" data-tab="dashboard">Overview</button>
        <button class="tab ${activeTab === 'accounts' ? 'active' : ''}" data-tab="accounts">Accounts</button>
        <button class="tab ${activeTab === 'invoices' ? 'active' : ''}" data-tab="invoices">Invoices</button>
        <button class="tab ${activeTab === 'payments' ? 'active' : ''}" data-tab="payments">Payments</button>
        <button class="tab ${activeTab === 'ledger' ? 'active' : ''}" data-tab="ledger">Ledger</button>
        <button class="tab ${activeTab === 'statements' ? 'active' : ''}" data-tab="statements">Statements</button>
      </div>
      <div id="billing-tab-body"></div>
    </div>
  `;

  container.querySelectorAll('.tab').forEach((b) => {
    b.onclick = () => {
      state.billingTab = b.dataset.tab;
      renderBilling(container, { can, state });
    };
  });

  const payBtn = document.getElementById('btn-rec-payment');
  if (payBtn) {
    payBtn.onclick = () => openRecordPaymentModal({ customers, onSaved: () => renderBilling(container, { can, state }) });
  }
  const cycleBtn = document.getElementById('btn-run-cycle');
  if (cycleBtn) {
    cycleBtn.onclick = () => openRunCycleModal({ customers, onDone: () => { state.billingTab = 'invoices'; renderBilling(container, { can, state }); } });
  }

  const body = document.getElementById('billing-tab-body');

  if (activeTab === 'dashboard') {
    body.innerHTML = `
      <div class="grid-2">
        <div>
          <h3 class="section-header">Low-Balance Prepaid Customers (${lowBalanceCustomers.length})</h3>
          <div class="table-wrap"><table class="data-table">
            <thead><tr><th>Customer</th><th>Balance</th><th>Threshold</th></tr></thead>
            <tbody>
              ${
                lowBalanceCustomers.length === 0
                  ? `<tr><td colspan="3" class="empty-state">No low-balance alerts.</td></tr>`
                  : lowBalanceCustomers.map((c) => `<tr><td>${escapeHtml(c.name)}</td><td class="mono">${c.balance.toFixed(2)}</td><td class="mono">${c.low_balance_threshold.toFixed(2)}</td></tr>`).join('')
              }
            </tbody>
          </table></div>
        </div>
        <div>
          <h3 class="section-header">Over-Limit Postpaid Customers (${overLimitCustomers.length})</h3>
          <div class="table-wrap"><table class="data-table">
            <thead><tr><th>Customer</th><th>Unbilled</th><th>Credit Limit</th></tr></thead>
            <tbody>
              ${
                overLimitCustomers.length === 0
                  ? `<tr><td colspan="3" class="empty-state">No over-limit customers.</td></tr>`
                  : overLimitCustomers.map((c) => `<tr><td>${escapeHtml(c.name)}</td><td class="mono">${c.unbilled_amount.toFixed(2)}</td><td class="mono">${c.credit_limit.toFixed(2)}</td></tr>`).join('')
              }
            </tbody>
          </table></div>
        </div>
      </div>
      <div class="grid-2" style="margin-top:16px;">
        <div>
          <h3 class="section-header">Recent Payments</h3>
          <div class="table-wrap"><table class="data-table">
            <thead><tr><th>No</th><th>Customer</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>
              ${recentPayments.length === 0 ? `<tr><td colspan="4" class="empty-state">No payments yet.</td></tr>` : recentPayments.map((p) => `<tr><td class="mono">${escapeHtml(p.payment_no)}</td><td>${escapeHtml(p.customer_name)}</td><td class="mono">${p.amount.toFixed(2)}</td><td>${statusPill(p.status)}</td></tr>`).join('')}
            </tbody>
          </table></div>
        </div>
        <div>
          <h3 class="section-header">Recent Invoices</h3>
          <div class="table-wrap"><table class="data-table">
            <thead><tr><th>Invoice No</th><th>Customer</th><th>Total</th><th>Status</th></tr></thead>
            <tbody>
              ${recentInvoices.length === 0 ? `<tr><td colspan="4" class="empty-state">No invoices yet.</td></tr>` : recentInvoices.map((i) => `<tr><td class="mono">${escapeHtml(i.invoice_no)}</td><td>${escapeHtml(i.customer_name)}</td><td class="mono">${i.total.toFixed(2)}</td><td>${statusPill(i.status)}</td></tr>`).join('')}
            </tbody>
          </table></div>
        </div>
      </div>
    `;
  } else if (activeTab === 'accounts') {
    const { accounts } = await api('/api/billing/accounts');
    body.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="acc-search" placeholder="Search customer or ref..." style="width:200px;" />
          <select class="form-select" id="acc-type" style="width:130px;"><option value="">All Types</option><option value="prepaid">Prepaid</option><option value="postpaid">Postpaid</option></select>
          <select class="form-select" id="acc-status" style="width:130px;"><option value="">All Status</option><option value="active">Active</option><option value="suspended">Suspended</option></select>
          <button class="btn btn-secondary btn-sm" id="acc-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>Customer</th><th>Type</th><th>Currency</th><th>Balance</th><th>Unbilled</th><th>Credit Limit</th><th>Status</th></tr></thead>
          <tbody id="acc-tbody"></tbody>
        </table>
      </div>
    `;
    function renderAccRows() {
      const q = document.getElementById('acc-search').value.trim().toLowerCase();
      const tp = document.getElementById('acc-type').value;
      const st = document.getElementById('acc-status').value;
      const filtered = accounts.filter((a) => {
        if (tp && a.type !== tp) return false;
        if (st && a.status !== st) return false;
        if (q && !a.customer_name.toLowerCase().includes(q) && !a.customer_reference.toLowerCase().includes(q)) return false;
        return true;
      });
      document.getElementById('acc-tbody').innerHTML = filtered.length === 0
        ? `<tr><td colspan="7" class="empty-state">No accounts match filters.</td></tr>`
        : filtered.map((a) => `
          <tr>
            <td><strong>${escapeHtml(a.customer_name)}</strong> <span class="muted mono">${escapeHtml(a.customer_reference)}</span></td>
            <td>${escapeHtml(a.type)}</td>
            <td class="mono">${escapeHtml(a.currency)}</td>
            <td class="mono">${Number(a.balance).toFixed(2)}</td>
            <td class="mono">${Number(a.unbilled_amount).toFixed(2)}</td>
            <td class="mono">${Number(a.credit_limit).toFixed(2)}</td>
            <td>${statusPill(a.status)}</td>
          </tr>
        `).join('');
    }
    renderAccRows();
    ['acc-search', 'acc-type', 'acc-status'].forEach((id) => { const el = document.getElementById(id); el.oninput = renderAccRows; el.onchange = renderAccRows; });
    document.getElementById('acc-reset').onclick = () => { ['acc-search', 'acc-type', 'acc-status'].forEach((id) => { document.getElementById(id).value = ''; }); renderAccRows(); };
  } else if (activeTab === 'invoices') {
    const { invoices } = await api('/api/billing/invoices');
    body.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="inv-search" placeholder="Search invoice no or customer..." style="width:200px;" />
          <select class="form-select" id="inv-cust" style="width:170px;">
            <option value="">All Customers</option>
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="inv-status" style="width:135px;">
            <option value="">All Statuses</option>
            <option value="draft">Draft</option><option value="approved">Approved</option><option value="issued">Issued</option><option value="part_paid">Part Paid</option><option value="paid">Paid</option><option value="void">Void</option>
          </select>
          <button class="btn btn-secondary btn-sm" id="inv-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>Invoice No</th><th>Customer</th><th>Period</th><th>Subtotal</th><th>Tax</th><th>Total</th><th>Paid</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody id="inv-tbody"></tbody>
        </table>
      </div>
    `;
    function renderInvRows() {
      const q = document.getElementById('inv-search').value.trim().toLowerCase();
      const cid = document.getElementById('inv-cust').value;
      const st = document.getElementById('inv-status').value;
      const filtered = invoices.filter((i) => {
        if (cid && String(i.customer_id) !== cid) return false;
        if (st && i.status !== st) return false;
        if (q && !i.invoice_no.toLowerCase().includes(q) && !i.customer_name.toLowerCase().includes(q)) return false;
        return true;
      });
      const tbody = document.getElementById('inv-tbody');
      tbody.innerHTML = filtered.length === 0
        ? `<tr><td colspan="9" class="empty-state">No invoices match filters.</td></tr>`
        : filtered.map((inv) => `
          <tr>
            <td class="mono"><strong>${escapeHtml(inv.invoice_no)}</strong></td>
            <td>${escapeHtml(inv.customer_name)}</td>
            <td class="mono">${escapeHtml(inv.period_start)} → ${escapeHtml(inv.period_end)}</td>
            <td class="mono">${inv.subtotal.toFixed(2)}</td>
            <td class="mono">${inv.tax_amount.toFixed(2)}</td>
            <td class="mono"><strong>${inv.total.toFixed(2)}</strong></td>
            <td class="mono">${inv.paid_amount.toFixed(2)}</td>
            <td>${statusPill(inv.status)}</td>
            <td>
              <div class="actions-row">
                ${inv.status === 'draft' && can('billing:invoice_approve') ? `<button class="btn btn-secondary btn-sm" data-inv-act="approve" data-id="${inv.id}">Approve</button>` : ''}
                ${inv.status === 'approved' && can('billing:invoice_issue') ? `<button class="btn btn-primary btn-sm" data-inv-act="issue" data-id="${inv.id}">Issue</button>` : ''}
                ${!['void', 'paid'].includes(inv.status) && can('billing:invoice_void') ? `<button class="btn btn-danger btn-sm" data-inv-void="${inv.id}">Void</button>` : ''}
              </div>
            </td>
          </tr>
        `).join('');
      tbody.querySelectorAll('button[data-inv-act]').forEach((btn) => {
        btn.onclick = async () => {
          try {
            await api(`/api/billing/invoices/${btn.dataset.id}/${btn.dataset.invAct}`, { method: 'POST', body: {} });
            showToast(`Invoice ${btn.dataset.invAct}d`);
            renderBilling(container, { can, state });
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      });
      tbody.querySelectorAll('button[data-inv-void]').forEach((btn) => {
        btn.onclick = async () => {
          const reason = window.prompt('Void reason:');
          if (!reason) return;
          try {
            await api(`/api/billing/invoices/${btn.dataset.invVoid}/void`, { method: 'POST', body: { reason } });
            showToast('Invoice voided');
            renderBilling(container, { can, state });
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      });
    }
    renderInvRows();
    ['inv-search', 'inv-cust', 'inv-status'].forEach((id) => { const el = document.getElementById(id); el.oninput = renderInvRows; el.onchange = renderInvRows; });
    document.getElementById('inv-reset').onclick = () => { ['inv-search', 'inv-cust', 'inv-status'].forEach((id) => { document.getElementById(id).value = ''; }); renderInvRows(); };
  } else if (activeTab === 'payments') {
    const { payments } = await api('/api/billing/payments');
    body.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="pay-search" placeholder="Search payment no, ref, customer..." style="width:210px;" />
          <select class="form-select" id="pay-cust" style="width:170px;">
            <option value="">All Customers</option>
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="pay-method" style="width:140px;">
            <option value="">All Methods</option>
            <option>Bank transfer</option><option>Cheque</option><option>Cash</option><option>Other</option>
          </select>
          <select class="form-select" id="pay-status" style="width:130px;">
            <option value="">All Status</option><option value="pending">Pending</option><option value="approved">Approved</option>
          </select>
          <button class="btn btn-secondary btn-sm" id="pay-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>Payment No</th><th>Date</th><th>Customer</th><th>Amount</th><th>Method</th><th>Type</th><th>Invoice</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody id="pay-tbody"></tbody>
        </table>
      </div>
    `;
    function renderPayRows() {
      const q = document.getElementById('pay-search').value.trim().toLowerCase();
      const cid = document.getElementById('pay-cust').value;
      const mth = document.getElementById('pay-method').value;
      const st = document.getElementById('pay-status').value;
      const filtered = payments.filter((p) => {
        if (cid && String(p.customer_id) !== cid) return false;
        if (mth && p.method !== mth) return false;
        if (st && p.status !== st) return false;
        if (q && !`${p.payment_no} ${p.reference || ''} ${p.customer_name}`.toLowerCase().includes(q)) return false;
        return true;
      });
      const tbody = document.getElementById('pay-tbody');
      tbody.innerHTML = filtered.length === 0
        ? `<tr><td colspan="9" class="empty-state">No payments match filters.</td></tr>`
        : filtered.map((p) => `
          <tr>
            <td class="mono">${escapeHtml(p.payment_no)}</td>
            <td class="muted">${fmtDate(p.paid_at)}</td>
            <td>${escapeHtml(p.customer_name)}</td>
            <td class="mono"><strong>${p.amount.toFixed(2)}</strong></td>
            <td>${escapeHtml(p.method)}</td>
            <td>${escapeHtml(p.applied_type.replace('_', ' '))}</td>
            <td class="mono">${escapeHtml(p.invoice_no || '—')}</td>
            <td>${statusPill(p.status)}</td>
            <td>
              ${p.status === 'pending' && can('billing:payment_approve') ? `<button class="btn btn-primary btn-sm" data-pay-approve="${p.id}">Approve</button>` : ''}
            </td>
          </tr>
        `).join('');
      tbody.querySelectorAll('button[data-pay-approve]').forEach((btn) => {
        btn.onclick = async () => {
          try {
            await api(`/api/billing/payments/${btn.dataset.payApprove}/approve`, { method: 'POST', body: {} });
            showToast('Payment approved');
            renderBilling(container, { can, state });
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      });
    }
    renderPayRows();
    ['pay-search', 'pay-cust', 'pay-method', 'pay-status'].forEach((id) => { const el = document.getElementById(id); el.oninput = renderPayRows; el.onchange = renderPayRows; });
    document.getElementById('pay-reset').onclick = () => { ['pay-search', 'pay-cust', 'pay-method', 'pay-status'].forEach((id) => { document.getElementById(id).value = ''; }); renderPayRows(); };
  } else if (activeTab === 'ledger') {
    const { entries } = await api('/api/billing/ledger');
    body.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="led-search" placeholder="Search entry ID, ref, reason..." style="width:200px;" />
          <select class="form-select" id="led-cust" style="width:170px;">
            <option value="">All Customers</option>
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="led-type" style="width:155px;">
            <option value="">All Types</option>
            <option value="purchase">Purchase</option><option value="reservation">Reservation</option><option value="release">Release</option><option value="delivery_deduction">Delivery Deduction</option><option value="invoice_issue">Invoice Issue</option><option value="payment">Payment</option><option value="adjustment">Adjustment</option>
          </select>
          <button class="btn btn-secondary btn-sm" id="led-reset">Reset</button>
        </div>
        <a class="btn btn-secondary btn-sm" href="/api/billing/ledger?format=csv">Export CSV</a>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>Entry ID</th><th>Date</th><th>Customer</th><th>Type</th><th>Amount</th><th>Balance After</th><th>Reference</th><th>Reason</th></tr></thead>
          <tbody id="led-tbody"></tbody>
        </table>
      </div>
    `;
    function renderLedRows() {
      const q = document.getElementById('led-search').value.trim().toLowerCase();
      const cid = document.getElementById('led-cust').value;
      const tp = document.getElementById('led-type').value;
      const filtered = entries.filter((e) => {
        if (cid && String(e.customer_id) !== cid) return false;
        if (tp && e.type !== tp) return false;
        if (q && !`${e.entry_code} ${e.reference_id || ''} ${e.reason || ''} ${e.customer_name}`.toLowerCase().includes(q)) return false;
        return true;
      });
      document.getElementById('led-tbody').innerHTML = filtered.length === 0
        ? `<tr><td colspan="8" class="empty-state">No ledger entries match filters.</td></tr>`
        : filtered.map((e) => `
          <tr>
            <td class="mono">${escapeHtml(e.entry_code)}</td>
            <td class="muted">${fmtDate(e.created_at)}</td>
            <td>${escapeHtml(e.customer_name)}</td>
            <td>${escapeHtml(e.type)}</td>
            <td class="mono" style="color:${e.amount >= 0 ? 'var(--success)' : 'var(--danger)'};">${e.amount >= 0 ? '+' : ''}${Number(e.amount).toFixed(2)}</td>
            <td class="mono">${Number(e.balance_after).toFixed(2)}</td>
            <td class="mono">${escapeHtml(e.reference_id || '—')}</td>
            <td>${escapeHtml(e.reason || '—')}</td>
          </tr>
        `).join('');
    }
    renderLedRows();
    ['led-search', 'led-cust', 'led-type'].forEach((id) => { const el = document.getElementById(id); el.oninput = renderLedRows; el.onchange = renderLedRows; });
    document.getElementById('led-reset').onclick = () => { ['led-search', 'led-cust', 'led-type'].forEach((id) => { document.getElementById(id).value = ''; }); renderLedRows(); };
  } else if (activeTab === 'statements') {
    const today = new Date().toISOString().slice(0, 10);
    const monthStart = today.slice(0, 8) + '01';
    body.innerHTML = `
      <form id="stmt-form" class="toolbar">
        <div class="toolbar-left">
          <select class="form-select" name="customerId" style="width:220px;">
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <input class="form-input mono" type="date" name="periodStart" value="${monthStart}" />
          <input class="form-input mono" type="date" name="periodEnd" value="${today}" />
          <button class="btn btn-primary" type="submit">Generate Statement</button>
        </div>
        <a class="btn btn-secondary btn-sm" id="stmt-csv-link" href="#">Export CSV</a>
      </form>
      <div id="stmt-result" class="muted">Select customer and period, then click Generate Statement.</div>
    `;
    document.getElementById('stmt-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const q = `customerId=${fd.get('customerId')}&periodStart=${fd.get('periodStart')}&periodEnd=${fd.get('periodEnd')}`;
      document.getElementById('stmt-csv-link').href = `/api/billing/statements?${q}&format=csv`;
      const { statement: st } = await api(`/api/billing/statements?${q}`);
      document.getElementById('stmt-result').innerHTML = `
        <div class="metrics-grid" style="margin:12px 0;">
          <div class="metric-card"><div class="metric-label">Opening Balance</div><div class="metric-value">${st.openingBalance.toFixed(2)}</div></div>
          <div class="metric-card"><div class="metric-label">Purchases / Payments</div><div class="metric-value">${(st.totalPurchases + st.totalPayments).toFixed(2)}</div></div>
          <div class="metric-card"><div class="metric-label">Delivered Segments</div><div class="metric-value">${st.deliveredSegments}</div><div class="metric-sub">Billed: ${st.deliveredAmount.toFixed(2)}</div></div>
          <div class="metric-card"><div class="metric-label">Closing Balance</div><div class="metric-value">${st.closingBalance.toFixed(2)}</div></div>
        </div>
      `;
    };
  }
}

function openRecordPaymentModal({ customers, onSaved }) {
  openModal({
    title: 'Record Payment',
    bodyHtml: `
      <form id="rec-pay-form" class="form-grid">
        <div class="form-field full">
          <label class="form-label">Customer *</label>
          <select class="form-select" name="customerId">
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.billing_type)})</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Amount *</label>
          <input class="form-input mono" name="amount" type="number" step="0.01" required value="500" />
        </div>
        <div class="form-field">
          <label class="form-label">Method</label>
          <select class="form-select" name="method">
            <option>Bank transfer</option>
            <option>Cheque</option>
            <option>Cash</option>
            <option>Other</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Applied To</label>
          <select class="form-select" name="appliedType">
            <option value="credit_purchase">Prepaid Credit Purchase</option>
            <option value="invoice_payment">Postpaid Invoice Payment</option>
            <option value="unapplied">Unapplied Credit</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Invoice ID (if Invoice Payment)</label>
          <input class="form-input mono" name="appliedInvoiceId" placeholder="Optional ID" />
        </div>
        <div class="form-field full">
          <label class="form-label">Bank Reference / Receipt No</label>
          <input class="form-input" name="reference" placeholder="TXN-..." />
        </div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="pay-cancel">Cancel</button><button class="btn btn-primary" id="pay-save">Record Payment</button>`,
    onMount(close) {
      document.getElementById('pay-cancel').onclick = close;
      document.getElementById('pay-save').onclick = async () => {
        const fd = new FormData(document.getElementById('rec-pay-form'));
        try {
          await api('/api/billing/payments', {
            method: 'POST',
            body: {
              customerId: Number(fd.get('customerId')),
              amount: Number(fd.get('amount')),
              method: fd.get('method'),
              appliedType: fd.get('appliedType'),
              appliedInvoiceId: fd.get('appliedInvoiceId') ? Number(fd.get('appliedInvoiceId')) : null,
              reference: fd.get('reference')
            }
          });
          showToast('Payment recorded (pending Finance Approver)');
          close();
          if (onSaved) onSaved();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  });
}

function openRunCycleModal({ customers, onDone }) {
  const today = new Date().toISOString().slice(0, 10);
  const start = today.slice(0, 8) + '01';
  openModal({
    title: 'Run Postpaid Billing Cycle',
    bodyHtml: `
      <form id="cycle-form" class="form-grid">
        <div class="form-field">
          <label class="form-label">Period Start</label>
          <input class="form-input mono" name="periodStart" type="date" value="${start}" required />
        </div>
        <div class="form-field">
          <label class="form-label">Period End</label>
          <input class="form-input mono" name="periodEnd" type="date" value="${today}" required />
        </div>
        <div class="form-field full">
          <label class="form-label">Customer (optional)</label>
          <select class="form-select" name="customerId">
            <option value="">All postpaid customers</option>
            ${customers.filter((c) => c.billing_type === 'postpaid').map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="cy-cancel">Cancel</button><button class="btn btn-primary" id="cy-run">Generate Draft Invoices</button>`,
    onMount(close) {
      document.getElementById('cy-cancel').onclick = close;
      document.getElementById('cy-run').onclick = async () => {
        const fd = new FormData(document.getElementById('cycle-form'));
        try {
          const res = await api('/api/billing/billing-cycle/run', {
            method: 'POST',
            body: {
              periodStart: fd.get('periodStart'),
              periodEnd: fd.get('periodEnd'),
              customerId: fd.get('customerId') ? Number(fd.get('customerId')) : null
            }
          });
          showToast(`Generated ${res.count} draft invoice(s)`);
          close();
          if (onDone) onDone();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  });
}
