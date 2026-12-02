/* =====================================================================
   SCHEDULING EXTRAS — shift swap requests + coverage conflict detection
   ---------------------------------------------------------------------
   Adds date-specific schedule overrides (for approved swaps), a swap
   request workflow reusing the existing wt_requests store (kind:'swap'),
   and a same-day coverage check that flags understaffing or someone
   scheduled to work while on approved leave.
===================================================================== */

/* ---- Per-date overrides on top of the weekly template ---- */
(function patchGetScheduleFor() {
  document.addEventListener('DOMContentLoaded', () => {
    if (typeof getScheduleFor !== 'function') return;
    const _origGetScheduleFor = getScheduleFor;
    window.getScheduleFor = function (dateStr) {
      if (userData && userData.scheduleOverrides && userData.scheduleOverrides[dateStr]) {
        return userData.scheduleOverrides[dateStr];
      }
      return _origGetScheduleFor(dateStr);
    };
  });
})();

async function requestShiftSwap() {
  const date = document.getElementById('swapDate').value;
  const toUsername = document.getElementById('swapWithUser').value;
  const note = document.getElementById('swapNote').value.trim();
  if (!date) { toast('Pick a date to swap.'); return; }
  const arr = await loadRequests();
  arr.unshift({
    id: 'swap_' + Date.now(), kind: 'swap', username: currentUser.username, fullName: currentUser.fullName,
    toUsername: toUsername || null, date, note, status: 'pending', createdAt: new Date().toISOString()
  });
  await saveRequests(arr);
  document.getElementById('swapNote').value = '';
  toast('Swap request submitted for approval.');
  renderMySwapRequests();
}

async function renderMySwapRequests() {
  const wrap = document.getElementById('mySwapRequests');
  if (!wrap || !currentUser) return;
  const arr = (await loadRequests()).filter(r => r.kind === 'swap' && r.username === currentUser.username);
  if (!arr.length) { wrap.innerHTML = '<p class="modal-note">No swap requests yet.</p>'; return; }
  wrap.innerHTML = arr.map(r => `
    <div class="swap-card">
      <div><b>${r.date}</b>${r.toUsername ? ' → with ' + escapeHtml(r.toUsername) : ''}</div>
      <div class="modal-note" style="margin:2px 0;">${escapeHtml(r.note || '')}</div>
      ${requestStatusPill(r.status)}
    </div>`).join('');
}

async function renderAdminSwapQueue() {
  const wrap = document.getElementById('adminSwapQueue');
  if (!wrap) return;
  const arr = (await loadRequests()).filter(r => r.kind === 'swap' && r.status === 'pending');
  if (!arr.length) { wrap.innerHTML = '<p class="modal-note">No pending swap requests.</p>'; return; }
  wrap.innerHTML = arr.map(r => `
    <div class="swap-card">
      <div><b>${escapeHtml(r.fullName)}</b> wants to swap <b>${r.date}</b>${r.toUsername ? ' with ' + escapeHtml(r.toUsername) : ''}</div>
      <div class="modal-note" style="margin:2px 0;">${escapeHtml(r.note || '')}</div>
      <div class="modal-actions">
        <button class="btn btn-primary" onclick="decideSwap('${r.id}','approved')">Approve</button>
        <button class="btn btn-danger" onclick="decideSwap('${r.id}','denied')">Deny</button>
      </div>
    </div>`).join('');
}

async function decideSwap(id, status) {
  const arr = await loadRequests();
  const r = arr.find(x => x.id === id);
  if (!r) return;
  r.status = status; r.decidedAt = new Date().toISOString(); r.decidedBy = currentUser.username;
  await saveRequests(arr);
  if (status === 'approved') {
    // Flip the requester's schedule for that date to "off" as a simple, safe
    // default outcome — an admin can fine-tune the exact hours afterward
    // from that member's Schedule tab if the swap needs specific times.
    const data = await storeGet('wt_data:' + r.username) || emptyUserData();
    data.scheduleOverrides = data.scheduleOverrides || {};
    data.scheduleOverrides[r.date] = { off: true, start: '09:00', end: '18:00', swapNote: r.note || '' };
    await storeSet('wt_data:' + r.username, data);
  }
  toast('Swap request ' + status + '.');
  logAdminAction && logAdminAction(`${status === 'approved' ? 'Approved' : 'Denied'} shift swap for ${r.fullName} on ${r.date}`);
  renderAdminSwapQueue();
  renderAdminCoverageTab();
}

