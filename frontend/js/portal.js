import { api, escapeHtml, fmtDate, openModal, showToast, statusPill } from './api.js';
import { icon } from './icons.js';

const state = {
  user: null,
  config: null,
  tab: 'overview',
  theme: localStorage.getItem('sms_theme') || 'light',
  sidebarCollapsed: false,
  mobileNavOpen: false,
  reportRange: '30d',
  billingTab: 'ledger'
};

if (state.theme === 'dark') {
  document.documentElement.setAttribute('data-theme', 'dark');
}

const NAV = [
  { id: 'overview', icon: 'dashboard', label: 'Overview', group: 'Workspace' },
  { id: 'test_sms', icon: 'flask', label: 'Test SMS', group: 'Messaging', badge: 'FREE' },
  { id: 'send_sms', icon: 'send', label: 'Send SMS', group: 'Messaging' },
  { id: 'messages', icon: 'list', label: 'Message Logs', group: 'Messaging' },
  { id: 'api_keys', icon: 'key', label: 'API Keys', group: 'Developers' },
  { id: 'sender_ids', icon: 'badge', label: 'Sender IDs', group: 'Account' },
  { id: 'sub_customers', icon: 'building', label: 'Sub-Companies', group: 'Account' },
  { id: 'billing', icon: 'wallet', label: 'Billing & Ledger', group: 'Account' },
  { id: 'reports', icon: 'chart', label: 'Usage & KPIs', group: 'Account' }
];

function hasPerm(p) {
  return state.user && Array.isArray(state.user.permissions) && state.user.permissions.includes(p);
}

