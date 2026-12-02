/* =====================================================================
   DIRECTORY EXTRAS — aliases, station tags, and unmatched-name queue
   ---------------------------------------------------------------------
   Extends wt_users entries (non-breaking, all fields optional) with:
     - aliases: string[]   nicknames / short forms seen on schedule photos
                           e.g. "Carl Angel" has aliases ["Carlo", "CJ"]
     - station: string     default station/role tag (LOBBY, DT, MDS, etc.)
     - photoDataUrl: string|null   optional face photo for the directory UI

   Also adds a lightweight fuzzy-match helper used by schedule-import.js,
   and an "unmatched" queue so names pulled from a schedule photo that
   don't confidently match anyone in the directory surface for the admin
   to resolve (link to existing member, or create a new one) instead of
   silently creating duplicates or silently dropping people.
===================================================================== */

const UNMATCHED_STORE_KEY = 'wt_unmatched_names';

/* ---- Simple string similarity (case/space-insensitive Levenshtein ratio) ---- */
function normalizeName(s) {
  return (s || '').toLowerCase().replace(/[^a-z0-9]/g, '').trim();
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[m][n];
}

function nameSimilarity(a, b) {
  const na = normalizeName(a), nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  // Substring containment (handles "Carl Angel" vs "Carl", "Chrisha 08/07" vs "Chrisha")
  if (na.includes(nb) || nb.includes(na)) return 0.9;
  const dist = levenshtein(na, nb);
  return 1 - dist / Math.max(na.length, nb.length);
}

/* ---- Match a raw extracted name against the directory ----
   Returns { username, fullName, confidence } for the best match, or null.
   Checks fullName AND any stored aliases per user. */
async function fuzzyMatchName(rawName) {
  const users = (await storeGet('wt_users') || []).filter(u => !u.suspended);
  let best = null;
  for (const u of users) {
    const candidates = [u.fullName, ...(u.aliases || [])];
    for (const c of candidates) {
      const score = nameSimilarity(rawName, c);
      if (!best || score > best.confidence) {
        best = { username: u.username, fullName: u.fullName, confidence: score };
      }
    }
  }
  return best;
}

/* Confidence bands used by the schedule-import review screen:
     >= 0.85  -> auto-suggest, one-tap accept
     0.5–0.85 -> ambiguous, admin picks from a short list
     < 0.5    -> treat as unmatched, goes to the queue below */
function matchBand(confidence) {
  if (confidence >= 0.85) return 'confident';
  if (confidence >= 0.5) return 'ambiguous';
  return 'none';
}

/* ---- Learn from admin corrections: once an admin links "Carlo" to
   Carl Angel's account, remember it so next week's photo matches instantly. ---- */
async function addMemberAlias(username, alias) {
  if (!alias || !alias.trim()) return;
  const users = await storeGet('wt_users') || [];
  const u = users.find(x => x.username === username);
  if (!u) return;
  u.aliases = u.aliases || [];
  const norm = normalizeName(alias);
  if (!u.aliases.some(a => normalizeName(a) === norm)) {
    u.aliases.push(alias.trim());
    await storeSet('wt_users', users);
  }
}

async function setMemberStation(username, station) {
  const users = await storeGet('wt_users') || [];
  const u = users.find(x => x.username === username);
  if (!u) return;
  u.station = station;
  await storeSet('wt_users', users);
}

/* ---- Unmatched-name queue ----
   Each entry: { id, rawName, source: 'schedule_import', importId, entryIdx,
                 firstSeen, resolved: false } */
async function pushUnmatchedName(rawName, importId, entryIdx) {
  const arr = await storeGet(UNMATCHED_STORE_KEY) || [];
  arr.unshift({
    id: 'unm_' + Date.now() + '_' + entryIdx,
    rawName, importId, entryIdx,
    firstSeen: new Date().toISOString(),
    resolved: false
  });
  await storeSet(UNMATCHED_STORE_KEY, arr);
}