/* ---- Coverage / conflict detection for a given date, across all members ---- */
async function detectScheduleConflicts(dateStr) {
  const users = (await storeGet('wt_users') || []).filter(u => !u.suspended);
  const requests = await loadRequests();
  const minStaffing = parseInt((await storeGet('wt_min_staffing')) || '1', 10);
  const rows = [];
  let coveringCount = 0;
  for (const u of users) {
    const data = await storeGet('wt_data:' + u.username) || emptyUserData();
    const d = new Date(dateStr + 'T00:00:00');
    const sched = (data.scheduleOverrides && data.scheduleOverrides[dateStr]) || (data.schedule || DEFAULT_SCHEDULE)[d.getDay()];
    const onApprovedLeave = requests.find(r => (r.kind === 'leave' || r.kind === 'sick') && r.username === u.username && r.status === 'approved' && r.startDate <= dateStr && (r.endDate || r.startDate) >= dateStr);
    const conflicts = [];
    if (onApprovedLeave && sched && !sched.off) conflicts.push('Scheduled to work while on approved ' + onApprovedLeave.kind);
    if (!sched || sched.off || onApprovedLeave) { /* not covering */ } else { coveringCount++; }
    rows.push({ username: u.username, fullName: u.fullName, off: !sched || sched.off, onLeave: !!onApprovedLeave, conflicts });
  }
  const understaffed = coveringCount < minStaffing;
  return { rows, coveringCount, minStaffing, understaffed };
}

async function renderAdminCoverageTab() {
  const wrap = document.getElementById('adminCoverageWrap');
  if (!wrap) return;
  const dateInput = document.getElementById('admCoverageDate');
  if (dateInput && !dateInput.value) dateInput.value = todayStr();
  const date = dateInput ? dateInput.value : todayStr();
  const result = await detectScheduleConflicts(date);

  const rowsHtml = result.rows.map(r => {
    const flags = [];
    if (r.off) flags.push('<span class="status-pill pill-off"><span class="dot"></span>Off</span>');
    else flags.push('<span class="status-pill pill-present"><span class="dot"></span>Working</span>');
    if (r.onLeave) flags.push('<span class="status-pill pill-pending"><span class="dot"></span>On leave</span>');
    r.conflicts.forEach(c => flags.push(`<span class="status-pill pill-absent"><span class="dot"></span>${escapeHtml(c)}</span>`));
    return `<tr><td>${escapeHtml(r.fullName)}</td><td>${flags.join(' ')}</td></tr>`;
  }).join('');

  wrap.innerHTML = `
    <div class="card" style="margin-bottom:12px;${result.understaffed ? 'border-color:var(--red);' : ''}">
      <div class="card-title">Coverage on ${date}</div>
      <p class="modal-note">${result.coveringCount} of ${result.rows.length} members covering this day. Minimum required: ${result.minStaffing}.</p>
      ${result.understaffed ? '<p style="color:var(--red);font-weight:600;">⚠ Understaffed for this day.</p>' : ''}
      <div class="field" style="max-width:160px;">
        <label>Minimum staffing</label>
        <input type="number" min="0" id="admMinStaffing" value="${result.minStaffing}" onchange="saveMinStaffing(this.value)">
      </div>
    </div>
    <table class="admin-table"><thead><tr><th>Member</th><th>Status</th></tr></thead><tbody>${rowsHtml}</tbody></table>
  `;
  renderAdminSwapQueue();
}
async function saveMinStaffing(val) {
  await storeSet('wt_min_staffing', String(parseInt(val, 10) || 0));
  toast('Minimum staffing updated.');
  renderAdminCoverageTab();
}

// Hook the coverage tab + swap queue into the admin tab switcher and member modal open.
document.addEventListener('DOMContentLoaded', () => {
  if (typeof switchAdminTab === 'function') {
    const _origSwitch = switchAdminTab;
    window.switchAdminTab = function (tab) {
      ['access', 'schedule', 'attendance', 'workflow', 'payroll', 'coverage'].forEach(t => {
        const btn = document.getElementById('adminTabBtn-' + t);
        const panel = document.getElementById('adminPanel-' + t);
        if (btn) btn.classList.toggle('active', t === tab);
        if (panel) panel.classList.toggle('hidden', t !== tab);
      });
      if (tab === 'coverage') renderAdminCoverageTab();
    };
  }
  if (typeof openMemberModal === 'function') {
    const _origOpen = openMemberModal;
    window.openMemberModal = async function (username) {
      await _origOpen(username);
      renderAdminCoverageTab();
    };
  }
});