function money(v, withCurrency = true) {
  const cur = (state.config && state.config.currency) || 'ETB';
  const n = Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return withCurrency ? `${n} <span class="metric-unit">${escapeHtml(cur)}</span>` : n;
}
function moneyText(v) {
  const cur = (state.config && state.config.currency) || 'ETB';
  return `${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
}
function num(v) { return Number(v || 0).toLocaleString(); }
function modeTag(isTest) {
  return isTest ? '<span class="tag tag-test">TEST</span>' : '<span class="tag tag-live">LIVE</span>';
}
function emptyRow(cols, text, ico = 'info') {
  return `<tr><td colspan="${cols}" class="empty-state">${icon(ico, 22)}${escapeHtml(text)}</td></tr>`;
}
function pageHeader(title, subtitle = '', actions = '') {
  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">${title}</h1>
        ${subtitle ? `<div class="page-subtitle">${subtitle}</div>` : ''}
      </div>
      ${actions ? `<div class="actions-row">${actions}</div>` : ''}
    </div>`;
}
function metric({ label, value, sub = '', ico = 'chart', tone = '' }) {
  return `
    <div class="metric-card">
      <div class="metric-label"><span class="metric-icon ${tone}">${icon(ico, 16)}</span>${escapeHtml(label)}</div>
      <div class="metric-value">${value}</div>
      ${sub ? `<div class="metric-sub">${sub}</div>` : ''}
    </div>`;
}
function categoryOptions(selected = '') {
  const cats = (state.config && state.config.categories) || ['Transactional'];
  return cats.map((c) => `<option value="${escapeHtml(c)}" ${c === selected ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');
}
function parseRecipients(raw) {
  return String(raw || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}
const GSM7 = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€';
function estimateSegments(text) {
  const t = String(text || '');
  const gsm = [...t].every((ch) => GSM7.includes(ch));
  const len = gsm ? [...t].reduce((n, ch) => n + ('^{}\\[~]|€'.includes(ch) ? 2 : 1), 0) : [...t].length;
  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  const segments = len === 0 ? 0 : len <= single ? 1 : Math.ceil(len / multi);
  return { encoding: gsm ? 'GSM-7' : 'UCS-2', length: len, segments };
}
function copyButton(value, label = 'Copy') {
  return `<button class="btn btn-sm btn-secondary" data-copy="${escapeHtml(value)}">${icon('copy', 14)}${label}</button>`;
}
function wireCopyButtons(root = document) {
  root.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => {
      try {
        await navigator.clipboard.writeText(b.dataset.copy);
        showToast('Copied to clipboard');
      } catch {
        showToast('Copy failed. Select the text and copy it manually.', 'error');
      }
    };
  });
}

async function refreshConfig() {
  state.config = await api('/api/portal/config');
  return state.config;
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
function renderPortalLogin() {
  document.getElementById('portal-app').innerHTML = `
    <div class="login-split">
      <section class="login-hero">
        <div class="brand-mark"><span class="brand-badge">SMS</span><span style="font-weight:650;font-size:15px;">Company SMS Portal</span></div>
        <div>
          <h2>Reach your customers with reliable, trackable SMS.</h2>
          <p>Send bulk and transactional messages, manage API keys, and follow every delivery and every charge in one place.</p>
          <ul>
            <li>${icon('flask', 18)} Free, clearly marked test SMS before you go live</li>
            <li>${icon('key', 18)} Separate test and live API keys</li>
            <li>${icon('wallet', 18)} Real-time balance, ledger and usage reports</li>
          </ul>
        </div>
        <div style="font-size:12px;color:rgba(255,255,255,.6);">Secure company workspace</div>
      </section>
      <section class="login-panel">
        <div class="login-card">
          <h1>Sign in</h1>
          <div class="muted" style="margin-bottom:22px;font-size:13px;">Use the portal account your account manager created for your company.</div>
          <form id="portal-login-form" style="display:flex;flex-direction:column;gap:14px;">
            <div class="form-field">
              <label class="form-label" for="pl-user">Username or email</label>
              <input class="form-input" id="pl-user" value="horizon_portal" autocomplete="username" required />
            </div>
            <div class="form-field">
              <label class="form-label" for="pl-pass">Password</label>
              <input class="form-input" id="pl-pass" type="password" value="Portal123!" autocomplete="current-password" required />
            </div>
            <button class="btn btn-primary" type="submit" style="height:40px;">Sign in to portal</button>
          </form>
          <div class="login-hint">Sample company login: <span class="mono">horizon_portal</span> / <span class="mono">Portal123!</span></div>
        </div>
      </section>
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
      state.tab = 'overview';
      showToast(`Welcome, ${res.user.fullName}`);
      renderPortal();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------
function initialsOf(name) {
  return String(name || 'CO').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
}

function goTo(tab) {
  state.tab = tab;
  state.mobileNavOpen = false;
  renderPortal();
}

function wireGoButtons(root) {
  root.querySelectorAll('[data-go]').forEach((b) => {
    b.onclick = (e) => { e.preventDefault(); goTo(b.dataset.go); };
  });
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
  try {
    await refreshConfig();
  } catch (err) {
    if (err.status === 401) { state.user = null; renderPortalLogin(); return; }
  }

  const navItems = NAV.filter((n) => hasPerm(n.id));
  if (!navItems.some((n) => n.id === state.tab) && navItems.length > 0) {
    state.tab = navItems[0].id;
  }
  const groups = [...new Set(navItems.map((n) => n.group))];
  const current = navItems.find((n) => n.id === state.tab) || {};
  const cfg = state.config || {};

  document.getElementById('portal-app').innerHTML = `
    <div class="shell">
      <div class="sidebar-backdrop ${state.mobileNavOpen ? 'open' : ''}" id="p-backdrop"></div>
      <aside class="sidebar ${state.sidebarCollapsed ? 'collapsed' : ''} ${state.mobileNavOpen ? 'mobile-open' : ''}" id="p-sidebar">
        <div class="brand">
          <span class="brand-mark">
            <span class="brand-badge">${escapeHtml(initialsOf(state.user.parentCompanyName))}</span>
            <span class="brand-text">
              <div class="brand-title">${escapeHtml(state.user.parentCompanyName)}</div>
              <div class="brand-sub">Company Portal</div>
            </span>
          </span>
        </div>
        <nav class="nav">
          ${groups
            .map(
              (g) => `
            <div class="nav-group-label">${escapeHtml(g)}</div>
            ${navItems
              .filter((n) => n.group === g)
              .map(
                (n) => `
              <a class="nav-item ${state.tab === n.id ? 'active' : ''}" href="#" data-ptab="${n.id}" title="${escapeHtml(n.label)}">
                <span class="nav-icon">${icon(n.icon, 18)}</span>
                <span class="nav-label">${escapeHtml(n.label)}</span>
                ${n.badge ? `<span class="nav-badge">${n.badge}</span>` : ''}
              </a>`
              )
              .join('')}`
            )
            .join('')}
        </nav>
        <div class="sidebar-footer">${escapeHtml(cfg.customer?.reference || '')} · <span style="text-transform:capitalize;">${escapeHtml(cfg.billingType || '')}</span> account</div>
      </aside>

      <div class="main-col">
        <header class="topbar">
          <div class="topbar-left">
            <button class="hamburger-btn" id="p-hamburger" type="button" aria-label="Toggle menu">${icon('menu', 18)}</button>
            <div class="breadcrumb">
              <span>${escapeHtml(state.user.parentCompanyName)}</span>
              <span>/</span>
              <strong>${escapeHtml(current.label || 'Portal')}</strong>
            </div>
          </div>
          <div class="topbar-right">
            ${cfg.account ? `<span class="tag" style="height:30px;padding:0 10px;" title="Available ${cfg.billingType === 'prepaid' ? 'balance' : 'credit'}">${icon('wallet', 14)} ${escapeHtml(moneyText(cfg.account.available))}</span>` : ''}
            <div class="header-pill-group">
              <button class="icon-btn" id="p-theme" type="button" title="Toggle theme" aria-label="Toggle theme">${icon(state.theme === 'dark' ? 'sun' : 'moon', 16)}</button>
            </div>
            <div class="user-chip" style="cursor:default;">
              <span class="avatar">${escapeHtml(initialsOf(state.user.fullName))}</span>
              <span class="user-chip-meta"><span>${escapeHtml(state.user.fullName)}</span><span class="user-chip-role">${escapeHtml(state.user.username)}</span></span>
            </div>
            <button class="btn btn-secondary btn-sm" id="p-logout">${icon('logout', 14)}Sign out</button>
          </div>
        </header>
        <main class="content" id="portal-content">
          <div class="card muted">Loading…</div>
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
      goTo(a.dataset.ptab);
    };
  });

  const content = document.getElementById('portal-content');
  const renderers = {
    overview: renderOverviewTab,
    test_sms: renderTestSmsTab,
    send_sms: renderSendTab,
    messages: renderMessagesTab,
    api_keys: renderApiKeysTab,
    sender_ids: renderSendersTab,
    sub_customers: renderSubsTab,
    billing: renderBillingTab,
    reports: renderReportsTab
  };
  try {
    if (renderers[state.tab]) await renderers[state.tab](content);
  } catch (err) {
    if (err.status === 401) {
      state.user = null;
      renderPortalLogin();
      return;
    }
    content.innerHTML = `<div class="callout callout-warning">${icon('alert', 18)}<div>${escapeHtml(err.message)}</div></div>`;
  }
}

function onboardingSteps() {
  const c = state.config;
  if (!c) return '';
  const tested = c.testSummary.delivered > 0;
  return `
    <div class="card">
      <div class="section-header">Getting started <span class="muted" style="font-weight:500;">${tested ? 'You are ready to go live' : 'Start with a free test SMS'}</span></div>
      <div class="steps">
        <div class="step ${tested ? 'done' : 'current'}"><span class="step-dot">${tested ? icon('check', 14) : '1'}</span>Send a test SMS (free, masked)</div>
        <div class="step ${tested ? 'current' : ''}"><span class="step-dot">2</span>Generate a live API key</div>
        <div class="step"><span class="step-dot">3</span>Send live traffic and track usage</div>
      </div>
      <div class="row" style="margin-top:16px;">
        ${hasPerm('test_sms') ? `<button class="btn ${tested ? 'btn-secondary' : 'btn-test'}" data-go="test_sms">${icon('flask', 15)}Send test SMS</button>` : ''}
        ${hasPerm('api_keys') ? `<button class="btn btn-secondary" data-go="api_keys">${icon('key', 15)}Manage API keys</button>` : ''}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
function trendChart(trend) {
  const days = [];
  for (let i = 13; i >= 0; i--) days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
  const byDay = Object.fromEntries((trend || []).map((t) => [t.day, t]));
  const max = Math.max(1, ...days.map((d) => Number(byDay[d]?.submitted || 0)));
  return `
    <div class="bar-chart">
      ${days
        .map((d) => {
          const t = byDay[d] || { submitted: 0, delivered: 0 };
          const total = Number(t.submitted || 0);
          const ok = Number(t.delivered || 0);
          const h = (total / max) * 100;
          const okPct = total ? (ok / total) * 100 : 0;
          return `<div class="bar-col" title="${d}: ${total} sent, ${ok} delivered">
            <div class="bar-stack" style="height:${Math.max(h, 1.5)}%;">
              <div class="bar-seg-ok" style="height:${okPct}%;"></div>
              <div class="bar-seg-other" style="height:${100 - okPct}%;${total ? '' : 'background:transparent;'}"></div>
            </div>
            <div class="bar-label">${d.slice(8)}</div>
          </div>`;
        })
        .join('')}
    </div>`;
}

async function renderOverviewTab(content) {
  const d = await api('/api/portal/overview');
  const c = d.config;
  const acc = c.account || {};
  const isPrepaid = c.billingType === 'prepaid';
  const k = d.kpis30;
  const showSteps = !(c.testSummary.delivered > 0 && k.submitted > 0);

  content.innerHTML = `
    ${pageHeader(`Welcome back, ${escapeHtml(String(state.user.fullName).split(' ')[0])}`, `Here is what is happening with ${escapeHtml(state.user.parentCompanyName)} over the last 30 days.`,
      hasPerm('send_sms') ? `<button class="btn btn-primary" data-go="send_sms">${icon('send', 15)}Send SMS</button>` : '')}
    ${acc.lowBalance ? `<div class="callout callout-warning">${icon('alert', 18)}<div><div class="callout-title">Low balance</div>Your prepaid balance (${escapeHtml(moneyText(acc.balance))}) is at or below the alert threshold of ${escapeHtml(moneyText(acc.lowBalanceThreshold))}. Contact your account manager to top up.</div></div>` : ''}
    ${showSteps ? onboardingSteps() : ''}
    <div class="metrics-grid">
      ${metric({ label: isPrepaid ? 'Available balance' : 'Available credit', value: money(acc.available), sub: isPrepaid ? `Alert threshold ${escapeHtml(moneyText(acc.lowBalanceThreshold))}` : `Limit ${escapeHtml(moneyText(acc.creditLimit))} · Unbilled ${escapeHtml(moneyText(acc.unbilledAmount))}`, ico: 'wallet' })}
      ${metric({ label: 'Messages sent (30 days)', value: num(k.submitted), sub: `${num(k.segments)} billable segments`, ico: 'send' })}
      ${metric({ label: 'Delivery rate', value: `${k.deliveryRate}<span class="metric-unit">%</span>`, sub: `${num(k.delivered)} delivered · ${num(k.failed)} failed · ${num(k.pending)} pending`, ico: 'check', tone: 'success' })}
      ${metric({ label: 'Spend this month', value: money(d.kpisMonth.cost), sub: `Rate ${escapeHtml(moneyText(c.ratePerSegment))} per segment`, ico: 'chart', tone: 'warning' })}
    </div>
    <div class="grid-2-1">
      <div class="card">
        <div class="section-header">Traffic, last 14 days
          <span class="legend"><span><i style="background:var(--primary)"></i>Delivered</span><span><i style="background:#A9BDEB"></i>Other</span></span>
        </div>
        ${trendChart(d.trend)}
      </div>
      <div class="card">
        <div class="section-header">Account</div>
        <dl class="dl">
          <dt>Account</dt><dd>${escapeHtml(c.customer.name)}</dd>
          <dt>Reference</dt><dd class="mono">${escapeHtml(c.customer.reference)}</dd>
          <dt>Status</dt><dd>${statusPill(c.customer.status)}</dd>
          <dt>Billing type</dt><dd style="text-transform:capitalize;">${escapeHtml(c.billingType)}</dd>
          <dt>Rate per segment</dt><dd>${escapeHtml(moneyText(c.ratePerSegment))}</dd>
          <dt>Active sender IDs</dt><dd>${d.senderCount}</dd>
          <dt>Sub-companies</dt><dd>${d.subCount}</dd>
          <dt>Test SMS sent</dt><dd>${num(c.testSummary.total)} <span class="tag tag-test">FREE</span></dd>
        </dl>
      </div>
    </div>
    <div class="card">
      <div class="section-header">Recent messages ${hasPerm('messages') ? `<a href="#" data-go="messages" style="font-size:12.5px;font-weight:600;">View all →</a>` : ''}</div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Message ID</th><th>Mode</th><th>Sender</th><th>Recipient</th><th>Category</th><th class="num">Segs</th><th>Status</th><th>Time</th></tr></thead>
          <tbody>
            ${
              d.recentMessages.length === 0
                ? emptyRow(8, 'No messages yet. Start with a free test SMS.', 'message')
                : d.recentMessages.map((m) => `<tr><td class="mono">${escapeHtml(m.message_id)}</td><td>${modeTag(m.is_test)}</td><td class="mono">${escapeHtml(m.sender_value || '')}</td><td class="mono">${escapeHtml(m.recipient)}</td><td>${escapeHtml(m.category || '')}</td><td class="mono num">${m.segments}</td><td>${statusPill(m.status)}</td><td class="muted">${fmtDate(m.created_at)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
  wireGoButtons(content);
}

// ---------------------------------------------------------------------------
// Test SMS
// ---------------------------------------------------------------------------
async function renderTestSmsTab(content) {
  const [{ senderIds }, { messages }] = await Promise.all([
    api('/api/portal/sender-ids').catch(() => ({ senderIds: [] })),
    hasPerm('messages') ? api('/api/portal/messages?mode=test') : Promise.resolve({ messages: [] })
  ]);
  const c = state.config;
  const t = c.testMode;
  const active = senderIds.filter((s) => s.status === 'active');
  const usage = c.testSummary;
  const usedPct = t.dailyLimitPerCustomer ? Math.min(100, (usage.usedToday / t.dailyLimitPerCustomer) * 100) : 0;
  const maskExample = t.maskStyle === 'per_digit' ? `${t.maskChar.repeat(4)}.${t.maskChar.repeat(2)}` : t.maskChar.repeat(2);
  const maskWhat = t.maskCurrency && t.maskNumbers ? 'Amounts, currencies and all other numbers are'
    : t.maskCurrency ? 'Amounts and currencies are' : t.maskNumbers ? 'Numbers are' : '';

  content.innerHTML = `
    ${pageHeader('Test SMS', 'Try your message on a real phone before you get a live API key. Test SMS are free, clearly labelled, and amounts, numbers and currencies are masked so nobody mistakes them for a real transaction.')}
    ${!t.enabled ? `<div class="callout callout-warning">${icon('lock', 18)}<div><div class="callout-title">Test SMS is turned off</div>Your platform administrator has disabled test mode. Contact your account manager.</div></div>` : ''}
    <div class="callout callout-test">${icon('flask', 18)}<div><div class="callout-title">How test SMS look</div>
      Every test SMS carries <strong>[${escapeHtml(t.label)}]</strong>${t.labelPosition === 'suffix' ? ' at the end' : t.labelPosition === 'both' ? ' at the start and the end' : ' at the start'}.
      ${maskWhat ? `${maskWhat} shown as <span class="mono">${escapeHtml(maskExample)}</span>.` : ''}
      Test SMS are never charged and never appear in your ledger.
    </div></div>
    <div class="grid-2-1">
      <div class="card">
        <form id="t-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">Sender ID</label>
            <select class="form-select" name="senderId" required>
              ${active.length === 0 ? '<option value="">No active sender IDs yet</option>' : active.map((s) => `<option value="${escapeHtml(s.value)}">${escapeHtml(s.value)} · ${s.type === 'numeric' ? 'Number' : 'Company name'}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label">Category</label>
            <select class="form-select" name="category">${categoryOptions('Transactional')}</select>
          </div>
          <div class="form-field full">
            <label class="form-label">Test phone numbers</label>
            <input class="form-input mono" id="t-recipients" placeholder="+251911000001" value="+251911000001" />
            <div class="form-help">Up to ${t.maxRecipientsPerRequest} number(s) per test. Use your own or your team's phones.</div>
          </div>
          <div class="form-field full">
            <label class="form-label">Message</label>
            <textarea class="form-textarea" id="t-text" rows="5" required>Dear customer, your account has been credited with ETB 1,250.00. Your new balance is 8,400 Birr. Ref 77812.</textarea>
            <div class="form-help" id="t-count"></div>
          </div>
          <div class="form-field full">
            <div class="row">
              <button class="btn btn-test" type="submit" ${!t.enabled || active.length === 0 ? 'disabled' : ''}>${icon('flask', 15)}Send test SMS</button>
              <span class="muted">Free · ${t.deliveryMode === 'sandbox' ? 'simulated delivery (no handset)' : 'delivered to the phone with masking'}</span>
            </div>
          </div>
        </form>
      </div>
      <div class="stack">
        <div class="card">
          <div class="section-header">What the recipient sees</div>
          <div class="phone"><div class="phone-screen">
            <div class="phone-sender" id="t-phone-sender">${escapeHtml(active[0]?.value || 'SENDER')}</div>
            <div class="sms-bubble" id="t-preview">…</div>
            <div class="sms-meta" id="t-preview-meta"></div>
          </div></div>
        </div>
        <div class="card">
          <div class="section-header">Today's test allowance</div>
          <div class="row" style="justify-content:space-between;margin-bottom:8px;"><span class="muted">Used today</span><strong>${usage.usedToday} / ${t.dailyLimitPerCustomer || '∞'}</strong></div>
          <div class="progress test"><span style="width:${usedPct}%"></span></div>
          <dl class="dl" style="margin-top:14px;">
            <dt>Total test SMS</dt><dd>${num(usage.total)}</dd>
            <dt>Delivered</dt><dd>${num(usage.delivered)}</dd>
            <dt>Live API key</dt><dd>${c.liveKeyEligible ? '<span class="pill pill-success">Unlocked</span>' : '<span class="pill pill-neutral">After first delivered test</span>'}</dd>
          </dl>
        </div>
      </div>
    </div>
    <div class="card">
      <div class="section-header">Recent test SMS</div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Message ID</th><th>Recipient</th><th>What you typed</th><th>What was sent</th><th>Status</th><th>Time</th></tr></thead>
          <tbody>
            ${messages.length === 0 ? emptyRow(6, 'No test SMS yet.', 'flask') : messages.slice(0, 15).map((m) => `<tr>
              <td class="mono">${escapeHtml(m.message_id)}</td>
              <td class="mono">${escapeHtml(m.recipient)}</td>
              <td style="max-width:280px;">${escapeHtml(m.original_text || '')}</td>
              <td style="max-width:340px;font-family:var(--font-mono);font-size:12px;">${escapeHtml(m.text)}</td>
              <td>${statusPill(m.status)}</td>
              <td class="muted">${fmtDate(m.created_at)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const textEl = document.getElementById('t-text');
  const senderEl = content.querySelector('select[name="senderId"]');
  let timer = null;
  async function updatePreview() {
    try {
      const p = await api('/api/portal/test-sms/preview', { method: 'POST', body: { text: textEl.value } });
      document.getElementById('t-preview').textContent = p.preview;
      document.getElementById('t-preview-meta').textContent = `${p.analysis.encoding.toUpperCase()} · ${p.analysis.segments} segment(s) · ${p.maskedCount} value(s) masked · Free`;
      document.getElementById('t-count').textContent = `${textEl.value.length} characters typed`;
    } catch (err) {
      document.getElementById('t-preview').textContent = err.message;
    }
  }
  textEl.oninput = () => { clearTimeout(timer); timer = setTimeout(updatePreview, 250); };
  senderEl.onchange = () => { document.getElementById('t-phone-sender').textContent = senderEl.value || 'SENDER'; };
  updatePreview();

  document.getElementById('t-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/portal/test-sms/send', {
        method: 'POST',
        body: { senderId: fd.get('senderId'), category: fd.get('category'), recipients: parseRecipients(document.getElementById('t-recipients').value), text: textEl.value }
      });
      showToast(`Test SMS sent to ${res.recipientCount} number(s). No charge.`);
      renderPortal();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

// ---------------------------------------------------------------------------
// Live send
// ---------------------------------------------------------------------------
async function renderSendTab(content) {
  const { senderIds } = await api('/api/portal/sender-ids').catch(() => ({ senderIds: [] }));
  const c = state.config;
  const active = senderIds.filter((s) => s.status === 'active');
  const acc = c.account || {};

  content.innerHTML = `
    ${pageHeader('Send SMS', `Live messages are delivered with your exact text and charged at ${escapeHtml(moneyText(c.ratePerSegment))} per delivered segment.`)}
    ${!c.liveKeyEligible ? `<div class="callout callout-warning">${icon('lock', 18)}<div><div class="callout-title">Live sending is locked</div>${escapeHtml(c.liveKeyBlockedReason)} ${hasPerm('test_sms') ? '<a href="#" data-go="test_sms">Send a test SMS →</a>' : ''}</div></div>` : ''}
    <div class="grid-2-1">
      <div class="card">
        <form id="p-send-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">Sender ID</label>
            <select class="form-select" name="senderId" required>
              ${active.length === 0 ? '<option value="">No active sender IDs</option>' : active.map((s) => `<option value="${escapeHtml(s.value)}">${escapeHtml(s.value)} · ${s.type === 'numeric' ? 'Number' : 'Company name'}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label">Category</label>
            <select class="form-select" name="category">${categoryOptions('Transactional')}</select>
          </div>
          <div class="form-field full">
            <label class="form-label">Recipients</label>
            <textarea class="form-textarea mono" id="p-recipients" rows="3" placeholder="+251911000001, +251911000002">+251911000001</textarea>
            <div class="form-help">Separate numbers with commas, spaces or new lines, or import a file below. Maximum ${num(c.maxRecipientsPerRequest)} per request.</div>
          </div>
          <div class="form-field full">
            <label class="form-label">Import CSV / TXT (optional)</label>
            <input class="form-input" type="file" id="p-file-import" accept=".csv,.txt" style="height:auto;padding:8px;" />
            <div class="form-help" id="p-file-info">Phone numbers found in the file are added to the recipients box.</div>
          </div>
          <div class="form-field full">
            <label class="form-label">Message</label>
            <textarea class="form-textarea" id="p-text" name="text" rows="5" required>Hello from ${escapeHtml(state.user.parentCompanyName)}!</textarea>
          </div>
          <div class="form-field full">
            <button class="btn btn-primary" type="submit" style="width:fit-content;" ${!c.liveKeyEligible ? 'disabled' : ''}>${icon('send', 15)}Send live SMS</button>
          </div>
        </form>
      </div>
      <div class="card">
        <div class="section-header">Cost estimate</div>
        <dl class="dl" id="p-estimate"></dl>
        <div class="callout" style="margin-top:14px;">${icon('info', 16)}<div style="font-size:12.5px;">${c.billingType === 'prepaid' ? 'The estimate is reserved from your balance when you send. Only delivered segments are charged; failed messages are refunded automatically.' : 'Delivered segments are added to your unbilled usage and invoiced on your billing cycle.'}</div></div>
      </div>
    </div>
  `;
  wireGoButtons(content);

  const textEl = document.getElementById('p-text');
  const recEl = document.getElementById('p-recipients');
  function renderEstimate() {
    const seg = estimateSegments(textEl.value);
    const n = parseRecipients(recEl.value).length;
    const total = seg.segments * n * Number(c.ratePerSegment || 0);
    const afterBal = Number(acc.available || 0) - total;
    document.getElementById('p-estimate').innerHTML = `
      <dt>Recipients</dt><dd>${num(n)}</dd>
      <dt>Encoding</dt><dd>${seg.encoding}</dd>
      <dt>Characters</dt><dd>${seg.length}</dd>
      <dt>Segments per SMS</dt><dd>${seg.segments}</dd>
      <dt>Rate per segment</dt><dd>${escapeHtml(moneyText(c.ratePerSegment))}</dd>
      <dt>Estimated cost</dt><dd>${escapeHtml(moneyText(total))}</dd>
      <dt>${c.billingType === 'prepaid' ? 'Balance after' : 'Credit after'}</dt><dd style="color:${afterBal < 0 ? 'var(--danger)' : 'inherit'}">${escapeHtml(moneyText(afterBal))}</dd>`;
  }
  textEl.oninput = renderEstimate;
  recEl.oninput = renderEstimate;
  renderEstimate();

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
    const imported = [...new Set(nums)];
    recEl.value = imported.join(', ');
    document.getElementById('p-file-info').textContent = `Imported ${imported.length} numbers from ${file.name}`;
    renderEstimate();
  };

  document.getElementById('p-send-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/portal/sms/send', {
        method: 'POST',
        body: { senderId: fd.get('senderId'), category: fd.get('category'), recipients: parseRecipients(recEl.value), text: textEl.value }
      });
      showToast(`Sent ${res.recipientCount} message(s) as ${res.parentCompanyName}`);
      goTo('messages');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

// ---------------------------------------------------------------------------
// Message logs
// ---------------------------------------------------------------------------
async function renderMessagesTab(content) {
  const { messages } = await api('/api/portal/messages');
  content.innerHTML = `
    ${pageHeader('Message logs', 'Every live and test message sent from the portal or with your API keys.', `<a class="btn btn-secondary" href="/api/portal/messages?format=csv">${icon('download', 15)}Export CSV</a>`)}
    <div class="card">
      <div class="toolbar">
        <div class="toolbar-left">
          <input class="form-input" id="pm-search" placeholder="Search recipient, sender or ID" style="width:240px;" />
          <select class="form-select" id="pm-mode" style="width:130px;"><option value="">All modes</option><option value="live">Live</option><option value="test">Test</option></select>
          <select class="form-select" id="pm-status" style="width:140px;">
            <option value="">All statuses</option>
            <option value="delivered">Delivered</option><option value="submitted">Submitted</option><option value="queued">Queued</option><option value="failed">Failed</option><option value="rejected">Rejected</option><option value="unknown">Unknown</option>
          </select>
          <select class="form-select" id="pm-cat" style="width:150px;"><option value="">All categories</option>${categoryOptions()}</select>
          <input class="form-input mono" type="date" id="pm-from" style="width:150px;" />
          <input class="form-input mono" type="date" id="pm-to" style="width:150px;" />
          <button class="btn btn-secondary btn-sm" id="pm-reset">Reset</button>
        </div>
        <span class="muted"><span id="pm-count">${messages.length}</span> messages</span>
      </div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>Message ID</th><th>Mode</th><th>Sender</th><th>Recipient</th><th>Category</th><th class="num">Segs</th><th class="num">Charged</th><th>Status</th><th>Time</th><th></th></tr></thead>
          <tbody id="pm-tbody"></tbody>
        </table>
      </div>
    </div>
  `;
  const ids = ['pm-search', 'pm-mode', 'pm-status', 'pm-cat', 'pm-from', 'pm-to'];
  function renderRows() {
    const q = document.getElementById('pm-search').value.trim().toLowerCase();
    const mode = document.getElementById('pm-mode').value;
    const st = document.getElementById('pm-status').value;
    const cat = document.getElementById('pm-cat').value;
    const from = document.getElementById('pm-from').value;
    const to = document.getElementById('pm-to').value;
    const filtered = messages.filter((m) => {
      if (mode === 'test' && !m.is_test) return false;
      if (mode === 'live' && m.is_test) return false;
      if (st && m.status !== st) return false;
      if (cat && m.category !== cat) return false;
      if (from && m.created_at < from) return false;
      if (to && m.created_at > to + 'T23:59:59.999Z') return false;
      if (q && !`${m.message_id} ${m.recipient} ${m.sender_value || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
    document.getElementById('pm-count').textContent = filtered.length;
    document.getElementById('pm-tbody').innerHTML =
      filtered.length === 0
        ? emptyRow(10, 'No messages match these filters.', 'search')
        : filtered
            .map(
              (m) => `<tr>
                <td class="mono">${escapeHtml(m.message_id)}</td>
                <td>${modeTag(m.is_test)}</td>
                <td class="mono">${escapeHtml(m.sender_value || '')}</td>
                <td class="mono">${escapeHtml(m.recipient)}</td>
                <td>${escapeHtml(m.category || '')}</td>
                <td class="mono num">${m.segments}</td>
                <td class="mono num">${m.is_test ? '<span class="muted">Free</span>' : Number(m.billed_amount || m.reserved_amount || 0).toFixed(2)}</td>
                <td>${statusPill(m.status)}</td>
                <td class="muted">${fmtDate(m.created_at)}</td>
                <td>${['accepted', 'queued', 'submitted', 'unknown', 'failed'].includes(m.status) ? `<button class="btn btn-sm btn-secondary" data-portal-retry="${m.id}">${icon('refresh', 13)}Resend</button>` : ''}</td>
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
  ids.forEach((id) => { const el = document.getElementById(id); el.oninput = renderRows; el.onchange = renderRows; });
  document.getElementById('pm-reset').onclick = () => { ids.forEach((id) => { document.getElementById(id).value = ''; }); renderRows(); };
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------
function keyRow(app, env, key, canManage, liveEligible) {
  const isTest = env === 'test';
  const lockedLive = !isTest && !liveEligible;
  return `
    <div class="key-row">
      ${isTest ? '<span class="tag tag-test">TEST</span>' : '<span class="tag tag-live">LIVE</span>'}
      ${key
        ? `<span class="mono" title="${escapeHtml(key.api_key)}">${escapeHtml(key.api_key)}</span>
           <span class="muted nowrap">secret ••••${escapeHtml(key.last4)} · ${fmtDate(key.generated_at)}</span>
           ${copyButton(key.api_key)}
           ${canManage ? `<button class="btn btn-sm btn-secondary" data-gen="${app.id}" data-env="${env}">${icon('refresh', 13)}Roll</button>
           <button class="btn btn-sm btn-ghost" data-revoke="${key.id}" data-app="${app.id}" title="Revoke">Revoke</button>` : ''}`
        : `<span class="muted" style="flex:1;">${isTest ? 'No active test key' : lockedLive ? 'Locked until your first test SMS is delivered' : 'No live key yet'}</span>
           ${canManage ? `<button class="btn btn-sm ${isTest ? 'btn-secondary' : 'btn-primary'}" data-gen="${app.id}" data-env="${env}" ${lockedLive ? 'disabled' : ''}>${icon(lockedLive ? 'lock' : 'plus', 13)}Generate ${isTest ? 'test' : 'live'} key</button>` : ''}`}
    </div>`;
}

function showSecretModal(creds, onDone) {
  const isTest = creds.environment === 'test' || creds.testFlag;
  openModal({
    title: `${isTest ? 'Test' : 'Live'} API key created`,
    bodyHtml: `
      <div class="callout ${isTest ? 'callout-test' : 'callout-warning'}">${icon(isTest ? 'flask' : 'alert', 18)}<div>${isTest
        ? 'This is a <strong>test</strong> key. Messages sent with it are free, labelled as test and masked.'
        : 'This is a <strong>live</strong> key. Messages sent with it are delivered as typed and charged to your account.'} Copy the secret now. It is shown only once.</div></div>
      <div class="secret-label">API key</div>
      <div class="secret-box">${escapeHtml(creds.apiKey)}</div>
      <div class="secret-label">API secret</div>
      <div class="secret-box">${escapeHtml(creds.apiSecret)}</div>
      <div class="secret-label">Example request</div>
      <div class="secret-box" style="white-space:pre-wrap;">curl -X POST ${escapeHtml(location.origin)}/v1/sms/bulk \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${escapeHtml(creds.apiKey)}" \\
  -H "x-api-secret: &lt;secret&gt;" \\
  -d '{"senderId":"SENDER","recipients":["+2519..."],"text":"Hello"}'</div>
    `,
    footerHtml: `${copyButton(creds.apiKey, 'Copy key')}${copyButton(creds.apiSecret, 'Copy secret')}<button class="btn btn-primary" id="sec-ok">I have saved it</button>`,
    onMount(close) {
      wireCopyButtons(document.getElementById('modal-root'));
      document.getElementById('sec-ok').onclick = () => { close(); if (onDone) onDone(); };
    }
  });
}

async function renderApiKeysTab(content) {
  const data = await api('/api/portal/api-keys');
  const { canCreateApi, applications, liveKeyEligible, liveKeyBlockedReason } = data;

  content.innerHTML = `
    ${pageHeader('API keys', 'Each application has a separate <strong>test</strong> key (<span class="mono">ak_test_…</span>, free and masked) and <strong>live</strong> key (<span class="mono">ak_live_…</span>, real delivery, billed).',
      canCreateApi ? `<button class="btn btn-primary" id="p-new-api">${icon('plus', 15)}New application</button>` : '')}
    ${!canCreateApi ? `<div class="callout callout-info">${icon('info', 18)}<div>API keys for your company are issued by the platform administrator. You can view them here.</div></div>` : ''}
    ${canCreateApi && !liveKeyEligible ? `<div class="callout callout-test">${icon('flask', 18)}<div><div class="callout-title">Live keys are locked</div>${escapeHtml(liveKeyBlockedReason)} ${hasPerm('test_sms') ? '<a href="#" data-go="test_sms">Send a test SMS →</a>' : ''}</div></div>` : ''}
    ${
      applications.length === 0
        ? `<div class="card empty-state">${icon('key', 26)}<div style="font-weight:600;color:var(--text);margin-bottom:4px;">No applications yet</div>Create an application to get a test key and start integrating.</div>`
        : applications
            .map(
              (a) => `
      <div class="card">
        <div class="section-header">
          <span>${escapeHtml(a.name)} <span class="muted" style="font-weight:500;">· ${escapeHtml(a.default_category)} · ${escapeHtml(a.customer_name || '')}</span></span>
          ${statusPill(a.status)}
        </div>
        <div class="stack" style="gap:8px;">
          ${keyRow(a, 'test', a.test_key, canCreateApi, liveKeyEligible)}
          ${keyRow(a, 'live', a.live_key, canCreateApi, liveKeyEligible)}
        </div>
      </div>`
            )
            .join('')
    }
  `;
  wireGoButtons(content);
  wireCopyButtons(content);

  content.querySelectorAll('[data-gen]').forEach((b) => {
    b.onclick = async () => {
      try {
        const res = await api(`/api/portal/api-keys/${b.dataset.gen}/keys`, { method: 'POST', body: { environment: b.dataset.env } });
        showSecretModal(res.credentials, () => renderApiKeysTab(content));
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });
  content.querySelectorAll('[data-revoke]').forEach((b) => {
    b.onclick = async () => {
      if (!window.confirm('Revoke this key? Requests using it will be rejected immediately.')) return;
      try {
        await api(`/api/portal/api-keys/${b.dataset.app}/keys/${b.dataset.revoke}/revoke`, { method: 'POST', body: {} });
        showToast('Key revoked');
        renderApiKeysTab(content);
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
  });

  const btn = document.getElementById('p-new-api');
  if (btn) {
    btn.onclick = () => {
      openModal({
        title: 'New API application',
        bodyHtml: `
          <div class="form-grid">
            <div class="form-field full"><label class="form-label">Application name</label><input class="form-input" id="pa-name" placeholder="e.g. Core banking alerts" required /></div>
            <div class="form-field"><label class="form-label">Default category</label><select class="form-select" id="pa-cat">${categoryOptions('Transactional')}</select></div>
            <div class="form-field"><label class="form-label">First key</label>
              <select class="form-select" id="pa-env"><option value="test">Test key (free, masked)</option><option value="live" ${liveKeyEligible ? '' : 'disabled'}>Live key (billed)${liveKeyEligible ? '' : ' · locked'}</option></select>
            </div>
          </div>
        `,
        footerHtml: `<button class="btn btn-secondary" id="pa-cancel">Cancel</button><button class="btn btn-primary" id="pa-save">Create application</button>`,
        onMount(close) {
          document.getElementById('pa-cancel').onclick = close;
          document.getElementById('pa-save').onclick = async () => {
            try {
              const res = await api('/api/portal/api-keys', {
                method: 'POST',
                body: {
                  name: document.getElementById('pa-name').value,
                  defaultCategory: document.getElementById('pa-cat').value,
                  environment: document.getElementById('pa-env').value
                }
              });
              close();
              showSecretModal(res.credentials, () => renderApiKeysTab(content));
            } catch (err) {
              showToast(err.message, 'error');
            }
          };
        }
      });
    };
  }
}

// ---------------------------------------------------------------------------
// Sender IDs
// ---------------------------------------------------------------------------
async function renderSendersTab(content) {
  const { senderIds } = await api('/api/portal/sender-ids');
  content.innerHTML = `
    ${pageHeader('Sender IDs', 'The names or numbers your messages come from. New requests are reviewed by the platform team.', `<button class="btn btn-primary" id="p-req-sid">${icon('plus', 15)}Request sender ID</button>`)}
    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Sender ID</th><th>Type</th><th>Company</th><th>Status</th><th>Activated</th></tr></thead>
          <tbody>
            ${
              senderIds.length === 0
                ? emptyRow(5, 'No sender IDs yet.', 'badge')
                : senderIds.map((s) => `<tr><td class="mono"><strong>${escapeHtml(s.value)}</strong></td><td>${s.type === 'numeric' ? 'Number' : 'Company name'}</td><td>${escapeHtml(s.company_name)}</td><td>${statusPill(s.status)}</td><td class="muted">${fmtDate(s.activated_at)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
  document.getElementById('p-req-sid').onclick = () => {
    openModal({
      title: 'Request a sender ID',
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field"><label class="form-label">Type</label><select class="form-select" id="psid-type"><option value="alphanumeric">Company name (1–11 characters)</option><option value="numeric">Number (4–15 digits)</option></select></div>
          <div class="form-field"><label class="form-label">Value</label><input class="form-input mono" id="psid-val" placeholder="MYBRAND or 6301" /></div>
          <div class="form-field full"><label class="form-label">Notes for the reviewer</label><input class="form-input" id="psid-notes" placeholder="Optional" /></div>
        </div>
      `,
      footerHtml: `<button class="btn btn-secondary" id="psid-cancel">Cancel</button><button class="btn btn-primary" id="psid-save">Submit request</button>`,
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

// ---------------------------------------------------------------------------
// Sub-companies
// ---------------------------------------------------------------------------
async function renderSubsTab(content) {
  const { subCustomers } = await api('/api/portal/sub-customers');
  content.innerHTML = `
    ${pageHeader('Sub-companies', `Branches and subsidiaries that send under ${escapeHtml(state.user.parentCompanyName)}. They share your ${escapeHtml(state.config.billingType)} account and rate.`, `<button class="btn btn-primary" id="p-add-sub">${icon('plus', 15)}Add sub-company</button>`)}
    <div class="card">
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Reference</th><th>Name</th><th>TIN</th><th>City</th><th>Billing</th><th class="num">Sender IDs</th><th>Status</th></tr></thead>
          <tbody>
            ${
              subCustomers.length === 0
                ? emptyRow(7, 'No sub-companies yet.', 'building')
                : subCustomers.map((s) => `<tr><td class="mono">${escapeHtml(s.reference)}</td><td><strong>${escapeHtml(s.name)}</strong></td><td class="mono">${escapeHtml(s.tin)}</td><td>${escapeHtml(s.city || '—')}</td><td style="text-transform:capitalize;">${escapeHtml(s.billing_type)} (shared)</td><td class="mono num">${s.sender_ids_count}</td><td>${statusPill(s.status)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
  document.getElementById('p-add-sub').onclick = () => {
    openModal({
      title: 'Add sub-company',
      bodyHtml: `
        <div class="form-grid">
          <div class="form-field"><label class="form-label">Name</label><input class="form-input" id="ps-name" required /></div>
          <div class="form-field"><label class="form-label">TIN</label><input class="form-input mono" id="ps-tin" required /></div>
          <div class="form-field"><label class="form-label">City</label><input class="form-input" id="ps-city" /></div>
          <div class="form-field"><label class="form-label">Country</label><input class="form-input" id="ps-country" value="Ethiopia" /></div>
        </div>
        <div class="callout" style="margin-top:14px;">${icon('info', 16)}<div style="font-size:12.5px;">Sub-companies are billed through your ${escapeHtml(state.config.billingType)} account at ${escapeHtml(moneyText(state.config.ratePerSegment))} per segment.</div></div>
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

// ---------------------------------------------------------------------------
// Billing & ledger
// ---------------------------------------------------------------------------
const LEDGER_LABELS = {
  purchase: 'Top-up',
  reservation: 'Reserved for sending',
  release: 'Released (not delivered)',
  delivery_deduction: 'Delivered charge',
  adjustment: 'Adjustment',
  invoice_issue: 'Invoice issued',
  payment: 'Payment',
  writeoff: 'Write-off',
  refund: 'Refund'
};

async function renderBillingTab(content) {
  const d = await api('/api/portal/billing');
  const c = d.config;
  const acc = c.account || {};
  const isPrepaid = c.billingType === 'prepaid';

  content.innerHTML = `
    ${pageHeader('Billing & ledger', 'Your balance, rate and every movement on your account, exactly as recorded by the platform. Test SMS are free and never appear here.')}
    <div class="metrics-grid">
      ${isPrepaid
        ? metric({ label: 'Current balance', value: money(acc.balance), sub: acc.lowBalance ? '<span style="color:var(--warning);font-weight:600;">Below alert threshold</span>' : `Alert at ${escapeHtml(moneyText(acc.lowBalanceThreshold))}`, ico: 'wallet' })
        : metric({ label: 'Available credit', value: money(acc.available), sub: `Credit limit ${escapeHtml(moneyText(acc.creditLimit))}`, ico: 'wallet' })}
      ${isPrepaid
        ? metric({ label: 'Reserved for pending SMS', value: money(d.summary.reserved), sub: 'Returned if not delivered', ico: 'lock', tone: 'warning' })
        : metric({ label: 'Unbilled usage', value: money(acc.unbilledAmount), sub: `Invoiced on day ${acc.cycleDay} of the month`, ico: 'lock', tone: 'warning' })}
      ${metric({ label: 'Spend this month', value: money(d.summary.monthSpend), sub: `${num(d.summary.monthSegments)} delivered segments`, ico: 'chart', tone: 'success' })}
      ${metric({ label: 'Outstanding invoices', value: money(d.summary.outstandingInvoices), sub: `${d.invoices.length} invoice(s) on file`, ico: 'list', tone: 'danger' })}
    </div>
    <div class="grid-2-1">
      <div class="card">
        <div class="tabs" style="margin-bottom:14px;">
          <button class="tab ${state.billingTab === 'ledger' ? 'active' : ''}" data-btab="ledger">Ledger (${d.ledger.length})</button>
          <button class="tab ${state.billingTab === 'invoices' ? 'active' : ''}" data-btab="invoices">Invoices (${d.invoices.length})</button>
          <button class="tab ${state.billingTab === 'payments' ? 'active' : ''}" data-btab="payments">Payments (${d.payments.length})</button>
        </div>
        <div id="b-pane"></div>
      </div>
      <div class="card">
        <div class="section-header">Account terms</div>
        <dl class="dl">
          <dt>Billing type</dt><dd style="text-transform:capitalize;">${escapeHtml(c.billingType)}</dd>
          <dt>Currency</dt><dd>${escapeHtml(c.currency)}</dd>
          <dt>Rate per segment</dt><dd>${escapeHtml(moneyText(c.ratePerSegment))}</dd>
          <dt>Rate effective from</dt><dd>${c.rateEffectiveFrom ? escapeHtml(String(c.rateEffectiveFrom).slice(0, 10)) : '—'}</dd>
          <dt>${escapeHtml(c.taxLabel)}</dt><dd>${c.taxRate}%</dd>
          ${isPrepaid ? `<dt>Low-balance alert</dt><dd>${escapeHtml(moneyText(acc.lowBalanceThreshold))}</dd>` : `<dt>Credit limit</dt><dd>${escapeHtml(moneyText(acc.creditLimit))}</dd><dt>Billing day</dt><dd>${acc.cycleDay}</dd>`}
          <dt>Account status</dt><dd>${statusPill(acc.status || 'active')}</dd>
        </dl>
        <div class="callout" style="margin-top:16px;">${icon('info', 16)}<div style="font-size:12.5px;">Only delivered segments are charged. ${isPrepaid ? 'Funds are reserved when you send and released automatically if a message fails.' : 'Delivered usage is invoiced each billing cycle.'}</div></div>
      </div>
    </div>
  `;

  function renderPane() {
    const pane = document.getElementById('b-pane');
    if (state.billingTab === 'ledger') {
      pane.innerHTML = `
        <div class="toolbar">
          <div class="toolbar-left">
            <select class="form-select" id="bl-type" style="width:210px;"><option value="">All entry types</option>${Object.entries(LEDGER_LABELS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
          </div>
          <a class="btn btn-secondary btn-sm" href="/api/portal/billing?format=csv">${icon('download', 14)}Export CSV</a>
        </div>
        <div class="table-wrap table-wrap-tall">
          <table class="data-table">
            <thead><tr><th>Date</th><th>Entry</th><th class="num">Amount</th><th class="num">Balance after</th></tr></thead>
            <tbody id="bl-body"></tbody>
          </table>
        </div>`;
      const typeEl = document.getElementById('bl-type');
      const draw = () => {
        const rows = d.ledger.filter((l) => !typeEl.value || l.type === typeEl.value);
        document.getElementById('bl-body').innerHTML = rows.length === 0
          ? emptyRow(4, 'No ledger entries yet.', 'wallet')
          : rows.map((l) => `<tr>
              <td class="muted nowrap">${fmtDate(l.created_at)}</td>
              <td><div style="font-weight:600;">${escapeHtml(l.affects_balance === false ? 'Charge settled' : (LEDGER_LABELS[l.type] || l.type))}</div>
                <div class="muted" style="font-size:12.5px;">${escapeHtml(l.affects_balance === false ? `${l.reason || 'Delivered'} · paid from reservation` : (l.reason || ''))}${l.reference_id ? ` · <span class="mono">${escapeHtml(l.reference_id)}</span>` : ''}</div></td>
              ${l.affects_balance === false
                ? `<td class="mono num muted" title="Already deducted when the SMS was reserved">${Math.abs(l.amount).toFixed(2)}</td>`
                : `<td class="mono num" style="color:${l.amount < 0 ? 'var(--danger)' : 'var(--success)'};">${l.amount < 0 ? '−' : '+'}${Math.abs(l.amount).toFixed(2)}</td>`}
              <td class="mono num">${Number(l.balance_after).toFixed(2)}</td>
            </tr>`).join('');
      };
      typeEl.onchange = draw;
      draw();
    } else if (state.billingTab === 'invoices') {
      pane.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Invoice</th><th>Period</th><th class="num">Total</th><th class="num">Paid</th><th>Due</th><th>Status</th></tr></thead>
            <tbody>${d.invoices.length === 0 ? emptyRow(6, 'No invoices yet.', 'list') : d.invoices.map((i) => `<tr><td class="mono">${escapeHtml(i.invoice_no)}</td><td class="mono">${escapeHtml(i.period_start)} → ${escapeHtml(i.period_end)}</td><td class="mono num">${Number(i.total).toFixed(2)}</td><td class="mono num">${Number(i.paid_amount).toFixed(2)}</td><td class="mono">${escapeHtml(i.due_date)}</td><td>${statusPill(i.status)}</td></tr>`).join('')}</tbody>
          </table>
        </div>`;
    } else {
      pane.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Payment</th><th>Date</th><th>Method</th><th>Reference</th><th class="num">Amount</th><th>Status</th></tr></thead>
            <tbody>${d.payments.length === 0 ? emptyRow(6, 'No payments recorded yet.', 'wallet') : d.payments.map((p) => `<tr><td class="mono">${escapeHtml(p.payment_no)}</td><td class="muted">${escapeHtml(String(p.paid_at).slice(0, 10))}</td><td>${escapeHtml(p.method)}</td><td class="mono">${escapeHtml(p.reference || '')}</td><td class="mono num">${Number(p.amount).toFixed(2)}</td><td>${statusPill(p.status)}</td></tr>`).join('')}</tbody>
          </table>
        </div>`;
    }
  }
  content.querySelectorAll('[data-btab]').forEach((b) => {
    b.onclick = () => {
      state.billingTab = b.dataset.btab;
      content.querySelectorAll('[data-btab]').forEach((x) => x.classList.toggle('active', x === b));
      renderPane();
    };
  });
  renderPane();
}

// ---------------------------------------------------------------------------
// Usage & KPIs
// ---------------------------------------------------------------------------
function rangeDates(range) {
  const to = new Date();
  if (range === 'month') return { from: `${to.toISOString().slice(0, 7)}-01`, to: to.toISOString().slice(0, 10) };
  const days = range === '7d' ? 6 : range === '90d' ? 89 : 29;
  return { from: new Date(Date.now() - days * 86400000).toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

async function renderReportsTab(content) {
  const { from, to } = rangeDates(state.reportRange);
  const qs = `dateFrom=${from}&dateTo=${to}`;
  const d = await api(`/api/portal/reports?${qs}`);
  const k = d.kpis;

  content.innerHTML = `
    ${pageHeader('Usage & KPIs', `Live traffic from ${escapeHtml(d.from)} to ${escapeHtml(d.to)}. Test SMS are counted separately and are never billed.`,
      `<div class="segmented" id="r-range">
        ${[['7d', '7 days'], ['30d', '30 days'], ['month', 'This month'], ['90d', '90 days']].map(([v, l]) => `<button data-range="${v}" class="${state.reportRange === v ? 'active' : ''}">${l}</button>`).join('')}
      </div>
      <a class="btn btn-secondary" href="/api/portal/reports?${qs}&format=csv">${icon('download', 15)}Export CSV</a>`)}
    <div class="metrics-grid cols-5">
      ${metric({ label: 'Submitted', value: num(k.submitted), sub: `${num(k.pending)} still pending`, ico: 'send' })}
      ${metric({ label: 'Delivered', value: num(k.delivered), sub: `${num(k.segments)} billable segments`, ico: 'check', tone: 'success' })}
      ${metric({ label: 'Delivery rate', value: `${k.deliveryRate}<span class="metric-unit">%</span>`, sub: `${num(k.failed)} failed or rejected`, ico: 'chart', tone: k.deliveryRate >= 95 || !k.submitted ? 'success' : 'warning' })}
      ${metric({ label: 'Cost', value: money(k.cost), sub: `Avg ${escapeHtml(moneyText(k.avgCostPerDelivered))} per delivered SMS`, ico: 'wallet', tone: 'warning' })}
      ${metric({ label: 'Test SMS', value: num(k.testMessages), sub: 'Free · not billed', ico: 'flask', tone: 'test' })}
    </div>
    <div class="grid-1-1">
      <div class="card">
        <div class="section-header">By category</div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Category</th><th class="num">Submitted</th><th class="num">Delivered</th><th style="width:30%;">Delivery</th><th class="num">Cost</th></tr></thead>
          <tbody>${d.byCategory.length === 0 ? emptyRow(5, 'No live traffic in this period.', 'chart') : d.byCategory.map((r) => {
            const pct = r.submitted ? Math.round((r.delivered / r.submitted) * 100) : 0;
            return `<tr><td><strong>${escapeHtml(r.category)}</strong></td><td class="mono num">${num(r.submitted)}</td><td class="mono num">${num(r.delivered)}</td><td><div class="progress success"><span style="width:${pct}%"></span></div></td><td class="mono num">${Number(r.cost).toFixed(2)}</td></tr>`;
          }).join('')}</tbody>
        </table></div>
      </div>
      <div class="card">
        <div class="section-header">By sender ID</div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Sender ID</th><th class="num">Submitted</th><th class="num">Delivered</th><th class="num">Rate</th><th class="num">Cost</th></tr></thead>
          <tbody>${d.bySender.length === 0 ? emptyRow(5, 'No live traffic in this period.', 'badge') : d.bySender.map((r) => `<tr><td class="mono"><strong>${escapeHtml(r.sender_id || '—')}</strong></td><td class="mono num">${num(r.submitted)}</td><td class="mono num">${num(r.delivered)}</td><td class="mono num">${r.submitted ? Math.round((r.delivered / r.submitted) * 100) : 0}%</td><td class="mono num">${Number(r.cost).toFixed(2)}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
    </div>
    <div class="card">
      <div class="section-header">Daily usage</div>
      <div class="table-wrap table-wrap-tall">
        <table class="data-table">
          <thead><tr><th>Day</th><th class="num">Submitted</th><th class="num">Delivered</th><th class="num">Failed</th><th class="num">Pending</th><th class="num">Delivery %</th><th class="num">Billable segs</th><th class="num">Cost (${escapeHtml(d.currency)})</th><th class="num">Test SMS</th></tr></thead>
          <tbody>
            ${
              d.rows.length === 0
                ? emptyRow(9, 'No traffic in this period.', 'chart')
                : d.rows.map((r) => `<tr><td class="mono">${escapeHtml(r.day)}</td><td class="mono num">${num(r.submitted)}</td><td class="mono num">${num(r.delivered)}</td><td class="mono num">${num(r.failed)}</td><td class="mono num">${num(r.pending)}</td><td class="mono num">${r.delivery_rate}%</td><td class="mono num">${num(r.billable_segments)}</td><td class="mono num">${Number(r.cost).toFixed(2)}</td><td class="mono num">${num(r.test_messages)}</td></tr>`).join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;
  content.querySelectorAll('[data-range]').forEach((b) => {
    b.onclick = () => { state.reportRange = b.dataset.range; renderReportsTab(content); };
  });
}

renderPortal();
