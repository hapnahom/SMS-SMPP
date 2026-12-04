export async function api(path, options = {}) {
  const opts = {
    method: options.method || 'GET',
    headers: { ...(options.headers || {}) },
    credentials: 'same-origin'
  };
  if (options.body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, opts);
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || '';
    throw err;
  }
  return data;
}

export function showToast(message, type = 'success') {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `<span>${escapeHtml(message)}</span>`;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'btn btn-sm btn-ghost';
  closeBtn.textContent = '×';
  closeBtn.onclick = () => el.remove();
  el.appendChild(closeBtn);
  root.appendChild(el);
  if (type !== 'error') {
    setTimeout(() => el.remove(), 4000);
  }
}

export function openModal({ title, bodyHtml, footerHtml, onMount }) {
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <h3 class="modal-title">${escapeHtml(title)}</h3>
          <button class="btn btn-sm btn-ghost" id="modal-close-btn" aria-label="Close">×</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
      </div>
    </div>
  `;
  const close = () => { root.innerHTML = ''; };
  document.getElementById('modal-close-btn').onclick = close;
  document.getElementById('modal-backdrop').onclick = (e) => {
    if (e.target.id === 'modal-backdrop') close();
  };
  if (onMount) onMount(close);
  return close;
}

export function statusPill(status) {
  const s = String(status || '').toLowerCase();
  let cls = 'pill-neutral';
  if (['active', 'delivered', 'paid', 'bound', 'approved'].includes(s)) cls = 'pill-success';
  else if (['suspended', 'under_review', 'part_paid', 'connecting'].includes(s)) cls = 'pill-warning';
  else if (['failed', 'rejected', 'error'].includes(s)) cls = 'pill-danger';
  else if (['draft', 'submitted', 'queued', 'accepted', 'lead', 'processing'].includes(s)) cls = 'pill-info';
  return `<span class="pill ${cls}">${escapeHtml(s.replace(/_/g, ' '))}</span>`;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString();
}
