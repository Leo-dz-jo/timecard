/* =====================================================================
   STORAGE ENGINE — IndexedDB-backed persistence with localStorage fallback
   ---------------------------------------------------------------------
   Loaded AFTER app.js so its storeGet/storeSet definitions below replace
   the original localStorage-only versions app-wide with zero changes
   needed anywhere else in the codebase. Every existing call site keeps
   working exactly as before, just faster and with far more headroom
   (IndexedDB comfortably holds hundreds of MB vs ~5-10MB for localStorage,
   which matters once photos, verification snapshots and years of
   attendance history pile up).

   Falls back to the original localStorage behavior automatically if
   IndexedDB is unavailable (older browsers, some private-browsing modes).
===================================================================== */
(function () {
  const DB_NAME = 'timecard_db';
  const DB_VERSION = 1;
  const STORE = 'kv';
  let dbPromise = null;
  let idbOK = 'indexedDB' in window;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!idbOK) return reject(new Error('no indexeddb'));
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function idbGet(key) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const rq = tx.objectStore(STORE).get(key);
      rq.onsuccess = () => resolve(rq.result === undefined ? null : rq.result);
      rq.onerror = () => reject(rq.error);
    }));
  }
  function idbSet(key, val) {
    return openDB().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(val, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    }));
  }
  function idbKeys() {
    return openDB().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const rq = tx.objectStore(STORE).getAllKeys();
      rq.onsuccess = () => resolve(rq.result || []);
      rq.onerror = () => reject(rq.error);
    }));
  }

  // One-time migration: copy anything already saved under localStorage
  // (from before this engine existed, or from a browser without IDB) into
  // IndexedDB, so nothing is ever lost when this ships to existing users.
  async function migrateOnce() {
    if (!idbOK) return;
    try {
      const flag = await idbGet('__migrated_v1');
      if (flag) return;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k === 'wt_theme') continue;
        const raw = localStorage.getItem(k);
        try { await idbSet(k, JSON.parse(raw)); } catch (e) { await idbSet(k, raw); }
      }
      await idbSet('__migrated_v1', true);
    } catch (e) { /* best effort */ }
  }
  const migrationDone = migrateOnce();

  // ---- Public API (overrides the localStorage-only versions in app.js) ----
  window.storeGet = async function storeGet(key) {
    if (idbOK) {
      try {
        await migrationDone;
        const val = await idbGet(key);
        if (val !== null) return val;
        // fall through to localStorage in case IDB write hasn't landed yet
      } catch (e) { /* fall back below */ }
    }
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }
    catch (e) { console.error('storage get failed', e); return null; }
  };

  window.storeSet = async function storeSet(key, val) {
    let ok = true;
    if (idbOK) {
      try { await idbSet(key, val); } catch (e) { ok = false; }
    }
    // Keep a lightweight localStorage mirror for small keys only, so the
    // app still boots instantly even before IndexedDB has opened, and so
    // data survives on browsers where IndexedDB gets cleared aggressively.
    try {
      const json = JSON.stringify(val);
      if (json && json.length < 150000) localStorage.setItem(key, json);
    } catch (e) { /* quota or non-serializable — IDB copy still stands */ }
    return ok;
  };

  window.storeDelete = async function storeDelete(key) {
    if (idbOK) {
      try {
        const db = await openDB();
        await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).delete(key);
          tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
        });
      } catch (e) { /* ignore */ }
    }
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
  };

  window.estimateStorageUsage = async function estimateStorageUsage() {
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        if (est && est.usage) return est.usage;
      }
    } catch (e) { /* fall through */ }
    try {
      let bytes = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        bytes += (k.length + (localStorage.getItem(k) || '').length) * 2;
      }
      return bytes;
    } catch (e) { return 0; }
  };

  // ---- Online / offline indicator, wired into the sidebar + mobile topbar ----
  function paintConnectivity() {
    const online = navigator.onLine;
    document.querySelectorAll('.conn-badge').forEach(el => {
      el.classList.toggle('conn-online', online);
      el.classList.toggle('conn-offline', !online);
      el.setAttribute('title', online ? 'Online — changes save instantly' : 'Offline — still saving to this device');
      const label = el.querySelector('.conn-label');
      if (label) label.textContent = online ? 'Online' : 'Offline';
    });
  }
  window.addEventListener('online', () => { paintConnectivity(); if (typeof toast === 'function') toast('Back online.'); });
  window.addEventListener('offline', () => { paintConnectivity(); if (typeof toast === 'function') toast('You are offline — everything keeps working and saves locally.'); });
  document.addEventListener('DOMContentLoaded', paintConnectivity);
  window.paintConnectivity = paintConnectivity;
})();
