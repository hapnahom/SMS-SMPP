import { api, escapeHtml, fmtDate, showToast, statusPill } from './api.js';
import { icon } from './icons.js';
import { renderCustomersList, renderCustomerDetail, openAddCustomerModal } from './views/customers.js';
import { renderSenderIdsList, renderSenderIdDetail } from './views/senderIds.js';
import { renderSmsConfig, renderSmsWorkspace } from './views/smsConfig.js';
import { renderBilling } from './views/billing.js';
import { renderReports, renderUsersAndRoles, renderAuditAndJobs } from './views/admin.js';
import { renderProfile } from './views/profile.js';

const state = {
  user: null,
  theme: localStorage.getItem('sms_theme') || 'light',
  sidebarCollapsed: localStorage.getItem('sms_sidebar_collapsed') === 'true',
  mobileNavOpen: false,
  customerTab: 'companies',
  smsConfigTab: 'apps',
  billingTab: 'dashboard'
};

if (state.theme === 'dark') {
  document.documentElement.setAttribute('data-theme', 'dark');
}

function can(permKey) {
  if (!state.user) return false;
  if (state.user.roleSlug === 'super_admin') return true;
  return (state.user.permissions || []).includes(permKey);
}

function navigate(path) {
  if (window.location.pathname !== path) {
    window.history.pushState({}, '', path);
  }
  renderApp();
}

window.addEventListener('popstate', () => renderApp());

