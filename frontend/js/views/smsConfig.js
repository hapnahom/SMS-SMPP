import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from '../api.js';
import { icon } from '../icons.js';

export async function renderSmsConfig(container, { can, state }) {
  const [appsRes, routesRes, settingsRes, custRes, compRes, sidRes] = await Promise.all([
    api('/api/applications'),
    can('settings:read') ? api('/api/smpp-routes') : Promise.resolve({ routes: [] }),
    can('settings:read') ? api('/api/settings') : Promise.resolve({ settings: {} }),
    api('/api/customers'),
    api('/api/companies'),
    api('/api/sender-ids')
  ]);

  const apps = appsRes.applications || [];
  const routes = routesRes.routes || [];
  const settings = settingsRes.settings || {};
  const customers = custRes.customers || [];
  const companies = compRes.companies || [];
  const senderIds = sidRes.senderIds || [];
  const activeTab = state.smsConfigTab || 'apps';

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">SMS Configuration</h1>
        <div class="page-subtitle">API applications and their test and live keys, SMPP routes, message defaults, and the customer test SMS mode.</div>
      </div>
      <div class="actions-row">
        ${can('settings:integration') ? `<button class="btn btn-secondary" id="btn-new-route">${icon('plus', 15)}Add SMPP route</button>` : ''}
        ${can('application:write') ? `<button class="btn btn-primary" id="btn-new-app">${icon('plus', 15)}New API application</button>` : ''}
      </div>
    </div>

    <div class="card">
      <div class="tabs">
        <button class="tab ${activeTab === 'apps' ? 'active' : ''}" data-tab="apps">Applications & API Keys (${apps.length})</button>
        <button class="tab ${activeTab === 'smpp' ? 'active' : ''}" data-tab="smpp">SMPP Gateway Routes (${routes.length})</button>
        <button class="tab ${activeTab === 'defaults' ? 'active' : ''}" data-tab="defaults">SMS Structure & Defaults</button>
        ${can('settings:read') ? `<button class="tab ${activeTab === 'test_mode' ? 'active' : ''}" data-tab="test_mode">Test SMS Mode</button>` : ''}
      </div>
      <div id="sms-config-body"></div>
    </div>
  `;

  container.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => {
      state.smsConfigTab = btn.dataset.tab;
      renderSmsConfig(container, { can, state });
    };
  });

  const newAppBtn = document.getElementById('btn-new-app');
  if (newAppBtn) {
    newAppBtn.onclick = () => openNewAppModal({ customers, companies, senderIds, categories: (settings.message || {}).categories, onSaved: () => renderSmsConfig(container, { can, state }) });
  }
  const newRouteBtn = document.getElementById('btn-new-route');
  if (newRouteBtn) {
    newRouteBtn.onclick = () => openRouteModal({ onSaved: () => renderSmsConfig(container, { can, state }) });
  }

  const body = document.getElementById('sms-config-body');

  if (activeTab === 'apps') {
    body.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="app-f-search" placeholder="Search app or company..." style="width:200px;" />
          <select class="form-select" id="app-f-cust" style="width:180px;">
            <option value="">All Companies</option>
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
          <select class="form-select" id="app-f-status" style="width:130px;">
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="draft">Draft</option>
            <option value="suspended">Suspended</option>
            <option value="terminated">Terminated</option>
          </select>
          <select class="form-select" id="app-f-cat" style="width:140px;">
            <option value="">All Categories</option>
            ${(Array.isArray((settings.message || {}).categories) ? settings.message.categories : ['OTP', 'Transactional', 'Alert', 'Marketing']).map((c) => `<option>${escapeHtml(c)}</option>`).join('')}
          </select>
          <select class="form-select" id="app-f-mode" style="width:150px;">
            <option value="">All keys</option>
            <option value="sandbox">Has test key</option>
            <option value="live">Has live key</option>
          </select>
          <button class="btn btn-secondary btn-sm" id="app-f-reset">Reset</button>
        </div>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead>
            <tr>
              <th>Application</th>
              <th>Parent Company</th>
              <th>API Key</th>
              <th>Allowed Senders</th>
              <th>Daily Limit</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="apps-tbody"></tbody>
        </table>
      </div>
    `;

    function renderAppRows() {
      const q = document.getElementById('app-f-search').value.trim().toLowerCase();
      const cid = document.getElementById('app-f-cust').value;
      const st = document.getElementById('app-f-status').value;
      const cat = document.getElementById('app-f-cat').value;
      const mode = document.getElementById('app-f-mode').value;
      const filtered = apps.filter((a) => {
        if (cid && String(a.customer_id) !== cid) return false;
        if (st && a.status !== st) return false;
        if (cat && a.default_category !== cat) return false;
        if (mode === 'sandbox' && !a.test_api_key) return false;
        if (mode === 'live' && !a.live_api_key) return false;
        if (q && !a.name.toLowerCase().includes(q) && !a.customer_name.toLowerCase().includes(q) && !(a.parent_company_name || '').toLowerCase().includes(q)) return false;
        return true;
      });
      const tbody = document.getElementById('apps-tbody');
      if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No applications match your filters.</td></tr>`;
        return;
      }
      tbody.innerHTML = filtered
        .map(
          (a) => `
          <tr>
            <td><strong>${escapeHtml(a.name)}</strong><div class="muted">${escapeHtml(a.type)} · ${escapeHtml(a.default_category)}</div></td>
            <td><strong>${escapeHtml(a.parent_company_name || a.customer_name)}</strong><div class="muted">${escapeHtml(a.company_name || a.customer_name)}</div></td>
            <td>
              <div style="display:flex;flex-direction:column;gap:4px;">
                <div class="row" style="gap:6px;flex-wrap:nowrap;"><span class="tag tag-test">TEST</span><span class="mono" style="font-size:12px;">${a.test_api_key ? escapeHtml(a.test_api_key.slice(0, 20)) + '…' : '<span class="muted">none</span>'}</span></div>
                <div class="row" style="gap:6px;flex-wrap:nowrap;"><span class="tag tag-live">LIVE</span><span class="mono" style="font-size:12px;">${a.live_api_key ? escapeHtml(a.live_api_key.slice(0, 20)) + '…' : '<span class="muted">none</span>'}</span></div>
              </div>
            </td>
            <td class="mono">${a.sender_ids_count}</td>
            <td class="mono">${a.daily_limit === 0 ? 'Unlimited' : a.daily_limit}</td>
            <td>${statusPill(a.status)}</td>
            <td>
              <div class="actions-row">
                <button class="btn btn-secondary btn-sm" data-manage-app="${a.id}">Manage keys & senders</button>
              </div>
            </td>
          </tr>
        `
        )
        .join('');
      tbody.querySelectorAll('button[data-manage-app]').forEach((b) => {
        b.onclick = () => openManageAppModal(Number(b.dataset.manageApp), { can, onSaved: () => renderSmsConfig(container, { can, state }) });
      });
    }
    renderAppRows();
    ['app-f-search', 'app-f-cust', 'app-f-status', 'app-f-cat', 'app-f-mode'].forEach((id) => {
      const el = document.getElementById(id);
      el.oninput = renderAppRows;
      el.onchange = renderAppRows;
    });
    document.getElementById('app-f-reset').onclick = () => {
      ['app-f-search', 'app-f-cust', 'app-f-status', 'app-f-cat', 'app-f-mode'].forEach((id) => {
        document.getElementById(id).value = '';
      });
      renderAppRows();
    };
  } else if (activeTab === 'smpp') {
    body.innerHTML = `
      <div class="muted" style="margin-bottom:12px;">
        Configure upstream SMPP carrier connections. If no route is bound, test/sandbox applications simulate delivery locally.
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead>
            <tr><th>Route Name</th><th>Host : Port</th><th>System ID</th><th>Bind Type</th><th>Throughput</th><th>State</th><th>Actions</th></tr>
          </thead>
          <tbody>
            ${
              routes.length === 0
                ? `<tr><td colspan="7" class="empty-state">No SMPP routes configured yet. Click "+ Add SMPP Route" to connect an SMSC.</td></tr>`
                : routes
                    .map(
                      (r) => `
                <tr>
                  <td><strong>${escapeHtml(r.name)}</strong></td>
                  <td class="mono">${escapeHtml(r.host)}:${r.port}</td>
                  <td class="mono">${escapeHtml(r.system_id || '—')}</td>
                  <td>${escapeHtml(r.bind_type)}</td>
                  <td class="mono">${r.throughput}/s</td>
                  <td><span class="dot ${r.liveBound ? 'dot-green' : r.enabled ? 'dot-amber' : 'dot-red'}"></span>${statusPill(r.liveBound ? 'bound' : r.status)}</td>
                  <td>
                    <div class="actions-row">
                      ${can('settings:integration') ? `<button class="btn btn-secondary btn-sm" data-edit-route="${r.id}">Edit</button>` : ''}
                      ${can('settings:integration') ? `<button class="btn btn-danger btn-sm" data-del-route="${r.id}">Remove</button>` : ''}
                    </div>
                  </td>
                </tr>
              `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    `;

    body.querySelectorAll('button[data-edit-route]').forEach((b) => {
      const route = routes.find((r) => r.id === Number(b.dataset.editRoute));
      b.onclick = () => openRouteModal({ route, onSaved: () => renderSmsConfig(container, { can, state }) });
    });
    body.querySelectorAll('button[data-del-route]').forEach((b) => {
      b.onclick = async () => {
        if (!window.confirm('Delete this SMPP route?')) return;
        await api(`/api/smpp-routes/${b.dataset.delRoute}`, { method: 'DELETE' });
        showToast('Route deleted');
        renderSmsConfig(container, { can, state });
      };
    });
  } else if (activeTab === 'test_mode') {
    renderTestModeSettings(body, { can, settings, container, state });
  } else {
    const pricing = settings.pricing || {};
    const msg = settings.message || {};
    const cur = settings.currency_tax || {};
    const billing = settings.billing || {};
    const categoriesStr = Array.isArray(msg.categories) ? msg.categories.join(', ') : 'OTP, Transactional, Alert, Marketing';

    body.innerHTML = `
      <div class="grid-2">
        <form id="defaults-form" class="form-grid">
          <div class="form-field full">
            <h3 class="section-header" style="margin:0;">SMS Structure Settings</h3>
            <div class="muted">Configure encoding, segment length rules, header/footer template, and batch limits.</div>
          </div>
          <div class="form-field">
            <label class="form-label">Encoding Mode</label>
            <select class="form-select" name="encodingMode">
              <option value="auto" ${(msg.encodingMode || 'auto') === 'auto' ? 'selected' : ''}>Auto (GSM-7 or UCS-2)</option>
              <option value="gsm7" ${msg.encodingMode === 'gsm7' ? 'selected' : ''}>GSM-7 Standard</option>
              <option value="ucs2" ${msg.encodingMode === 'ucs2' ? 'selected' : ''}>UCS-2 Unicode</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label">Message Categories (comma-separated)</label>
            <input class="form-input" name="categories" value="${escapeHtml(categoriesStr)}" />
          </div>
          <div class="form-field">
            <label class="form-label">GSM-7 Single / Concat Limit</label>
            <div style="display:flex;gap:8px;">
              <input class="form-input mono" name="gsm7SingleLimit" type="number" value="${msg.gsm7SingleLimit ?? 160}" title="Single SMS limit" />
              <input class="form-input mono" name="gsm7ConcatLimit" type="number" value="${msg.gsm7ConcatLimit ?? 153}" title="Concat part limit" />
            </div>
          </div>
          <div class="form-field">
            <label class="form-label">UCS-2 Single / Concat Limit</label>
            <div style="display:flex;gap:8px;">
              <input class="form-input mono" name="ucs2SingleLimit" type="number" value="${msg.ucs2SingleLimit ?? 70}" title="Single UCS-2 limit" />
              <input class="form-input mono" name="ucs2ConcatLimit" type="number" value="${msg.ucs2ConcatLimit ?? 67}" title="Concat UCS-2 limit" />
            </div>
          </div>
          <div class="form-field">
            <label class="form-label">Optional Default Prefix</label>
            <input class="form-input" name="defaultPrefix" placeholder="e.g. [HORIZON]" value="${escapeHtml(msg.defaultPrefix || '')}" />
          </div>
          <div class="form-field">
            <label class="form-label">Optional Default Footer</label>
            <input class="form-input" name="defaultFooter" placeholder="e.g. Reply STOP to opt out" value="${escapeHtml(msg.defaultFooter || '')}" />
          </div>
          <div class="form-field">
            <label class="form-label">Max Recipients per Request</label>
            <input class="form-input mono" name="maxRecipientsPerRequest" type="number" value="${msg.maxRecipientsPerRequest ?? 1000}" />
          </div>
          <div class="form-field">
            <label class="form-label">Retry Limit / DLR Window (hrs)</label>
            <div style="display:flex;gap:8px;">
              <input class="form-input mono" name="retryLimit" type="number" min="0" max="10" value="${msg.retryLimit ?? 2}" title="Max auto/manual resend attempts" />
              <input class="form-input mono" name="dlrWindowHours" type="number" min="1" value="${billing.dlrWindowHours ?? 24}" title="DLR expiry window in hours" />
            </div>
          </div>
          <div class="form-field full" style="border-top:1px solid var(--border);padding-top:12px;margin-top:4px;">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;">
              <input type="checkbox" name="autoResendEnabled" ${msg.autoResendEnabled !== false ? 'checked' : ''} />
              <span>Enable Auto-Resend for Pending & Not-Delivered Messages (Standard Time)</span>
            </label>
            <div class="form-help">Automatically re-queues messages stuck in pending (submitted/queued/unknown) or failed after standard time elapses.</div>
          </div>
          <div class="form-field">
            <label class="form-label">Pending Timeout before Resend (minutes)</label>
            <input class="form-input mono" name="pendingResendMinutes" type="number" min="1" value="${msg.pendingResendMinutes ?? 5}" />
          </div>
          <div class="form-field">
            <label class="form-label">Not-Delivered Delay / Sweep Interval (sec)</label>
            <div style="display:flex;gap:8px;">
              <input class="form-input mono" name="failedResendDelaySeconds" type="number" min="5" value="${msg.failedResendDelaySeconds ?? msg.retryBackoffSeconds ?? 60}" title="Seconds after failure before auto-resend" />
              <input class="form-input mono" name="autoResendIntervalSeconds" type="number" min="15" value="${msg.autoResendIntervalSeconds ?? 60}" title="Scheduler sweep interval in seconds" />
            </div>
          </div>
          <div class="form-field">
            <label class="form-label">Default Rate per Segment</label>
            <input class="form-input mono" name="defaultRatePerSegment" type="number" step="0.01" value="${pricing.defaultRatePerSegment ?? 0.45}" />
          </div>
          <div class="form-field">
            <label class="form-label">Currency</label>
            <input class="form-input mono" name="currency" value="${escapeHtml(cur.currency || 'ETB')}" />
          </div>
          <div class="form-field full">
            <button class="btn btn-primary" type="submit" style="width:fit-content;" ${can('settings:message') ? '' : 'disabled'}>Save SMS Structure & Defaults</button>
          </div>
        </form>

        <div style="display:flex;flex-direction:column;gap:12px;">
          <h3 class="section-header" style="margin:0;">Live SMS Structure Inspector</h3>
          <div class="muted">Test how your SMS text is encoded and segmented before sending.</div>
          <textarea class="form-textarea" id="struct-test-text" rows="5">Dear Customer, your verification code from HORIZON is 482910. Valid for 5 minutes.</textarea>
          <div class="code-box" id="struct-test-result">Analyzing...</div>
        </div>
      </div>
    `;

    const structInput = document.getElementById('struct-test-text');
    const structOut = document.getElementById('struct-test-result');
    async function analyzeStructure() {
      try {
        const info = await api('/api/sms/preview-segments', { method: 'POST', body: { text: structInput.value } });
        structOut.innerHTML = [
          `Encoding : ${info.encoding.toUpperCase()}`,
          `Units    : ${info.units}`,
          `Segments : ${info.segments}`,
          ...info.parts.map((p, idx) => `Part ${idx + 1}   : ${escapeHtml(p)}`)
        ].join('<br/>');
      } catch (_) {}
    }
    analyzeStructure();
    structInput.oninput = analyzeStructure;

    document.getElementById('defaults-form').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const cats = String(fd.get('categories') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        await api('/api/settings/pricing', {
          method: 'PUT',
          body: { defaultRatePerSegment: Number(fd.get('defaultRatePerSegment')) }
        });
        await api('/api/settings/currency_tax', {
          method: 'PUT',
          body: { currency: fd.get('currency') }
        });
        await api('/api/settings/billing', {
          method: 'PUT',
          body: { dlrWindowHours: Number(fd.get('dlrWindowHours')) }
        });
        await api('/api/settings/message', {
          method: 'PUT',
          body: {
            encodingMode: fd.get('encodingMode'),
            categories: cats,
            gsm7SingleLimit: Number(fd.get('gsm7SingleLimit')),
            gsm7ConcatLimit: Number(fd.get('gsm7ConcatLimit')),
            ucs2SingleLimit: Number(fd.get('ucs2SingleLimit')),
            ucs2ConcatLimit: Number(fd.get('ucs2ConcatLimit')),
            defaultPrefix: fd.get('defaultPrefix'),
            defaultFooter: fd.get('defaultFooter'),
            maxRecipientsPerRequest: Number(fd.get('maxRecipientsPerRequest')),
            retryLimit: Number(fd.get('retryLimit')),
            autoResendEnabled: Boolean(fd.get('autoResendEnabled')),
            pendingResendMinutes: Number(fd.get('pendingResendMinutes')),
            failedResendDelaySeconds: Number(fd.get('failedResendDelaySeconds')),
            retryBackoffSeconds: Number(fd.get('failedResendDelaySeconds')),
            autoResendIntervalSeconds: Number(fd.get('autoResendIntervalSeconds'))
          }
        });
        showToast('SMS structure & auto-resend policy saved');
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }
}

function renderTestModeSettings(body, { can, settings, container, state }) {
  const t = settings.test_mode || {};
  const editable = can('settings:message');
  const sel = (name, opts, val) => `<select class="form-select" name="${name}" ${editable ? '' : 'disabled'}>${opts.map(([v, l]) => `<option value="${v}" ${String(val) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const chk = (name, val, label) => `<label class="checkbox-row"><input type="checkbox" name="${name}" ${val !== false ? 'checked' : ''} ${editable ? '' : 'disabled'} />${label}</label>`;

  body.innerHTML = `
    <div class="grid-2-1">
      <form id="tm-form" class="form-grid">
        <div class="form-field full">
          <div class="callout callout-test">${icon('flask', 18)}<div><div class="callout-title">Test SMS mode</div>Customers can send free test SMS from the portal or with a test API key (<span class="mono">ak_test_…</span>) before they get a live key. Test SMS carry a label and have amounts, numbers and currencies masked so recipients never mistake them for a real transaction. They are never billed.</div></div>
        </div>
        <div class="form-section-title">General</div>
        <div class="form-field full">${chk('enabled', t.enabled, '<strong>Enable test SMS mode</strong> for all customers')}</div>
        <div class="form-field full">${chk('requireTestBeforeLive', t.requireTestBeforeLive, 'Require at least one delivered test SMS before a customer can create a live key or send live SMS from the portal')}</div>
        <div class="form-field">
          <label class="form-label">Delivery of test SMS</label>
          ${sel('deliveryMode', [['live_masked', 'Deliver to handset (masked)'], ['sandbox', 'Simulate only (no handset)']], t.deliveryMode || 'live_masked')}
        </div>
        <div class="form-field">
          <label class="form-label">Max recipients per test</label>
          <input class="form-input mono" name="maxRecipientsPerRequest" type="number" min="1" value="${Number(t.maxRecipientsPerRequest || 5)}" ${editable ? '' : 'disabled'} />
        </div>
        <div class="form-field">
          <label class="form-label">Daily test SMS per customer (0 = unlimited)</label>
          <input class="form-input mono" name="dailyLimitPerCustomer" type="number" min="0" value="${Number(t.dailyLimitPerCustomer ?? 50)}" ${editable ? '' : 'disabled'} />
        </div>
        <div class="form-section-title">Label</div>
        <div class="form-field">
          <label class="form-label">Label text</label>
          <input class="form-input" name="label" value="${escapeHtml(t.label || 'TEST SMS - NOT A REAL TRANSACTION')}" ${editable ? '' : 'disabled'} />
          <div class="form-help">Shown in square brackets, e.g. [TEST SMS - NOT A REAL TRANSACTION].</div>
        </div>
        <div class="form-field">
          <label class="form-label">Label position</label>
          ${sel('labelPosition', [['prefix', 'Start of message'], ['suffix', 'End of message'], ['both', 'Start and end']], t.labelPosition || 'prefix')}
        </div>
        <div class="form-section-title">Masking</div>
        <div class="form-field">
          <label class="form-label">Mask character</label>
          ${sel('maskChar', [['*', 'Asterisk  ( ** )'], ['#', 'Hash  ( ## )'], ['X', 'Letter X  ( XX )']], t.maskChar || '*')}
        </div>
        <div class="form-field">
          <label class="form-label">Mask style</label>
          ${sel('maskStyle', [['fixed', 'Fixed: every value becomes **'], ['per_digit', 'Per digit: 1,250.00 becomes *,***.**']], t.maskStyle || 'fixed')}
        </div>
        <div class="form-field">
          <label class="form-label">Fixed mask length</label>
          <input class="form-input mono" name="fixedMaskLength" type="number" min="2" max="8" value="${Number(t.fixedMaskLength || 2)}" ${editable ? '' : 'disabled'} />
        </div>
        <div class="form-field" style="justify-content:flex-end;gap:8px;">
          ${chk('maskCurrency', t.maskCurrency, 'Mask money amounts and currencies')}
          ${chk('maskNumbers', t.maskNumbers, 'Mask all other numbers (dates, references, OTPs)')}
        </div>
        <div class="form-field full">
          <label class="form-label">Currency words and symbols to mask</label>
          <input class="form-input mono" name="currencyTokens" value="${escapeHtml((t.currencyTokens || ['ETB', 'Birr', 'Br', 'USD', 'EUR', 'GBP', '$', '€', '£']).join(', '))}" ${editable ? '' : 'disabled'} />
          <div class="form-help">Comma-separated. Words match whole words only, so "Br" does not affect "Bread".</div>
        </div>
        ${editable ? `<div class="form-field full"><button class="btn btn-primary" type="submit" style="width:fit-content;">Save test SMS settings</button></div>` : ''}
      </form>
      <div class="stack">
        <div class="card" style="box-shadow:none;">
          <div class="section-header">Live preview</div>
          <textarea class="form-textarea" id="tm-sample" rows="4">Dear customer, ETB 1,250.00 was credited on 14/12. Balance: 8,400 Birr. OTP 482913.</textarea>
          <div class="phone" style="margin-top:14px;"><div class="phone-screen">
            <div class="phone-sender">SENDER</div>
            <div class="sms-bubble" id="tm-preview">…</div>
            <div class="sms-meta" id="tm-meta"></div>
          </div></div>
        </div>
      </div>
    </div>
  `;

  const form = document.getElementById('tm-form');
  const readForm = () => {
    const fd = new FormData(form);
    return {
      enabled: form.enabled.checked,
      requireTestBeforeLive: form.requireTestBeforeLive.checked,
      deliveryMode: fd.get('deliveryMode') || t.deliveryMode,
      maxRecipientsPerRequest: Number(fd.get('maxRecipientsPerRequest') || 5),
      dailyLimitPerCustomer: Number(fd.get('dailyLimitPerCustomer') || 0),
      label: String(fd.get('label') || '').trim() || 'TEST SMS - NOT A REAL TRANSACTION',
      labelPosition: fd.get('labelPosition') || 'prefix',
      maskChar: fd.get('maskChar') || '*',
      maskStyle: fd.get('maskStyle') || 'fixed',
      fixedMaskLength: Number(fd.get('fixedMaskLength') || 2),
      maskCurrency: form.maskCurrency.checked,
      maskNumbers: form.maskNumbers.checked,
      currencyTokens: String(fd.get('currencyTokens') || '').split(',').map((x) => x.trim()).filter(Boolean)
    };
  };
  let timer = null;
  const preview = async () => {
    try {
      const r = await api('/api/test-mode/preview', { method: 'POST', body: { text: document.getElementById('tm-sample').value, config: readForm() } });
      document.getElementById('tm-preview').textContent = r.preview;
      document.getElementById('tm-meta').textContent = `${r.segments.encoding.toUpperCase()} · ${r.segments.segments} segment(s) · ${r.maskedCount} value(s) masked`;
    } catch (err) {
      document.getElementById('tm-preview').textContent = err.message;
    }
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(preview, 200); };
  form.oninput = schedule;
  form.onchange = schedule;
  document.getElementById('tm-sample').oninput = schedule;
  preview();

  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings/test_mode', { method: 'PUT', body: readForm() });
      showToast('Test SMS settings saved');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

function openNewAppModal({ customers, companies, senderIds, categories, onSaved }) {
  const cats = Array.isArray(categories) && categories.length ? categories : ['Transactional', 'OTP', 'Alert', 'Marketing'];
  openModal({
    title: 'New Application & API Key',
    bodyHtml: `
      <form id="new-app-form" class="form-grid">
        <div class="form-field">
          <label class="form-label">Customer *</label>
          <select class="form-select" id="app-cust-sel" name="customerId">
            ${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Company Scope (optional)</label>
          <select class="form-select" id="app-comp-sel" name="companyId"></select>
        </div>
        <div class="form-field">
          <label class="form-label">Application Name *</label>
          <input class="form-input" name="name" required placeholder="e.g. Core Banking OTP" />
        </div>
        <div class="form-field">
          <label class="form-label">Type</label>
          <select class="form-select" name="type">
            <option>Core Banking</option>
            <option>Mobile Banking</option>
            <option>CRM</option>
            <option>ERP</option>
            <option selected>Notification</option>
            <option>Other</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Default Category</label>
          <select class="form-select" name="defaultCategory">
            ${cats.map((c) => `<option ${c === 'Transactional' ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Daily Limit (0 = Unlimited)</label>
          <input class="form-input mono" name="dailyLimit" type="number" value="0" />
        </div>
        <div class="form-field full">
          <label class="form-label">Allowed Sender IDs (Number & Company Name)</label>
          <div id="app-senders-box" style="display:flex;flex-wrap:wrap;gap:10px;padding:8px;border:1px solid var(--border);border-radius:6px;"></div>
        </div>
        <div class="form-field full">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input type="checkbox" name="activateNow" checked />
            <span>Activate & generate API key immediately</span>
          </label>
          <div class="form-field" style="margin-top:8px;max-width:360px;">
            <label class="form-label">First API key</label>
            <select class="form-select" name="keyEnv">
              <option value="test">Test key (ak_test_…): free, labelled, masked</option>
              <option value="live">Live key (ak_live_…): real delivery, billed</option>
            </select>
          </div>
        </div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="app-cancel">Cancel</button><button class="btn btn-primary" id="app-save">Create Application</button>`,
    onMount(close) {
      const custSel = document.getElementById('app-cust-sel');
      const compSel = document.getElementById('app-comp-sel');
      const sendersBox = document.getElementById('app-senders-box');

      function refreshScope() {
        const cid = Number(custSel.value);
        const custComps = companies.filter((co) => co.customer_id === cid);
        compSel.innerHTML =
          `<option value="">All companies under customer</option>` +
          custComps.map((co) => `<option value="${co.id}">${escapeHtml(co.name)}</option>`).join('');

        const custSenders = senderIds.filter((s) => s.customer_id === cid && s.status === 'active');
        sendersBox.innerHTML =
          custSenders.length === 0
            ? `<span class="muted">No active sender IDs for this customer yet.</span>`
            : custSenders
                .map(
                  (s) => `
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
                <input type="checkbox" name="senderIds" value="${s.id}" checked />
                <span class="mono">${escapeHtml(s.value)}</span>
                <span class="muted">(${escapeHtml(s.company_name)})</span>
              </label>
            `
                )
                .join('');
      }
      refreshScope();
      custSel.onchange = refreshScope;

      document.getElementById('app-cancel').onclick = close;
      document.getElementById('app-save').onclick = async () => {
        const form = document.getElementById('new-app-form');
        const fd = new FormData(form);
        const allowedSenderIds = [...form.querySelectorAll('input[name="senderIds"]:checked')].map((el) => Number(el.value));
        try {
          const res = await api('/api/applications', {
            method: 'POST',
            body: {
              customerId: Number(fd.get('customerId')),
              companyId: fd.get('companyId') ? Number(fd.get('companyId')) : null,
              name: fd.get('name'),
              type: fd.get('type'),
              defaultCategory: fd.get('defaultCategory'),
              dailyLimit: Number(fd.get('dailyLimit') || 0),
              allowedSenderIds,
              activateNow: Boolean(fd.get('activateNow')),
              testFlag: fd.get('keyEnv') !== 'live'
            }
          });
          close();
          if (res.credentials) {
            showCredentialsModal(res.credentials, onSaved);
          } else {
            showToast('Application created');
            if (onSaved) onSaved();
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  });
}

function showCredentialsModal(creds, onDone) {
  openModal({
    title: `${creds.testFlag ? 'Test' : 'Live'} API key generated`,
    bodyHtml: `
      <div class="callout ${creds.testFlag ? 'callout-test' : 'callout-warning'}" style="margin-bottom:12px;">${icon(creds.testFlag ? 'flask' : 'alert', 18)}<div>${creds.testFlag ? 'Test key: messages are free, labelled as test and masked.' : 'Live key: messages are delivered as typed and billed.'} Copy the secret now. It will not be shown again.</div></div>
      <div class="form-grid">
        <div class="form-field full">
          <label class="form-label">API Key</label>
          <div class="code-box">${escapeHtml(creds.apiKey)}</div>
        </div>
        <div class="form-field full">
          <label class="form-label">API Secret</label>
          <div class="code-box">${escapeHtml(creds.apiSecret)}</div>
        </div>
      </div>
    `,
    footerHtml: `<button class="btn btn-primary" id="cred-done">Done</button>`,
    onMount(close) {
      document.getElementById('cred-done').onclick = () => {
        close();
        if (onDone) onDone();
      };
    }
  });
}

async function openManageAppModal(appId, { can, onSaved }) {
  const data = await api(`/api/applications/${appId}`);
  const { application, credentials, availableSenders } = data;
  const testCred = credentials.find((c) => c.status === 'active' && c.test_flag);
  const liveCred = credentials.find((c) => c.status === 'active' && !c.test_flag);
  const canKeys = can('application:credentials');
  const keyLine = (cred, env) => `
    <div class="key-row">
      ${env === 'test' ? '<span class="tag tag-test">TEST</span>' : '<span class="tag tag-live">LIVE</span>'}
      <span class="mono">${cred ? `${escapeHtml(cred.api_key)}` : `<span class="muted">No active ${env} key</span>`}</span>
      ${cred ? `<span class="muted" style="white-space:nowrap;">••••${escapeHtml(cred.last4)}</span>` : ''}
      ${canKeys ? `<button class="btn btn-sm ${env === 'live' ? 'btn-primary' : 'btn-secondary'}" data-regen="${env}">${cred ? 'Roll' : 'Generate'} ${env} key</button>` : ''}
    </div>`;

  openModal({
    title: `Configure ${application.name}`,
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div>
          <div class="form-label" style="margin-bottom:6px;">API keys</div>
          <div class="stack" style="gap:8px;">${keyLine(testCred, 'test')}${keyLine(liveCred, 'live')}</div>
          <div class="form-help" style="margin-top:6px;">Test keys send free, labelled and masked test SMS. Live keys send the exact text and are billed. Rolling one never affects the other.</div>
        </div>
        <div>
          <div class="form-label" style="margin-bottom:6px;">Allowed sender IDs</div>
          <div id="manage-senders-list" style="display:flex;flex-direction:column;gap:6px;max-height:200px;overflow:auto;border:1px solid var(--border);padding:10px;border-radius:8px;">
            ${
              availableSenders.length === 0
                ? `<span class="muted">No sender IDs under this customer yet.</span>`
                : availableSenders
                    .map(
                      (s) => `
                  <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;">
                    <span>
                      <input type="checkbox" class="mgr-sender-cb" value="${s.id}" ${s.allowed ? 'checked' : ''} />
                      <strong class="mono">${escapeHtml(s.value)}</strong>
                      <span class="muted">(${s.type === 'numeric' ? 'Number' : 'Company name'} · ${escapeHtml(s.company_name)})</span>
                    </span>
                    ${statusPill(s.status)}
                  </label>
                `
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    `,
    footerHtml: `
      <button class="btn btn-secondary" id="mgr-close">Close</button>
      <button class="btn btn-primary" id="mgr-save">Save sender permissions</button>
    `,
    onMount(close) {
      const root = document.getElementById('modal-root');
      root.querySelector('.modal').classList.add('modal-wide');
      document.getElementById('mgr-close').onclick = close;
      document.getElementById('mgr-save').onclick = async () => {
        const senderIdIds = [...document.querySelectorAll('.mgr-sender-cb:checked')].map((el) => Number(el.value));
        try {
          await api(`/api/applications/${appId}/sender-ids`, { method: 'PUT', body: { senderIdIds } });
          showToast('Allowed sender IDs updated');
          close();
          if (onSaved) onSaved();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
      root.querySelectorAll('[data-regen]').forEach((b) => {
        b.onclick = async () => {
          const env = b.dataset.regen;
          const existing = env === 'test' ? testCred : liveCred;
          if (existing && !window.confirm(`Revoke the current ${env} key and generate a new one? The ${env === 'test' ? 'live' : 'test'} key is not affected.`)) return;
          try {
            const res = await api(`/api/applications/${appId}/credentials/regenerate`, {
              method: 'POST',
              body: { testFlag: env === 'test' }
            });
            close();
            showCredentialsModal(res.credentials, onSaved);
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
      });
    }
  });
}

function openRouteModal({ route = null, onSaved }) {
  openModal({
    title: route ? `Edit SMPP Route — ${route.name}` : 'Add SMPP Gateway Route',
    bodyHtml: `
      <form id="route-form" class="form-grid">
        <div class="form-field full">
          <label class="form-label">Route Name *</label>
          <input class="form-input" name="name" required value="${escapeHtml(route?.name || 'Primary SMSC')}" />
        </div>
        <div class="form-field">
          <label class="form-label">SMPP Host *</label>
          <input class="form-input mono" name="host" required placeholder="10.204.181.70" value="${escapeHtml(route?.host || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label">Port *</label>
          <input class="form-input mono" name="port" type="number" required value="${route?.port || 2775}" />
        </div>
        <div class="form-field">
          <label class="form-label">System ID</label>
          <input class="form-input mono" name="systemId" value="${escapeHtml(route?.system_id || '')}" />
        </div>
        <div class="form-field">
          <label class="form-label">Password ${route ? '(blank to keep)' : ''}</label>
          <input class="form-input mono" name="password" type="password" />
        </div>
        <div class="form-field">
          <label class="form-label">Bind Type</label>
          <select class="form-select" name="bindType">
            <option value="transceiver" ${route?.bind_type !== 'transmitter' ? 'selected' : ''}>Transceiver (Submit + DLR)</option>
            <option value="transmitter" ${route?.bind_type === 'transmitter' ? 'selected' : ''}>Transmitter</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Throughput (msg/s)</label>
          <input class="form-input mono" name="throughput" type="number" value="${route?.throughput || 50}" />
        </div>
        <div class="form-field full">
          <label style="display:flex;align-items:center;gap:8px;">
            <input type="checkbox" name="enabled" ${route ? (route.enabled ? 'checked' : '') : 'checked'} />
            <span>Enable and connect persistent SMPP bind</span>
          </label>
        </div>
      </form>
    `,
    footerHtml: `<button class="btn btn-secondary" id="rt-cancel">Cancel</button><button class="btn btn-primary" id="rt-save">Save Route</button>`,
    onMount(close) {
      document.getElementById('rt-cancel').onclick = close;
      document.getElementById('rt-save').onclick = async () => {
        const fd = new FormData(document.getElementById('route-form'));
        const payload = {
          name: fd.get('name'),
          host: fd.get('host'),
          port: Number(fd.get('port')),
          systemId: fd.get('systemId'),
          password: fd.get('password'),
          bindType: fd.get('bindType'),
          throughput: Number(fd.get('throughput')),
          enabled: Boolean(fd.get('enabled'))
        };
        try {
          if (route) {
            await api(`/api/smpp-routes/${route.id}`, { method: 'PUT', body: payload });
          } else {
            await api('/api/smpp-routes', { method: 'POST', body: payload });
          }
          showToast('SMPP route saved');
          close();
          if (onSaved) onSaved();
        } catch (err) {
          showToast(err.message, 'error');
        }
      };
    }
  });
}

export async function renderSmsWorkspace(container) {
  const [appsRes, sendersRes, msgsRes, bulkRes, custRes] = await Promise.all([
    api('/api/applications'),
    api('/api/sender-ids?status=active'),
    api('/api/sms/messages'),
    api('/api/sms/bulk'),
    api('/api/customers')
  ]);
  const apps = (appsRes.applications || []).filter((a) => a.status === 'active');
  const senders = sendersRes.senderIds || [];
  const messages = msgsRes.messages || [];
  const bulkRequests = bulkRes.bulkRequests || [];
  const customers = custRes.customers || [];

  let recipientMode = 'manual';
  let importedNumbers = [];
  let loadedContacts = [];

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Send Bulk SMS & Message Logs</h1>
      <div class="actions-row">
        <button class="btn btn-secondary" id="btn-resend-eligible" title="Resend eligible pending or failed messages using standard timeout settings">Resend Pending / Failed</button>
        <a class="btn btn-secondary" id="sms-csv-export" href="/api/sms/messages?format=csv">Export CSV</a>
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <h3 class="section-header" style="margin:0;">Bulk SMS Composer (Number or Company Name Sender ID)</h3>
        <div class="actions-row">
          <button type="button" class="btn btn-sm btn-primary" data-rmode="manual">Manual / Paste</button>
          <button type="button" class="btn btn-sm btn-secondary" data-rmode="contacts">Select Contacts</button>
          <button type="button" class="btn btn-sm btn-secondary" data-rmode="import">Import CSV / TXT</button>
        </div>
      </div>

      <form id="send-sms-form" class="form-grid">
        <div class="form-field">
          <label class="form-label">Application *</label>
          <select class="form-select" id="sms-app-sel" name="applicationId" required>
            ${
              apps.length === 0
                ? `<option value="">No active applications</option>`
                : apps.map((a) => `<option value="${a.id}" data-cust-id="${a.customer_id}">${escapeHtml(a.name)} (${escapeHtml(a.parent_company_name || a.customer_name)})</option>`).join('')
            }
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Sender ID (Number or Company Name) *</label>
          <select class="form-select" id="sms-sender-sel" name="senderId" required>
            ${
              senders.length === 0
                ? `<option value="">No active sender IDs</option>`
                : senders
                    .map(
                      (s) =>
                        `<option value="${escapeHtml(s.value)}">${escapeHtml(s.value)} — ${s.type === 'numeric' ? 'Number' : 'Company Name'} (${escapeHtml(s.parent_company_name || s.company_name)})</option>`
                    )
                    .join('')
            }
          </select>
        </div>

        <div class="form-field full" id="rmode-manual">
          <label class="form-label">Recipients * (comma, space, or newline-separated E.164 numbers)</label>
          <textarea class="form-textarea mono" id="sms-recipients-manual" rows="2" placeholder="+251911000001, +251911000002">+251911000001</textarea>
        </div>

        <div class="form-field full" id="rmode-contacts" style="display:none;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
            <label class="form-label" style="margin:0;">Select from Customer Contacts</label>
            <div class="actions-row">
              <button type="button" class="btn btn-sm btn-secondary" id="btn-sel-all-contacts">Select All</button>
              <button type="button" class="btn btn-sm btn-secondary" id="btn-clr-all-contacts">Clear</button>
            </div>
          </div>
          <div id="sms-contacts-list" style="max-height:160px;overflow:auto;border:1px solid var(--border);border-radius:6px;padding:8px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;">
            <span class="muted">Loading contacts...</span>
          </div>
        </div>

        <div class="form-field full" id="rmode-import" style="display:none;">
          <label class="form-label">Import Recipients from CSV or TXT File</label>
          <input class="form-input" type="file" id="sms-file-import" accept=".csv,.txt" style="height:auto;padding:8px;" />
          <div class="form-help" id="sms-import-summary">Upload a .txt (one number per line) or .csv file containing phone numbers.</div>
        </div>

        <div class="form-field">
          <label class="form-label">Category</label>
          <select class="form-select" name="category">
            <option>Transactional</option>
            <option>OTP</option>
            <option>Alert</option>
            <option>Marketing</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label">Batch Summary</label>
          <div class="code-box" id="sms-batch-summary">1 recipient · 1 segment/msg</div>
        </div>

        <div class="form-field full">
          <label class="form-label">Message Text *</label>
          <textarea class="form-textarea" id="sms-text-input" name="text" required>Hello from Enterprise Bulk SMS Platform!</textarea>
          <div class="form-help" id="sms-seg-info">Encoding: GSM-7 · 1 segment</div>
        </div>
        <div class="form-field full" style="display:flex;flex-direction:row;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
          <div class="row" style="gap:16px;">
            <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" name="simulateSandbox" checked />
              <span>Use sandbox simulator if no external SMSC is connected</span>
            </label>
            <label style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" name="testMode" />
              <span><span class="tag tag-test">TEST</span> Send as test SMS (labelled, masked, not billed)</span>
            </label>
          </div>
          <button class="btn btn-primary" type="submit">Send Bulk SMS</button>
        </div>
      </form>
    </div>

    <div class="card">
      <div class="tabs">
        <button class="tab active" id="tab-msg-log">Message Log (<span id="msg-count-span">${messages.length}</span>)</button>
        <button class="tab" id="tab-bulk-req">Bulk Requests (${bulkRequests.length})</button>
      </div>

      <div id="pane-msg-log">
        <div class="toolbar">
          <div class="toolbar-left">
            <input class="form-input" id="msg-search" placeholder="Search ID, phone, sender, company..." style="width:210px;" />
            <select class="form-select" id="msg-customer" style="width:170px;">
              <option value="">All Companies</option>
              ${customers.filter((c) => !c.parent_customer_id).map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
            </select>
            <select class="form-select" id="msg-sender" style="width:140px;">
              <option value="">All Senders</option>
              ${senders.map((s) => `<option value="${s.id}">${escapeHtml(s.value)}</option>`).join('')}
            </select>
            <select class="form-select" id="msg-status" style="width:130px;">
              <option value="">All Statuses</option>
              <option value="delivered">Delivered</option>
              <option value="submitted">Submitted</option>
              <option value="queued">Queued</option>
              <option value="unknown">Unknown</option>
              <option value="failed">Failed</option>
              <option value="rejected">Rejected</option>
            </select>
            <select class="form-select" id="msg-category" style="width:135px;">
              <option value="">All Categories</option>
              <option>Transactional</option><option>OTP</option><option>Alert</option><option>Marketing</option>
            </select>
            <select class="form-select" id="msg-encoding" style="width:125px;">
              <option value="">All Encoding</option>
              <option value="gsm7">GSM-7</option>
              <option value="ucs2">UCS-2</option>
            </select>
            <select class="form-select" id="msg-billing" style="width:135px;">
              <option value="">All Billing</option>
              <option value="billable">Billable</option>
              <option value="unbilled">Unbilled</option>
              <option value="invoiced">Invoiced</option>
              <option value="reserved">Reserved</option>
              <option value="released">Released</option>
            </select>
            <input class="form-input mono" type="date" id="msg-from" style="width:138px;" />
            <input class="form-input mono" type="date" id="msg-to" style="width:138px;" />
            <button class="btn btn-secondary btn-sm" id="msg-reset">Reset</button>
          </div>
        </div>
        <div class="table-wrap table-wrap-tall">
          <table class="data-table">
            <thead>
              <tr>
                <th>Message ID</th>
                <th>Parent Company</th>
                <th>Sub-Company</th>
                <th>Sender ID</th>
                <th>Recipient</th>
                <th>Category</th>
                <th>Segs</th>
                <th>Status</th>
                <th>Charged</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody id="msg-tbody"></tbody>
          </table>
        </div>
      </div>

      <div id="pane-bulk-req" style="display:none;">
        <div class="table-wrap table-wrap-tall">
          <table class="data-table">
            <thead>
              <tr><th>Bulk ID</th><th>Parent Company</th><th>Sender ID</th><th>Total</th><th>Delivered</th><th>Failed</th><th>Pending</th><th>Status</th><th>Received</th><th>Report</th></tr>
            </thead>
            <tbody>
              ${
                bulkRequests.length === 0
                  ? `<tr><td colspan="10" class="empty-state">No bulk requests yet.</td></tr>`
                  : bulkRequests
                      .map(
                        (b) => `
                  <tr>
                    <td class="mono">${escapeHtml(b.bulk_code)}</td>
                    <td><strong>${escapeHtml(b.customer_name)}</strong></td>
                    <td class="mono">${escapeHtml(b.sender_value)}</td>
                    <td class="mono">${b.recipient_count}</td>
                    <td class="mono">${b.delivered_count}</td>
                    <td class="mono">${b.failed_count}</td>
                    <td class="mono">${b.pending_count}</td>
                    <td>${statusPill(b.status)}</td>
                    <td class="muted">${fmtDate(b.received_at)}</td>
                    <td><a class="btn btn-secondary btn-sm" href="/api/sms/bulk/${b.id}?format=csv">CSV</a></td>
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

  // Recipient Mode Switcher & Contact Loader
  async function loadContactsForBatch() {
    const listEl = document.getElementById('sms-contacts-list');
    try {
      const custs = customers.slice(0, 15);
      const details = await Promise.all(custs.map((c) => api(`/api/customers/${c.id}`)));
      const contacts = [];
      details.forEach((d) => {
        (d.contacts || []).forEach((ct) => {
          if (ct.phone) contacts.push({ ...ct, ownerName: d.customer.name });
        });
      });
      loadedContacts = contacts;
      if (contacts.length === 0) {
        listEl.innerHTML = `<span class="muted">No customer contacts with phone numbers found.</span>`;
        return;
      }
      listEl.innerHTML = contacts
        .map(
          (ct, idx) => `
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" class="batch-contact-cb" value="${escapeHtml(ct.phone)}" ${idx === 0 ? 'checked' : ''} />
          <span><strong>${escapeHtml(ct.name)}</strong> <span class="mono muted">${escapeHtml(ct.phone)}</span> (${escapeHtml(ct.ownerName)})</span>
        </label>
      `
        )
        .join('');
      listEl.querySelectorAll('.batch-contact-cb').forEach((cb) => {
        cb.onchange = updateBatchSummary;
      });
      updateBatchSummary();
    } catch {
      listEl.innerHTML = `<span class="muted">Unable to load contacts.</span>`;
    }
  }

  function getActiveRecipients() {
    if (recipientMode === 'manual') {
      return String(document.getElementById('sms-recipients-manual').value || '')
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (recipientMode === 'contacts') {
      return [...document.querySelectorAll('.batch-contact-cb:checked')].map((el) => el.value);
    }
    return importedNumbers;
  }

  let currentSegments = 1;
  function updateBatchSummary() {
    const rec = getActiveRecipients();
    document.getElementById('sms-batch-summary').textContent = `${rec.length} recipient(s) · ${currentSegments} segment/msg · ~${rec.length * currentSegments} total segs`;
  }

  container.querySelectorAll('[data-rmode]').forEach((btn) => {
    btn.onclick = () => {
      recipientMode = btn.dataset.rmode;
      container.querySelectorAll('[data-rmode]').forEach((b) => {
        b.className = b.dataset.rmode === recipientMode ? 'btn btn-sm btn-primary' : 'btn btn-sm btn-secondary';
      });
      document.getElementById('rmode-manual').style.display = recipientMode === 'manual' ? 'flex' : 'none';
      document.getElementById('rmode-contacts').style.display = recipientMode === 'contacts' ? 'flex' : 'none';
      document.getElementById('rmode-import').style.display = recipientMode === 'import' ? 'flex' : 'none';
      if (recipientMode === 'contacts' && loadedContacts.length === 0) {
        loadContactsForBatch();
      }
      updateBatchSummary();
    };
  });

  document.getElementById('sms-recipients-manual').oninput = updateBatchSummary;
  document.getElementById('btn-sel-all-contacts').onclick = () => {
    document.querySelectorAll('.batch-contact-cb').forEach((cb) => { cb.checked = true; });
    updateBatchSummary();
  };
  document.getElementById('btn-clr-all-contacts').onclick = () => {
    document.querySelectorAll('.batch-contact-cb').forEach((cb) => { cb.checked = false; });
    updateBatchSummary();
  };

  document.getElementById('sms-file-import').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const nums = [];
    for (const line of text.split(/\r?\n/)) {
      for (const token of line.split(/[,;\t]/)) {
        const clean = token.trim().replace(/^["']|["']$/g, '');
        if (/^\+?\d{7,15}$/.test(clean.replace(/[\s\-()]/g, ''))) {
          nums.push(clean);
        }
      }
    }
    importedNumbers = [...new Set(nums)];
    document.getElementById('sms-import-summary').textContent = `Imported ${importedNumbers.length} unique phone number(s) from ${file.name}`;
    updateBatchSummary();
  };

  const textInput = document.getElementById('sms-text-input');
  const segInfo = document.getElementById('sms-seg-info');
  textInput.oninput = async () => {
    try {
      const info = await api('/api/sms/preview-segments', { method: 'POST', body: { text: textInput.value } });
      currentSegments = info.segments;
      segInfo.textContent = `Encoding: ${info.encoding.toUpperCase()} · ${info.units} chars/units · ${info.segments} segment(s)`;
      updateBatchSummary();
    } catch (_) {}
  };

  document.getElementById('send-sms-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const recipients = getActiveRecipients();
    if (recipients.length === 0) {
      showToast('Please enter, select, or import at least one phone number', 'error');
      return;
    }
    try {
      const res = await api('/api/sms/send', {
        method: 'POST',
        body: {
          applicationId: Number(fd.get('applicationId')),
          senderId: fd.get('senderId'),
          recipients,
          text: fd.get('text'),
          category: fd.get('category'),
          simulateSandbox: Boolean(fd.get('simulateSandbox')),
          testMode: Boolean(fd.get('testMode'))
        }
      });
      showToast(`Sent ${res.recipientCount} message(s) for ${res.parentCompanyName || 'Parent'} via "${res.senderId}"`);
      renderSmsWorkspace(container);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('tab-msg-log').onclick = () => {
    document.getElementById('tab-msg-log').classList.add('active');
    document.getElementById('tab-bulk-req').classList.remove('active');
    document.getElementById('pane-msg-log').style.display = 'block';
    document.getElementById('pane-bulk-req').style.display = 'none';
  };
  document.getElementById('tab-bulk-req').onclick = () => {
    document.getElementById('tab-bulk-req').classList.add('active');
    document.getElementById('tab-msg-log').classList.remove('active');
    document.getElementById('pane-bulk-req').style.display = 'block';
    document.getElementById('pane-msg-log').style.display = 'none';
  };

  function renderMsgRows() {
    const q = document.getElementById('msg-search').value.trim().toLowerCase();
    const cid = document.getElementById('msg-customer').value;
    const sid = document.getElementById('msg-sender').value;
    const st = document.getElementById('msg-status').value;
    const cat = document.getElementById('msg-category').value;
    const enc = document.getElementById('msg-encoding').value;
    const bill = document.getElementById('msg-billing').value;
    const from = document.getElementById('msg-from').value;
    const to = document.getElementById('msg-to').value;

    const filtered = messages.filter((m) => {
      if (cid && String(m.parent_company_id || m.customer_id) !== cid && String(m.customer_id) !== cid) return false;
      if (sid && String(m.sender_id_id) !== sid) return false;
      if (st && m.status !== st) return false;
      if (cat && m.category !== cat) return false;
      if (enc && m.encoding !== enc) return false;
      if (bill && m.billing_state !== bill) return false;
      if (from && m.created_at < from) return false;
      if (to && m.created_at > to + 'T23:59:59.999Z') return false;
      if (q) {
        const hay = `${m.recipient} ${m.sender_value || ''} ${m.message_id} ${m.parent_company_name || ''} ${m.customer_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    document.getElementById('msg-count-span').textContent = filtered.length;
    const tbody = document.getElementById('msg-tbody');
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="empty-state">No SMS messages match your filters.</td></tr>`;
      return;
    }
    tbody.innerHTML = filtered
      .map(
        (m) => `
      <tr class="clickable" data-mid="${m.id}">
        <td class="mono">${escapeHtml(m.message_id)}</td>
        <td><strong>${escapeHtml(m.parent_company_name || m.customer_name || '—')}</strong></td>
        <td class="muted">${escapeHtml(m.company_name || m.customer_name || '—')}</td>
        <td class="mono"><strong>${escapeHtml(m.sender_value || '—')}</strong> <span class="muted">${m.sender_type === 'numeric' ? '(Num)' : '(Name)'}</span></td>
        <td class="mono">${escapeHtml(m.recipient)}</td>
        <td>${escapeHtml(m.category)}${m.is_test ? ' <span class="tag tag-test">TEST</span>' : ''}</td>
        <td class="mono">${m.segments} (${escapeHtml(m.encoding)})</td>
        <td>${statusPill(m.status)}</td>
        <td class="mono">${Number(m.billed_amount || 0).toFixed(2)}</td>
        <td class="muted">${fmtDate(m.created_at)}</td>
      </tr>
    `
      )
      .join('');

    tbody.querySelectorAll('tr[data-mid]').forEach((r) => {
      r.onclick = async () => {
        const det = await api(`/api/sms/messages/${r.dataset.mid}`);
        const m = det.message;
        openModal({
          title: `Message ${m.message_id}`,
          bodyHtml: `
            <div style="display:flex;flex-direction:column;gap:12px;">
              <div><strong>Parent Company:</strong> ${escapeHtml(m.parent_company_name || m.customer_name)} ${m.company_name ? `(${escapeHtml(m.company_name)})` : ''}</div>
              <div><strong>Recipient:</strong> <span class="mono">${escapeHtml(m.recipient)}</span> · ${statusPill(m.status)} ${m.retry_count ? `<span class="muted">(Resend #${m.retry_count})</span>` : ''}</div>
              <div><strong>Sender:</strong> <span class="mono">${escapeHtml(m.sender_value)}</span></div>
              <div class="code-box">${escapeHtml(m.text)}</div>
              <div><strong>Billing:</strong> ${escapeHtml(m.billing_state)} · ${Number(m.billed_amount || 0).toFixed(2)}</div>
              <div><strong>Timeline:</strong>
                <ul style="margin:6px 0 0;padding-left:18px;">
                  ${det.history.map((h) => `<li><strong>${escapeHtml(h.to_status)}</strong> (${escapeHtml(h.source)}) — ${escapeHtml(h.note || '')} <span class="muted">${fmtDate(h.created_at)}</span></li>`).join('')}
                </ul>
              </div>
            </div>
          `,
          footerHtml: `
            ${['accepted', 'queued', 'submitted', 'unknown', 'failed'].includes(m.status) ? `<button class="btn btn-secondary" id="md-retry">${m.status === 'failed' ? 'Resend Failed SMS' : 'Resend Pending SMS'}</button>` : ''}
            ${m.status === 'unknown' ? `<button class="btn btn-danger" id="md-res-fail">Resolve Failed</button><button class="btn btn-primary" id="md-res-deliv">Resolve Delivered</button>` : ''}
            ${m.pending_resolution_status === 'delivered' ? `<button class="btn btn-primary" id="md-app-res">Approve Delivered</button>` : ''}
            <button class="btn btn-secondary" id="md-close">Close</button>
          `,
          onMount(close) {
            document.getElementById('md-close').onclick = close;
            const retryBtn = document.getElementById('md-retry');
            if (retryBtn) {
              retryBtn.onclick = async () => {
                try {
                  await api(`/api/sms/messages/${m.id}/retry`, { method: 'POST', body: {} });
                  showToast('Message retried');
                  close();
                  renderSmsWorkspace(container);
                } catch (err) {
                  showToast(err.message, 'error');
                }
              };
            }
            const resFail = document.getElementById('md-res-fail');
            if (resFail) {
              resFail.onclick = async () => {
                const reason = window.prompt('Resolution reason:');
                if (!reason) return;
                try {
                  await api(`/api/sms/messages/${m.id}/resolve`, { method: 'POST', body: { targetStatus: 'failed', reason } });
                  showToast('Resolved as Failed');
                  close();
                  renderSmsWorkspace(container);
                } catch (err) {
                  showToast(err.message, 'error');
                }
              };
            }
            const resDeliv = document.getElementById('md-res-deliv');
            if (resDeliv) {
              resDeliv.onclick = async () => {
                const reason = window.prompt('Resolution reason:');
                if (!reason) return;
                try {
                  const res = await api(`/api/sms/messages/${m.id}/resolve`, { method: 'POST', body: { targetStatus: 'delivered', reason } });
                  showToast(res.pendingApproval ? 'Sent for Finance Approver approval' : 'Resolved as Delivered');
                  close();
                  renderSmsWorkspace(container);
                } catch (err) {
                  showToast(err.message, 'error');
                }
              };
            }
            const appRes = document.getElementById('md-app-res');
            if (appRes) {
              appRes.onclick = async () => {
                try {
                  await api(`/api/sms/messages/${m.id}/approve-resolution`, { method: 'POST', body: {} });
                  showToast('Delivered resolution approved');
                  close();
                  renderSmsWorkspace(container);
                } catch (err) {
                  showToast(err.message, 'error');
                }
              };
            }
          }
        });
      };
    });
  }

  renderMsgRows();
  ['msg-search', 'msg-customer', 'msg-sender', 'msg-status', 'msg-category', 'msg-encoding', 'msg-billing', 'msg-from', 'msg-to'].forEach((id) => {
    const el = document.getElementById(id);
    el.oninput = renderMsgRows;
    el.onchange = renderMsgRows;
  });
  document.getElementById('msg-reset').onclick = () => {
    ['msg-search', 'msg-customer', 'msg-sender', 'msg-status', 'msg-category', 'msg-encoding', 'msg-billing', 'msg-from', 'msg-to'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    renderMsgRows();
  };

  const resendEligBtn = document.getElementById('btn-resend-eligible');
  if (resendEligBtn) {
    resendEligBtn.onclick = async () => {
      try {
        const res = await api('/api/sms/messages/resend-eligible', { method: 'POST', body: {} });
        const s = res.result || {};
        showToast(`Resent ${s.resentCount || 0} message(s) (${s.resentPending || 0} pending, ${s.resentFailed || 0} failed)`);
        renderSmsWorkspace(container);
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  }
}
