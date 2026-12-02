/* =====================================================================
   FEATURES EXTRA — announcement reactions + searchable team directory
   ---------------------------------------------------------------------
   Two additions to the Features hub:
   1. Lightweight emoji reactions on announcements (one reaction per
      person per emoji, toggled by tapping it again), stored directly
      on the announcement record in the existing wt_announcements list.
   2. A searchable team directory tab, reusing wt_users + each member's
      profile (job title, email) so people can find and reach teammates
      without an admin having to build a separate contact sheet.
   Both are additive: nothing here replaces existing app.js behavior,
   it only hooks into the render points that already exist.
===================================================================== */

const REACTION_EMOJIS = ['👍', '❤️', '🎉', '👏'];

function reactionBarHtml(a) {
  const reactions = a.reactions || {};
  const mine = currentUser ? currentUser.username : null;
  const chips = REACTION_EMOJIS.map(e => {
    const users = reactions[e] || [];
    const active = mine && users.includes(mine);
    if (!users.length && !active) {
      // Still show a subtle, low-emphasis option so people know they can react.
      return `<button type="button" class="reaction-chip" onclick="toggleReaction('${a.id}','${e}')" aria-label="React with ${e}">${e}</button>`;
    }
    return `<button type="button" class="reaction-chip ${active ? 'reaction-chip-active' : ''}"
      onclick="toggleReaction('${a.id}','${e}')" aria-label="React with ${e}">${e} <span class="reaction-count">${users.length}</span></button>`;
  }).join('');
  return `<div class="reaction-bar">${chips}</div>`;
}

async function toggleReaction(id, emoji) {
  if (!currentUser) return;
  const arr = await loadAnnouncements();
  const a = arr.find(x => x.id === id);
  if (!a) return;
  a.reactions = a.reactions || {};
  a.reactions[emoji] = a.reactions[emoji] || [];
  const i = a.reactions[emoji].indexOf(currentUser.username);
  if (i >= 0) a.reactions[emoji].splice(i, 1);
  else a.reactions[emoji].push(currentUser.username);
  await saveAnnouncements(arr);
  // Re-render just the reaction bar for this card to avoid a full list
  // re-render (keeps scroll position, feels instant).
  const card = document.querySelector(`.announce-card[data-announce-id="${CSS.escape(id)}"] .announce-reactions`);
  if (card) card.innerHTML = reactionBarHtml(a);
}

/* ---- Team directory ---- */
let _directoryCache = null;
function invalidateDirectoryCache() { _directoryCache = null; }

async function loadDirectory(force) {
  if (_directoryCache && !force) return _directoryCache;
  const users = (await storeGet('wt_users') || []).filter(u => !u.suspended);
  const rows = [];
  for (const u of users) {
    const data = await storeGet('wt_data:' + u.username) || {};
    const profile = data.profile || {};
    let avatar = profile.avatarPhoto || null;
    if (!avatar) {
      try { avatar = await storeGet('wt_photo:' + u.username + ':avatar'); } catch (e) { /* none saved */ }
    }
    const emailHidden = data.settings && data.settings.showEmailInDirectory === false;
    rows.push({
      username: u.username, fullName: u.fullName, isAdmin: !!u.isAdmin,
      jobTitle: profile.jobTitle || '', email: emailHidden ? '' : (profile.email || ''), avatar
    });
  }
  rows.sort((a, b) => a.fullName.localeCompare(b.fullName));
  _directoryCache = rows;
  return rows;
}

async function renderDirectory() {
  const wrap = document.getElementById('directoryWrap');
  if (!wrap) return;
  const q = (document.getElementById('directorySearch').value || '').trim().toLowerCase();
  const rows = await loadDirectory();
  const filtered = q
    ? rows.filter(r => r.fullName.toLowerCase().includes(q) || r.jobTitle.toLowerCase().includes(q) || r.username.toLowerCase().includes(q))
    : rows;

  if (!filtered.length) {
    wrap.innerHTML = '<p class="modal-note" style="margin:0;">No teammates match your search.</p>';
    return;
  }

  wrap.innerHTML = filtered.map(r => {
    const avatarStyle = r.avatar ? ` style="background-image:url(${r.avatar});"` : '';
    return `
    <div class="directory-card">
      <div class="avatar directory-avatar"${avatarStyle}>${r.avatar ? '' : escapeHtml(initials(r.fullName))}</div>
      <div class="directory-info">
        <div class="directory-name">${escapeHtml(r.fullName)}${r.isAdmin ? '<span class="badge-admin">Admin</span>' : ''}</div>
        <div class="directory-role">${escapeHtml(r.jobTitle) || '<span class="modal-note" style="margin:0;">No role set</span>'}</div>
        ${r.email ? `<a class="directory-contact" href="mailto:${escapeHtml(r.email)}">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>
            ${escapeHtml(r.email)}</a>` : ''}
      </div>
    </div>`;
  }).join('');
}

// Extend the tab switcher (defined in app.js) with the new 'directory' tab.
document.addEventListener('DOMContentLoaded', () => {
  if (typeof switchFeatureTab === 'function') {
    const _origSwitchFeatureTab = switchFeatureTab;
    window.switchFeatureTab = function (tab) {
      const known = ['leave', 'sick', 'announcements', 'voting', 'directory'];
      if (known.includes(tab)) {
        known.forEach(t => {
          const btn = document.getElementById('featTabBtn-' + t);
          const panel = document.getElementById('featPanel-' + t);
          if (btn) btn.classList.toggle('active', t === tab);
          if (panel) panel.classList.toggle('hidden', t !== tab);
        });
        if (tab === 'announcements' && typeof markAnnouncementsSeen === 'function') markAnnouncementsSeen();
        if (tab === 'directory') renderDirectory();
        return;
      }
      return _origSwitchFeatureTab(tab);
    };
  }
  // Invalidate the directory cache whenever the admin panel saves member
  // changes, so name/role/photo edits show up next time the tab opens.
  if (typeof saveAdminAccess === 'function') {
    const _origSaveAdminAccess = saveAdminAccess;
    window.saveAdminAccess = function () {
      _directoryCache = null;
      return _origSaveAdminAccess();
    };
  }
});