async function renderOverview(container) {
  const data = await api('/api/overview');
  const { metrics, topCompanies = [], recentApis = [], smppRoutes = [], recentSms = [] } = data;

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Executive Dashboard</h1>
      <div class="actions-row">
        ${can('customer:write') ? `<button class="btn btn-secondary" id="ov-add-cust">+ Add Company / Customer</button>` : ''}
        ${can('sms:read') ? `<button class="btn btn-primary" id="ov-send-sms">Bulk SMS & Logs →</button>` : ''}
      </div>
    </div>

    <div class="metrics-grid">
      <div class="metric-card" data-nav="/customers">
        <div class="metric-label">Parent Companies / Sub-Companies</div>
        <div class="metric-value">${metrics.customersCount} <span class="muted" style="font-size:15px;">(+${metrics.subCompaniesCount} sub)</span></div>
        <div class="metric-sub">${metrics.activeCustomers} active parent companies</div>
      </div>
      <div class="metric-card" data-nav="/sender-ids">
        <div class="metric-label">Active Sender IDs</div>
        <div class="metric-value">${metrics.activeSenderIds}</div>
        <div class="metric-sub">${metrics.pendingSenderIds} pending review</div>
      </div>
      <div class="metric-card" data-nav="/sms-config">
        <div class="metric-label">Active API Applications</div>
        <div class="metric-value">${metrics.activeApps}</div>
        <div class="metric-sub">${metrics.lowBalanceCount} low-balance alerts</div>
      </div>
      <div class="metric-card" data-nav="/sms">
        <div class="metric-label">SMS Traffic & Delivery Rate</div>
        <div class="metric-value">${metrics.totalSms} <span class="muted" style="font-size:15px;">(${metrics.deliveryRate}%)</span></div>
        <div class="metric-sub">${metrics.deliveredSms} delivered · ${metrics.failedSms} failed · ${metrics.unknownSms} unknown</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="toolbar">
          <h3 class="section-header" style="margin:0;">Top Companies by Usage</h3>
          <a href="/reports" class="spa-link">Full reports →</a>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Parent Company</th><th>Submitted</th><th>Delivered</th><th>Failed</th><th>Billable Segs</th><th>Rate %</th></tr></thead>
            <tbody>
              ${
                topCompanies.length === 0
                  ? `<tr><td colspan="6" class="empty-state">No SMS traffic recorded yet.</td></tr>`
                  : topCompanies
                      .map((c) => {
                        const rate = c.delivered_sms + c.failed_sms > 0 ? ((c.delivered_sms / (c.delivered_sms + c.failed_sms)) * 100).toFixed(1) : '0.0';
                        return `
                          <tr class="clickable" data-nav="/customers/${c.company_id}">
                            <td><strong>${escapeHtml(c.company_name)}</strong><div class="muted mono">${escapeHtml(c.reference)}</div></td>
                            <td class="mono">${c.total_sms}</td>
                            <td class="mono">${c.delivered_sms}</td>
                            <td class="mono">${c.failed_sms}</td>
                            <td class="mono">${c.billable_segments}</td>
                            <td class="mono">${rate}%</td>
                          </tr>
                        `;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <h3 class="section-header" style="margin:0;">Recently Created APIs</h3>
          <a href="/sms-config" class="spa-link">Manage APIs →</a>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Application</th><th>Parent Company</th><th>API Key</th><th>Mode</th><th>Status</th><th>Created</th></tr></thead>
            <tbody>
              ${
                recentApis.length === 0
                  ? `<tr><td colspan="6" class="empty-state">No API applications created yet.</td></tr>`
                  : recentApis
                      .map(
                        (a) => `
                  <tr>
                    <td><strong>${escapeHtml(a.name)}</strong><div class="muted">${escapeHtml(a.type)}</div></td>
                    <td>${escapeHtml(a.parent_company_name || a.customer_name)}</td>
                    <td class="mono">${a.api_key ? escapeHtml(a.api_key.slice(0, 16) + '...') : '—'}</td>
                    <td>${a.test_flag ? '<span class="tag tag-test">TEST</span>' : '<span class="tag tag-live">LIVE</span>'}</td>
                    <td>${statusPill(a.status)}</td>
                    <td class="muted">${fmtDate(a.created_at)}</td>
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
          <h3 class="section-header" style="margin:0;">Operational Alerts</h3>
          <a href="/audit" class="spa-link">Jobs & Audit →</a>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;padding:8px 10px;border:1px solid var(--border);border-radius:6px;">
            <span>Pending Unknown DLRs</span>
            <strong class="mono">${metrics.unknownSms}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;padding:8px 10px;border:1px solid var(--border);border-radius:6px;">
            <span>Low-Balance Prepaid Accounts</span>
            <strong class="mono">${metrics.lowBalanceCount}</strong>
          </div>
          <div style="display:flex;justify-content:space-between;padding:8px 10px;border:1px solid var(--border);border-radius:6px;">
            <span>Pending Sender ID Approvals</span>
            <strong class="mono">${metrics.pendingSenderIds}</strong>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <h3 class="section-header" style="margin:0;">SMPP Gateway Status</h3>
          <a href="/sms-config" class="spa-link">Configure →</a>
        </div>
        ${
          smppRoutes.length === 0
            ? `<div class="muted">No external SMPP routes configured. Messages are delivered through the built-in sandbox simulator until an SMPP route is bound.</div>`
            : smppRoutes
                .map(
                  (r) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);">
                <div>
                  <span class="dot ${r.liveBound ? 'dot-green' : r.enabled ? 'dot-amber' : 'dot-red'}"></span>
                  <strong>${escapeHtml(r.name)}</strong>
                  <span class="muted mono">${escapeHtml(r.host)}:${r.port}</span>
                </div>
                ${statusPill(r.liveBound ? 'bound' : r.status)}
              </div>
            `
                )
                .join('')
        }
      </div>
    </div>

    <div class="card">
      <div class="toolbar">
        <h3 class="section-header" style="margin:0;">Recent SMS Activity</h3>
        <a href="/sms" class="spa-link">View all logs →</a>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Message ID</th><th>Parent Company</th><th>Sub-Company</th><th>Sender ID</th><th>Recipient</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>
            ${
              recentSms.length === 0
                ? `<tr><td colspan="7" class="empty-state">No SMS messages recorded yet.</td></tr>`
                : recentSms
                    .map(
                      (m) => `
                <tr>
                  <td class="mono">${escapeHtml(m.message_id)}</td>
                  <td><strong>${escapeHtml(m.parent_company_name || m.customer_name || '—')}</strong></td>
                  <td class="muted">${escapeHtml(m.company_name || '—')}</td>
                  <td class="mono"><strong>${escapeHtml(m.sender_value || '—')}</strong></td>
                  <td class="mono">${escapeHtml(m.recipient)}</td>
                  <td>${statusPill(m.status)}</td>
                  <td class="muted">${fmtDate(m.created_at)}</td>
                </tr>
              `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-nav]').forEach((el) => {
    el.onclick = () => navigate(el.dataset.nav);
  });
  container.querySelectorAll('.spa-link').forEach((el) => {
    el.onclick = (e) => {
      e.preventDefault();
      navigate(el.getAttribute('href'));
    };
  });
  const addCust = document.getElementById('ov-add-cust');
  if (addCust) addCust.onclick = () => openAddCustomerModal({ navigate });
  const sendBtn = document.getElementById('ov-send-sms');
  if (sendBtn) sendBtn.onclick = () => navigate('/sms');
}

function renderLogin() {
  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="login-split">
      <section class="login-hero">
        <div class="brand-mark"><span class="brand-badge">SMS</span><span style="font-weight:650;font-size:15px;">Bulk SMS Hub · Admin Platform</span></div>
        <div>
          <h2>Operate every customer, route and invoice from one console.</h2>
          <p>Onboard companies, approve sender IDs, manage SMPP routes and keep billing accurate down to the delivered segment.</p>
          <ul>
            <li>${icon('building', 18)} Customers, sub-companies and portal access</li>
            <li>${icon('flask', 18)} Configurable test SMS mode with masking</li>
            <li>${icon('wallet', 18)} Prepaid and postpaid billing, ledger and invoices</li>
          </ul>
        </div>
        <div style="font-size:12px;color:rgba(255,255,255,.6);">Internal operations · authorised staff only</div>
      </section>
      <section class="login-panel">
        <div class="login-card">
          <h1>Sign in</h1>
          <div class="muted" style="margin-bottom:22px;font-size:13px;">Use your platform staff account.</div>
          <form id="login-form" style="display:flex;flex-direction:column;gap:14px;">
            <div class="form-field">
              <label class="form-label" for="login-user">Username or email</label>
              <input class="form-input" id="login-user" value="admin" autocomplete="username" required />
            </div>
            <div class="form-field">
              <label class="form-label" for="login-pass">Password</label>
              <input class="form-input" id="login-pass" type="password" value="Admin123!" autocomplete="current-password" required />
            </div>
            <button class="btn btn-primary" type="submit" style="height:40px;">Sign in</button>
          </form>
          <div class="login-hint">Default admin: <span class="mono">admin</span> / <span class="mono">Admin123!</span></div>
        </div>
      </section>
    </div>
  `;

  document.getElementById('login-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: {
          username: document.getElementById('login-user').value,
          password: document.getElementById('login-pass').value
        }
      });
      state.user = res.user;
      showToast(`Signed in as ${res.user.fullName}`);
      renderApp();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
}

function breadcrumbFor(pathname) {
  if (pathname === '/') return 'Overview';
  const parts = pathname.split('/').filter(Boolean);
  return parts.map((p) => p.replace(/-/g, ' ')).join(' / ');
}

async function renderApp() {
  if (!state.user) {
    try {
      const me = await api('/api/auth/me');
      state.user = me.user;
    } catch {
      renderLogin();
      return;
    }
  }

  const pathname = window.location.pathname || '/';
  const navItems = [
    { group: 'Platform', path: '/', icon: 'dashboard', label: 'Dashboard', show: true },
    { group: 'Accounts', path: '/customers', icon: 'building', label: 'Customers & Companies', show: can('customer:read') },
    { group: 'SMS Setup', path: '/sender-ids', icon: 'badge', label: 'Sender IDs', show: can('sender_id:read') },
    { group: 'SMS Setup', path: '/sms-config', icon: 'settings', label: 'SMS Configuration', show: can('application:read') },
    { group: 'Messaging', path: '/sms', icon: 'send', label: 'Send & Message Log', show: can('sms:read') },
    { group: 'Finance & Ops', path: '/billing', icon: 'wallet', label: 'Billing & Finance', show: can('billing:dashboard') },
    { group: 'Finance & Ops', path: '/reports', icon: 'chart', label: 'Reports', show: can('report:sms') },
    { group: 'Admin', path: '/users', icon: 'users', label: 'Users & Roles', show: can('user:read') },
    { group: 'Admin', path: '/audit', icon: 'shield', label: 'Audit & Jobs', show: can('audit:read') || can('dashboard:system_status') }
  ].filter((i) => i.show);

  const groups = [...new Set(navItems.map((i) => i.group))];
  const isActive = (p) => (p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(p + '/'));

  const initials = String(state.user.fullName || state.user.username || 'U')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="shell">
      <div class="sidebar-backdrop ${state.mobileNavOpen ? 'open' : ''}" id="sidebar-backdrop"></div>
      <aside class="sidebar ${state.sidebarCollapsed ? 'collapsed' : ''} ${state.mobileNavOpen ? 'mobile-open' : ''}" id="sidebar">
        <div class="brand">
          <span class="brand-mark">
            <span class="brand-badge">SMS</span>
            <span class="brand-text"><div class="brand-title">Bulk SMS Hub</div><div class="brand-sub">Admin Platform</div></span>
          </span>
        </div>
        <nav class="nav">
          ${groups
            .map(
              (grp) => `
            <div class="nav-group-label">${grp}</div>
            ${navItems
              .filter((i) => i.group === grp)
              .map(
                (i) => `
              <a class="nav-item ${isActive(i.path) ? 'active' : ''}" href="${i.path}" title="${escapeHtml(i.label)}">
                <span class="nav-icon">${icon(i.icon, 18)}</span>
                <span class="nav-label">${i.label}</span>
              </a>
            `
              )
              .join('')}
          `
            )
            .join('')}
          <div class="nav-group-label">Account</div>
          <a class="nav-item ${isActive('/profile') ? 'active' : ''}" href="/profile" title="My Profile">
            <span class="nav-icon">${icon('user', 18)}</span>
            <span class="nav-label">My Profile</span>
          </a>
          <div class="nav-group-label">Portals & Tools</div>
          <a class="nav-item" href="/portal" target="_blank" title="Company Portal">
            <span class="nav-icon">${icon('external', 18)}</span>
            <span class="nav-label">Company Portal</span>
          </a>
          <a class="nav-item" href="/playground" target="_blank" title="Legacy Playground">
            <span class="nav-icon">${icon('code', 18)}</span>
            <span class="nav-label">Legacy Playground</span>
          </a>
        </nav>
      </aside>

      <div class="main-col">
        <header class="topbar">
          <div class="topbar-left">
            <button class="hamburger-btn" id="btn-hamburger" type="button" aria-label="Toggle navigation menu" title="Toggle sidebar">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                <line x1="3" y1="6" x2="21" y2="6"></line>
                <line x1="3" y1="12" x2="21" y2="12"></line>
                <line x1="3" y1="18" x2="21" y2="18"></line>
              </svg>
            </button>
            <div class="breadcrumb">
              <a href="/" class="spa-crumb" style="color:var(--text-2);">Platform</a>
              <span>/</span>
              <strong style="text-transform:capitalize;">${escapeHtml((navItems.find((i) => i.path !== '/' && (pathname === i.path || pathname.startsWith(i.path + '/'))) || {}).label || breadcrumbFor(pathname))}</strong>
            </div>
          </div>

          <div class="topbar-center">
            <div class="search-box">
              <span class="muted">${icon('search', 15)}</span>
              <input id="global-search-input" placeholder="Search customers, companies, sender IDs, SMS..." autocomplete="off" />
              <span class="kbd-badge">Ctrl+K</span>
            </div>
            <div id="global-search-dropdown" class="dropdown-panel search-dropdown" style="display:none;"></div>
          </div>

          <div class="topbar-right">
            <div class="header-pill-group">
              <button class="icon-btn" id="btn-notif" type="button" title="Notifications" aria-label="Notifications">
                ${icon('bell', 16)}
                <span class="badge-dot" id="notif-badge" style="display:none;">0</span>
              </button>
              <button class="icon-btn" id="btn-theme-toggle" type="button" title="Toggle theme" aria-label="Toggle theme">
                ${icon(state.theme === 'dark' ? 'sun' : 'moon', 16)}
              </button>
            </div>

            <button class="user-chip" id="btn-user-menu" type="button">
              <span class="avatar">${escapeHtml(initials)}</span>
              <span class="user-chip-meta">
                <span>${escapeHtml(state.user.fullName)}</span>
                <span class="user-chip-role">${escapeHtml(state.user.roleName)}</span>
              </span>
              <span class="muted">▾</span>
            </button>

            <div id="notif-dropdown" class="dropdown-panel" style="display:none;"></div>
            <div id="user-dropdown" class="dropdown-panel" style="display:none;width:220px;">
              <div style="padding:8px 10px;">
                <div style="font-weight:600;">${escapeHtml(state.user.fullName)}</div>
                <div class="muted mono">@${escapeHtml(state.user.username)}</div>
              </div>
              <div class="dropdown-divider"></div>
              <a href="/profile" class="dropdown-item" id="menu-profile-link"><strong>My Profile & Password</strong><span class="muted">Manage name, email, 2FA, sessions</span></a>
              <div class="dropdown-divider"></div>
              <button class="dropdown-item" id="btn-logout" type="button" style="width:100%;border:none;background:transparent;text-align:left;color:var(--danger);font-weight:600;">Logout</button>
            </div>
          </div>
        </header>
        <main class="content" id="page-content">
          <div class="card muted">Loading...</div>
        </main>
      </div>
    </div>
  `;

  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const toggleMenu = () => {
    if (window.innerWidth < 900) {
      state.mobileNavOpen = !state.mobileNavOpen;
      sidebar.classList.toggle('mobile-open', state.mobileNavOpen);
      backdrop.classList.toggle('open', state.mobileNavOpen);
    } else {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      localStorage.setItem('sms_sidebar_collapsed', String(state.sidebarCollapsed));
      sidebar.classList.toggle('collapsed', state.sidebarCollapsed);
    }
  };
  document.getElementById('btn-hamburger').onclick = toggleMenu;
  backdrop.onclick = () => {
    state.mobileNavOpen = false;
    sidebar.classList.remove('mobile-open');
    backdrop.classList.remove('open');
  };

  document.getElementById('btn-theme-toggle').onclick = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('sms_theme', state.theme);
    document.documentElement.setAttribute('data-theme', state.theme === 'dark' ? 'dark' : '');
    renderApp();
  };

  // Dropdown toggles
  const notifDrop = document.getElementById('notif-dropdown');
  const userDrop = document.getElementById('user-dropdown');
  const searchDrop = document.getElementById('global-search-dropdown');

  document.getElementById('btn-user-menu').onclick = (e) => {
    e.stopPropagation();
    notifDrop.style.display = 'none';
    userDrop.style.display = userDrop.style.display === 'none' ? 'block' : 'none';
  };
  document.getElementById('menu-profile-link').onclick = (e) => {
    e.preventDefault();
    userDrop.style.display = 'none';
    navigate('/profile');
  };
  document.getElementById('btn-logout').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    state.user = null;
    renderLogin();
  };

  // Notifications loader
  async function loadNotifications() {
    try {
      const res = await api('/api/notifications');
      const badge = document.getElementById('notif-badge');
      if (res.unreadCount > 0) {
        badge.style.display = 'inline-flex';
        badge.textContent = res.unreadCount > 9 ? '9+' : String(res.unreadCount);
      } else {
        badge.style.display = 'none';
      }
      notifDrop.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:4px 8px 8px;border-bottom:1px solid var(--border);">
          <strong>Notifications</strong>
          <button class="btn btn-sm btn-ghost" id="btn-read-all-notifs">Mark all read</button>
        </div>
        ${
          res.notifications.length === 0
            ? `<div class="empty-state" style="padding:16px;">No notifications.</div>`
            : res.notifications
                .slice(0, 12)
                .map(
                  (n) => `
              <div class="dropdown-item" data-notif-id="${n.id}" data-notif-link="${escapeHtml(n.link || '/')}" style="${n.read_at ? 'opacity:0.65;' : ''}">
                <strong>${escapeHtml(n.title)}</strong>
                <span class="muted">${escapeHtml(n.message)}</span>
              </div>
            `
                )
                .join('')
        }
      `;
      const markAllBtn = document.getElementById('btn-read-all-notifs');
      if (markAllBtn) {
        markAllBtn.onclick = async (ev) => {
          ev.stopPropagation();
          await api('/api/notifications/read-all', { method: 'POST', body: {} });
          loadNotifications();
        };
      }
      notifDrop.querySelectorAll('[data-notif-id]').forEach((item) => {
        item.onclick = async () => {
          await api(`/api/notifications/${item.dataset.notifId}/read`, { method: 'POST', body: {} });
          notifDrop.style.display = 'none';
          navigate(item.dataset.notifLink);
        };
      });
    } catch (_) {}
  }
  loadNotifications();

  document.getElementById('btn-notif').onclick = (e) => {
    e.stopPropagation();
    userDrop.style.display = 'none';
    notifDrop.style.display = notifDrop.style.display === 'none' ? 'block' : 'none';
  };

  // Global search
  const searchInput = document.getElementById('global-search-input');
  let searchTimer = null;
  searchInput.oninput = () => {
    clearTimeout(searchTimer);
    const q = searchInput.value.trim();
    if (!q) {
      searchDrop.style.display = 'none';
      return;
    }
    searchTimer = setTimeout(async () => {
      try {
        const { results } = await api(`/api/search?q=${encodeURIComponent(q)}`);
        const items = [];
        (results.customers || []).forEach((c) => items.push({ label: c.name, meta: `Customer · ${c.reference}`, href: `/customers/${c.id}` }));
        (results.companies || []).forEach((c) => items.push({ label: c.name, meta: `Company · ${c.tin}`, href: `/companies/${c.id}` }));
        (results.senderIds || []).forEach((s) => items.push({ label: s.value, meta: `Sender ID · ${s.type}`, href: `/sender-ids/${s.id}` }));
        (results.applications || []).forEach((a) => items.push({ label: a.name, meta: `Application`, href: `/sms-config` }));
        (results.messages || []).forEach((m) => items.push({ label: `${m.message_id} (${m.recipient})`, meta: `SMS · ${m.status}`, href: `/sms` }));
        (results.invoices || []).forEach((i) => items.push({ label: i.invoice_no, meta: `Invoice · ${i.status}`, href: `/billing` }));
        (results.users || []).forEach((u) => items.push({ label: u.full_name, meta: `User · @${u.username}`, href: `/users` }));

        searchDrop.innerHTML =
          items.length === 0
            ? `<div class="empty-state" style="padding:12px;">No matches for "${escapeHtml(q)}"</div>`
            : items
                .map(
                  (it) => `<div class="dropdown-item" data-href="${escapeHtml(it.href)}"><strong>${escapeHtml(it.label)}</strong><span class="muted">${escapeHtml(it.meta)}</span></div>`
                )
                .join('');
        searchDrop.style.display = 'block';
        searchDrop.querySelectorAll('[data-href]').forEach((el) => {
          el.onclick = () => {
            searchDrop.style.display = 'none';
            searchInput.value = '';
            navigate(el.dataset.href);
          };
        });
      } catch (_) {}
    }, 180);
  };

  document.onclick = () => {
    notifDrop.style.display = 'none';
    userDrop.style.display = 'none';
    searchDrop.style.display = 'none';
  };
  document.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      searchInput.focus();
    } else if (e.key === 'Escape') {
      notifDrop.style.display = 'none';
      userDrop.style.display = 'none';
      searchDrop.style.display = 'none';
      state.mobileNavOpen = false;
      sidebar.classList.remove('mobile-open');
      backdrop.classList.remove('open');
    }
  };

  document.querySelector('.spa-crumb').onclick = (e) => {
    e.preventDefault();
    navigate('/');
  };

  document.querySelectorAll('.nav-item:not([target="_blank"])').forEach((link) => {
    link.onclick = (e) => {
      e.preventDefault();
      state.mobileNavOpen = false;
      navigate(link.getAttribute('href'));
    };
  });

  const content = document.getElementById('page-content');
  const ctx = { navigate, can, state, onUserUpdated: () => renderApp() };

  try {
    if (pathname === '/') {
      await renderOverview(content);
    } else if (pathname === '/profile') {
      await renderProfile(content, ctx);
    } else if (pathname === '/customers') {
      await renderCustomersList(content, ctx);
    } else if (/^\/customers\/(\d+)$/.test(pathname)) {
      const id = pathname.match(/^\/customers\/(\d+)$/)[1];
      await renderCustomerDetail(content, id, ctx);
    } else if (pathname === '/companies') {
      await renderCustomersList(content, ctx);
    } else if (/^\/companies\/(\d+)$/.test(pathname)) {
      await renderCustomersList(content, ctx);
    } else if (pathname === '/sender-ids') {
      await renderSenderIdsList(content, ctx);
    } else if (/^\/sender-ids\/(\d+)$/.test(pathname)) {
      const id = pathname.match(/^\/sender-ids\/(\d+)$/)[1];
      await renderSenderIdDetail(content, id, ctx);
    } else if (pathname === '/sms-config') {
      await renderSmsConfig(content, ctx);
    } else if (pathname === '/sms') {
      await renderSmsWorkspace(content, ctx);
    } else if (pathname === '/billing') {
      await renderBilling(content, ctx);
    } else if (pathname === '/reports') {
      await renderReports(content, ctx);
    } else if (pathname === '/users') {
      await renderUsersAndRoles(content, ctx);
    } else if (pathname === '/audit') {
      await renderAuditAndJobs(content, ctx);
    } else {
      await renderOverview(content);
    }
  } catch (err) {
    if (err.status === 401) {
      state.user = null;
      renderLogin();
      return;
    }
    content.innerHTML = `<div class="card" style="border-color:var(--danger);color:var(--danger);">Error: ${escapeHtml(err.message)}</div>`;
  }
}

renderApp();
