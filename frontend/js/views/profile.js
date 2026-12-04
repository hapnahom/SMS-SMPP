import { api, escapeHtml, fmtDate, showToast, statusPill } from '../api.js';

export async function renderProfile(container, { state, onUserUpdated }) {
  const { profile, sessions, recentActivity } = await api('/api/auth/profile');
  const initials = String(profile.full_name || profile.username || 'U')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  container.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">My Profile & Account Security</h1>
      <div class="actions-row">
        <span class="pill pill-info">${escapeHtml(profile.role_name)}</span>
        ${statusPill(profile.status)}
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;">
          <div class="avatar" style="width:44px;height:44px;font-size:16px;">${escapeHtml(initials)}</div>
          <div>
            <div style="font-size:16px;font-weight:600;">${escapeHtml(profile.full_name)}</div>
            <div class="muted mono">@${escapeHtml(profile.username)} · Last login: ${fmtDate(profile.last_login_at)}</div>
          </div>
        </div>

        <form id="profile-edit-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label">Full Name *</label>
            <input class="form-input" name="fullName" value="${escapeHtml(profile.full_name)}" required />
          </div>
          <div class="form-field full">
            <label class="form-label">Email *</label>
            <input class="form-input" name="email" type="email" value="${escapeHtml(profile.email)}" required />
          </div>
          <div class="form-field full">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" name="twofaEnabled" ${profile.twofa_enabled ? 'checked' : ''} />
              <span>Enable Two-Factor Authentication (2FA)</span>
            </label>
          </div>
          <div class="form-field full">
            <button class="btn btn-primary" type="submit" style="width:fit-content;">Save Profile</button>
          </div>
        </form>
      </div>

      <div class="card">
        <h3 class="section-header">Change Password</h3>
        <div class="muted" style="margin-bottom:12px;">Password must be at least 8 characters and include uppercase, lowercase, and a digit.</div>
        <form id="change-pw-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label">Current Password *</label>
            <input class="form-input" name="currentPassword" type="password" required />
          </div>
          <div class="form-field">
            <label class="form-label">New Password *</label>
            <input class="form-input" name="newPassword" type="password" required />
          </div>
          <div class="form-field">
            <label class="form-label">Confirm New Password *</label>
            <input class="form-input" name="confirmPassword" type="password" required />
          </div>
          <div class="form-field full">
            <button class="btn btn-secondary" type="submit" style="width:fit-content;">Update Password</button>
          </div>
        </form>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="toolbar">
          <h3 class="section-header" style="margin:0;">Active Sessions (${sessions.length})</h3>
          <button class="btn btn-danger btn-sm" id="btn-revoke-sessions">Sign Out Other Sessions</button>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Session Token</th><th>Current</th><th>Last Active</th><th>Expires</th></tr></thead>
            <tbody>
              ${sessions
                .map(
                  (s) => `
                <tr>
                  <td class="mono">${escapeHtml(s.token_preview)}...</td>
                  <td>${s.is_current ? statusPill('active') : '<span class="muted">Other</span>'}</td>
                  <td class="muted">${fmtDate(s.last_active_at)}</td>
                  <td class="muted">${fmtDate(s.expires_at)}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3 class="section-header">My Recent Activity (${recentActivity.length})</h3>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>When</th><th>Action</th><th>Entity</th><th>Reason</th></tr></thead>
            <tbody>
              ${
                recentActivity.length === 0
                  ? `<tr><td colspan="4" class="empty-state">No recent activity logged.</td></tr>`
                  : recentActivity
                      .map(
                        (a) => `
                  <tr>
                    <td class="muted">${fmtDate(a.created_at)}</td>
                    <td><strong>${escapeHtml(a.action)}</strong></td>
                    <td class="mono">${escapeHtml(a.entity_type)}#${escapeHtml(a.entity_id)}</td>
                    <td>${escapeHtml(a.reason || '—')}</td>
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

  document.getElementById('profile-edit-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/auth/profile', {
        method: 'PUT',
        body: {
          fullName: fd.get('fullName'),
          email: fd.get('email'),
          twofaEnabled: Boolean(fd.get('twofaEnabled'))
        }
      });
      state.user.fullName = res.profile.full_name;
      state.user.email = res.profile.email;
      state.user.twofaEnabled = Boolean(res.profile.twofa_enabled);
      showToast('Profile updated');
      if (onUserUpdated) onUserUpdated();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('change-pw-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const np = String(fd.get('newPassword'));
    const cp = String(fd.get('confirmPassword'));
    if (np !== cp) {
      showToast('New password and confirmation do not match', 'error');
      return;
    }
    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: {
          currentPassword: fd.get('currentPassword'),
          newPassword: np
        }
      });
      showToast('Password updated successfully');
      e.target.reset();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  document.getElementById('btn-revoke-sessions').onclick = async () => {
    const res = await api('/api/auth/sessions/revoke-others', { method: 'POST', body: {} });
    showToast(`Signed out ${res.revokedCount} other session(s)`);
    renderProfile(container, { state, onUserUpdated });
  };
}