async function loadUnmatchedNames() {
  return (await storeGet(UNMATCHED_STORE_KEY) || []).filter(x => !x.resolved);
}

async function resolveUnmatchedName(id, action, payload) {
  // action: 'link' -> payload = { username }        (adds rawName as alias)
  //         'create' -> payload = { fullName, username, password }
  //         'ignore' -> payload = null
  const arr = await storeGet(UNMATCHED_STORE_KEY) || [];
  const entry = arr.find(x => x.id === id);
  if (!entry) return;
  if (action === 'link' && payload && payload.username) {
    await addMemberAlias(payload.username, entry.rawName);
  } else if (action === 'create' && payload && payload.fullName) {
    let users = await storeGet('wt_users') || [];
    users.push({
      username: payload.username, fullName: payload.fullName,
      passwordHash: simpleHash(payload.password || Math.random().toString(36).slice(2)),
      createdAt: new Date().toISOString(), isAdmin: false, suspended: false,
      aliases: [entry.rawName]
    });
    await storeSet('wt_users', users);
    logAdminAction && logAdminAction(`Created member "${payload.fullName}" from schedule import`);
  }
  entry.resolved = true;
  await storeSet(UNMATCHED_STORE_KEY, arr);
}

/* ---- Render the unmatched-name queue in the admin Access panel ---- */
async function renderUnmatchedQueue() {
  const wrap = document.getElementById('adminUnmatchedWrap');
  if (!wrap) return;
  const pending = await loadUnmatchedNames();
  if (!pending.length) { wrap.innerHTML = ''; return; }
  const users = (await storeGet('wt_users') || []).filter(u => !u.suspended);
  wrap.innerHTML = `
    <div class="card" style="border-color:var(--amber,#c9a227);margin-bottom:12px;">
      <div class="card-title">Unrecognized names from schedule imports (${pending.length})</div>
      ${pending.map(p => `
        <div class="swap-card">
          <div><b>${escapeHtml(p.rawName)}</b></div>
          <div class="modal-actions" style="flex-wrap:wrap;gap:6px;">
            <select id="unmSel-${p.id}" style="max-width:180px;">
              <option value="">Link to existing…</option>
              ${users.map(u => `<option value="${u.username}">${escapeHtml(u.fullName)}</option>`).join('')}
            </select>
            <button class="btn btn-primary" onclick="unmLinkPick('${p.id}')">Link</button>
            <button class="btn" onclick="unmCreateNew('${p.id}', '${escapeHtml(p.rawName)}')">Create new member</button>
            <button class="btn btn-danger" onclick="resolveUnmatchedName('${p.id}','ignore',null).then(renderUnmatchedQueue)">Ignore</button>
          </div>
        </div>`).join('')}
    </div>`;
}

async function unmLinkPick(id) {
  const sel = document.getElementById('unmSel-' + id);
  if (!sel || !sel.value) { toast('Pick a member first.'); return; }
  await resolveUnmatchedName(id, 'link', { username: sel.value });
  toast('Alias linked.');
  renderUnmatchedQueue();
}

async function unmCreateNew(id, rawName) {
  const username = (rawName || 'user').toLowerCase().replace(/[^a-z0-9]/g, '') + Math.floor(Math.random() * 1000);
  if (!(await appConfirm(`Create a new member "${rawName}"? You can edit details afterward.`))) return;
  await resolveUnmatchedName(id, 'create', { fullName: rawName, username });
  toast('Member created.');
  renderUnmatchedQueue();
}

// Hook into the existing Access tab render so the queue shows without
// touching index.html's core admin-loading logic.
document.addEventListener('DOMContentLoaded', () => {
  if (typeof renderAdminMembers === 'function') {
    const _origRenderAdminMembers = renderAdminMembers;
    window.renderAdminMembers = async function (...args) {
      await _origRenderAdminMembers(...args);
      renderUnmatchedQueue();
    };
  }
});
