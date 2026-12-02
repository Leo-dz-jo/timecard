/* ===================== STORAGE HELPERS ===================== */

async function storeGet(key) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }
  catch (e) { console.error('storage get failed', e); return null; }
}
async function storeSet(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); return true; }
  catch (e) { console.error('storage set failed', e); return null; }
}


async function persistUserData(username, data) {
  let toSave = data;
  if (data && data.profile && (data.profile.avatarPhoto || data.profile.coverPhoto)) {
    toSave = Object.assign({}, data, { profile: Object.assign({}, data.profile) });
    delete toSave.profile.avatarPhoto;
    delete toSave.profile.coverPhoto;
  }
  const ok = await storeSet('wt_data:' + username, toSave);
  if (!ok) toast("Couldn't save — your browser's local storage may be full.");
  return ok;
}
async function loadUserPhotos(username, profile) {
  try {
    const avatar = await storeGet('wt_photo:' + username + ':avatar');
    const cover = await storeGet('wt_photo:' + username + ':cover');
    profile.avatarPhoto = avatar || null;
    profile.coverPhoto = cover || null;
  } catch (e) { /* no photos saved yet */ }
  return profile;
}
async function estimateStorageUsage() {
  try {
    let bytes = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      bytes += (k.length + (localStorage.getItem(k) || '').length) * 2; // UTF-16
    }
    return bytes;
  } catch (e) { return 0; }
}


function compressImage(file, maxW, maxH, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      img.onerror = reject;
      img.onload = () => {
        let { width, height } = img;
        const ratio = Math.min(1, maxW / width, maxH / height);
        width = Math.round(width * ratio); height = Math.round(height * ratio);
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ===================== THEME ===================== */
const SUN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.7 15.3a8.5 8.5 0 1 1-10-11 7 7 0 0 0 10 11z"/></svg>';

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}
function paintThemeKnobs() {
  const theme = currentTheme();
  const icon = theme === 'light' ? SUN_ICON : MOON_ICON;
  ['ttKnobAuth', 'ttKnobSide', 'ttKnobMobile', 'ttKnobProfile'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = icon;
  });
}
function initTheme() {
  // data-theme was already set synchronously in <head> to avoid a flash;
  // this just syncs the toggle knob icons on load.
  paintThemeKnobs();
}
function toggleTheme() {
  const next = currentTheme() === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('wt_theme', next); } catch (e) { }
  paintThemeKnobs();
}

/* ===================== STATE ===================== */
let currentUser = null; // {username, fullName}
let userData = null; // {schedule, attendance:{date:{...}}, workflow:{date:[items]}}
let calCursor = new Date();
let clockTimer = null;

function todayStr(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function fmtTime(d = new Date()) {
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
function fmtTimeParts(d = new Date()) {
  const full = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const m = full.match(/^(.*?)\s?(AM|PM)?$/i);
  return { digits: (m && m[1]) ? m[1].trim() : full, ampm: (m && m[2]) ? m[2].toUpperCase() : '' };
}
function hhmmToMinutes(hhmm) {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}
function minutesToHours(mins) { return Math.round((mins / 60) * 100) / 100; }
function isOnBreak(rec) {
  if (!rec || !rec.breaks || rec.breaks.length === 0) return false;
  const last = rec.breaks[rec.breaks.length - 1];
  return !last.end;
}
function totalBreakMinutes(rec, includeOngoing = true) {
  if (!rec || !rec.breaks) return 0;
  let total = 0;
  const nowMin = (() => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); })();
  rec.breaks.forEach(b => {
    if (b.end) {
      let w = hhmmToMinutes(b.end) - hhmmToMinutes(b.start); if (w < 0) w += 24 * 60;
      total += w;
    } else if (includeOngoing) {
      let w = nowMin - hhmmToMinutes(b.start); if (w < 0) w += 24 * 60;
      total += w;
    }
  });
  return total;
}
function computeHoursForRecord(rec, ds) {
  if (!rec || !rec.timeIn) return 0;
  const inMin = hhmmToMinutes(rec.timeIn);
  let outMin = rec.timeOut ? hhmmToMinutes(rec.timeOut) : null;
  if (outMin === null) {
    if (ds !== todayStr()) return 0;
    const now = new Date();
    outMin = now.getHours() * 60 + now.getMinutes();
  }
  let w = outMin - inMin; if (w < 0) w += 24 * 60;
  const breakMin = ds === todayStr() ? totalBreakMinutes(rec, true) : totalBreakMinutes(rec, false);
  w = Math.max(0, w - breakMin);
  return minutesToHours(w);
}
function computeHoursForDate(ds) {
  return computeHoursForRecord(userData.attendance[ds], ds);
}
function simpleHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) { hash = ((hash << 5) - hash) + str.charCodeAt(i); hash |= 0; }
  return String(hash);
}
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 2200);
}
function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map(s => s[0].toUpperCase()).join('');
}

const DEFAULT_SCHEDULE = {
  0: { off: true, start: '00:00', end: '00:00' },
  1: { off: false, start: '09:00', end: '18:00' },
  2: { off: false, start: '09:00', end: '18:00' },
  3: { off: false, start: '09:00', end: '18:00' },
  4: { off: false, start: '09:00', end: '18:00' },
  5: { off: false, start: '09:00', end: '18:00' },
  6: { off: false, start: '09:00', end: '18:00' }
};
const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function emptyUserData() {
  return {
    schedule: JSON.parse(JSON.stringify(DEFAULT_SCHEDULE)),
    attendance: {},
    workflow: {},
    payroll: { hourlyRate: 0, deductions: {} },
    profile: { bio: '', jobTitle: '', email: '', phone: '', coverPhoto: null, avatarPhoto: null },
    settings: { notifyClockIn: false, notifyBreak: false, notifyClockOut: false, showEmailInDirectory: true }
  };
}

/* ===================== PASSWORD UX: STRENGTH METER + SHOW/HIDE ===================== */
const EYE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 12S5 5 12 5s10.5 7 10.5 7-3.5 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.2A10.4 10.4 0 0 1 12 5c7 0 10.5 7 10.5 7a17.7 17.7 0 0 1-3.2 4.3M6.6 6.6C3.4 8.6 1.5 12 1.5 12s3.5 7 10.5 7a10 10 0 0 0 4.2-.9"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

function initPwEyeIcons() {
  document.querySelectorAll('.pw-eye').forEach(btn => { if (!btn.innerHTML.trim()) btn.innerHTML = EYE_ICON; });
}
function togglePwVisibility(inputId, btn) {
  const el = document.getElementById(inputId);
  if (!el) return;
  const willShow = el.type === 'password';
  el.type = willShow ? 'text' : 'password';
  btn.setAttribute('aria-label', willShow ? 'Hide password' : 'Show password');
  // Play a quick "blink" — the lid closes over the current icon, we swap the
  // SVG at the mid-point, then it opens back up on the new icon.
  btn.classList.remove('pw-eye-blink');
  // Force reflow so re-adding the class restarts the animation on rapid clicks.
  void btn.offsetWidth;
  btn.classList.add('pw-eye-blink');
  setTimeout(() => { btn.innerHTML = willShow ? EYE_OFF_ICON : EYE_ICON; }, 110);
  setTimeout(() => { btn.classList.remove('pw-eye-blink'); }, 260);
  el.focus({ preventScroll: true });
}

function passwordStrength(pw) {
  if (!pw) return { label: 'Enter a password', cls: '', pct: 0 };
  if (pw.length < 4) return { label: 'Too short', cls: 'pw-weak', pct: 12 };
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (score <= 1) return { label: 'Weak', cls: 'pw-weak', pct: 28 };
  if (score === 2) return { label: 'Fair', cls: 'pw-fair', pct: 52 };
  if (score === 3) return { label: 'Good', cls: 'pw-good', pct: 76 };
  return { label: 'Strong', cls: 'pw-strong', pct: 100 };
}
function updatePwStrength(inputId, fillId, labelId) {
  const el = document.getElementById(inputId);
  const fill = document.getElementById(fillId);
  const label = document.getElementById(labelId);
  if (!el || !fill || !label) return;
  const s = passwordStrength(el.value);
  fill.style.width = s.pct + '%';
  fill.className = 'pw-strength-fill' + (s.cls ? ' ' + s.cls : '');
  label.textContent = s.label;
  label.className = 'pw-strength-label' + (s.cls ? ' ' + s.cls : '');
}
function onRegPasswordInput() { updatePwStrength('regPassword', 'regPwStrengthFill', 'regPwStrengthLabel'); }

function clampNumberInput(el, max) {
  if (el.value === '') return;
  let v = parseFloat(el.value);
  if (isNaN(v)) return;
  // Only rewrite the field when a real clamp is needed. Rewriting el.value on every
  // keystroke (even to the same parsed number) strips a trailing "." or trailing
  // zeros the user is still typing (e.g. "12." -> parseFloat -> 12 -> "12", so the
  // dot could never be entered). Leave valid in-range values alone.
  if (v > max) { el.value = max; return; }
  if (v < 0) { el.value = 0; return; }
}
function escapeHtmlText(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ===================== REGISTRATION: EMAIL/PHONE VERIFICATION ===================== */

const EMAILJS_SERVICE_ID = 'service_yehinzi';
const EMAILJS_TEMPLATE_ID = 'template_ojg910o';
const EMAILJS_PUBLIC_KEY = 'yN2aft5Y5luTLaA-q';
const EMAILJS_READY = !!(EMAILJS_SERVICE_ID && EMAILJS_TEMPLATE_ID && EMAILJS_PUBLIC_KEY && window.emailjs);

if (EMAILJS_READY) {
  try { emailjs.init({ publicKey: EMAILJS_PUBLIC_KEY }); } catch (e) { console.error('EmailJS init failed', e); }
}

let regContactMethod = 'email';
let regSentCode = null;
let regVerified = false;
let regVerifiedValue = null;
let regCodeSending = false;

function selectContactMethod(type) {
  regContactMethod = type;
  document.getElementById('contactTabEmail').classList.toggle('active', type === 'email');
  document.getElementById('contactTabPhone').classList.toggle('active', type === 'phone');
  document.getElementById('regContactLabel').textContent = type === 'email' ? 'Email address' : 'Phone number';
  const input = document.getElementById('regContactValue');
  input.placeholder = type === 'email' ? 'you@example.com' : '+1 555 123 4567';
  input.autocomplete = type === 'email' ? 'email' : 'tel';
  input.value = '';
  resetRegVerification();
}
function resetRegVerification() {
  regSentCode = null; regVerified = false; regVerifiedValue = null;
  const codeField = document.getElementById('regCodeField');
  if (codeField) codeField.classList.add('hidden');
  const codeInput = document.getElementById('regCodeInput');
  if (codeInput) codeInput.value = '';
  const status = document.getElementById('regVerifyStatus');
  if (status) { status.textContent = ''; status.className = 'verify-status'; }
}
function onRegContactValueChanged() {
  if (regVerified) resetRegVerification();
}
function validContactFormat(type, val) {
  if (type === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
  return /^[0-9+()\-\s]{7,20}$/.test(val);
}
async function sendRegCode() {
  const val = document.getElementById('regContactValue').value.trim();
  if (!validContactFormat(regContactMethod, val)) {
    toast(regContactMethod === 'email' ? 'Enter a valid email address.' : 'Enter a valid phone number.');
    return;
  }
  if (regCodeSending) return;
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const status = document.getElementById('regVerifyStatus');
  const btn = document.getElementById('sendCodeBtn');
  const canRealEmail = regContactMethod === 'email' && EMAILJS_READY;

  if (canRealEmail) {
    regCodeSending = true;
    const prevLabel = btn.textContent;
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, { to_email: val, code, app_name: 'Timecard' });
      regSentCode = code;
      regVerified = false;
      document.getElementById('regCodeField').classList.remove('hidden');
      document.getElementById('regCodeHint').textContent = 'Check ' + val + ' — the code can take a minute to arrive.';
      status.textContent = 'Real email sent to ' + val + '. Enter the code from your inbox below.';
      status.className = 'verify-status pending';
      toast('Verification email sent to ' + val + '.');
    } catch (e) {
      console.error('EmailJS send failed', e);
      toast('Could not send the email — check your EmailJS setup. Falling back to demo mode.');
      sendRegCodeDemo(val, code, status);
    } finally {
      regCodeSending = false;
      btn.disabled = false; btn.textContent = prevLabel;
    }
  } else {
    sendRegCodeDemo(val, code, status);
  }
}
function sendRegCodeDemo(val, code, status) {
  regSentCode = code;
  regVerified = false;
  document.getElementById('regCodeField').classList.remove('hidden');
  const demoNote = regContactMethod === 'email' && !EMAILJS_READY
    ? 'Demo mode (EmailJS isn\'t configured yet — see EMAILJS CONFIG in app.js) — your code is ' + code + '.'
    : 'Demo mode — no real message is sent. Your code is ' + code + '.';
  document.getElementById('regCodeHint').textContent = demoNote;
  status.textContent = 'Code sent to ' + val + '. Enter it below to verify.';
  status.className = 'verify-status pending';
  toast('Verification code sent: ' + code);
}
function verifyRegCode() {
  const entered = document.getElementById('regCodeInput').value.trim();
  const val = document.getElementById('regContactValue').value.trim();
  if (!regSentCode) { toast('Send a code first.'); return; }
  if (entered !== regSentCode) { toast('Incorrect code. Please try again.'); return; }
  regVerified = true; regVerifiedValue = val;
  const status = document.getElementById('regVerifyStatus');
  status.textContent = (regContactMethod === 'email' ? 'Email' : 'Phone number') + ' verified ✓';
  status.className = 'verify-status verified';
  toast('Verified successfully.');
}

/* ===================== AUTH ===================== */
function switchAuthTab(which) {
  document.getElementById('tabLogin').classList.toggle('active', which === 'login');
  document.getElementById('tabRegister').classList.toggle('active', which === 'register');

  const loginForm = document.getElementById('loginForm');
  const registerForm = document.getElementById('registerForm');
  const formClasses = ['form-active', 'form-hidden-left', 'form-hidden-right'];

  if (which === 'login') {
    loginForm.classList.remove(...formClasses); loginForm.classList.add('form-active');
    registerForm.classList.remove(...formClasses); registerForm.classList.add('form-hidden-right');
  } else {
    registerForm.classList.remove(...formClasses); registerForm.classList.add('form-active');
    loginForm.classList.remove(...formClasses); loginForm.classList.add('form-hidden-left');
  }
  document.getElementById('authError').classList.add('hidden');
}
function showAuthError(msg) {
  const e = document.getElementById('authError');
  e.textContent = msg; e.classList.remove('hidden');
}

/* ---- In-app confirm dialog ----
   Native window.confirm()/alert() dialogs are known to leave an Electron
   BrowserWindow unable to reliably receive further clicks or keystrokes
   until the page is reloaded. This Promise-based helper replaces every
   confirm() call in the app with a normal in-page modal instead. */
let _appConfirmResolve = null;
function appConfirm(message) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('appConfirmModal');
    if (!overlay) { resolve(window.confirm(message)); return; } // markup missing — degrade gracefully
    document.getElementById('appConfirmMessage').textContent = message;
    _appConfirmResolve = resolve;
    overlay.classList.add('show');
    setTimeout(() => document.getElementById('appConfirmOkBtn').focus(), 50);
  });
}
function _resolveAppConfirm(result) {
  const overlay = document.getElementById('appConfirmModal');
  if (overlay) overlay.classList.remove('show');
  const resolve = _appConfirmResolve;
  _appConfirmResolve = null;
  if (resolve) resolve(result);
}

async function handleRegister(evt) {
  evt.preventDefault();
  const fullName = document.getElementById('regFullName').value.trim();
  const username = document.getElementById('regUsername').value.trim().toLowerCase();
  const password = document.getElementById('regPassword').value;
  const contactVal = document.getElementById('regContactValue').value.trim();
  if (!fullName || !username || !password || !contactVal) { showAuthError('Fill in all fields.'); return false; }
  if (password.length > 16) { showAuthError('Password must be 16 characters or fewer.'); return false; }
  if (!validContactFormat(regContactMethod, contactVal)) {
    showAuthError(regContactMethod === 'email' ? 'Enter a valid email address.' : 'Enter a valid phone number.');
    return false;
  }
  if (!regVerified || regVerifiedValue !== contactVal) {
    showAuthError('Please verify your ' + (regContactMethod === 'email' ? 'email' : 'phone number') + ' with the code sent to it.');
    return false;
  }
  let users = await storeGet('wt_users') || [];
  if (users.find(u => u.username === username)) { showAuthError('That username is already taken.'); return false; }
  if (users.find(u => u.contactValue && u.contactValue.toLowerCase() === contactVal.toLowerCase())) {
    showAuthError('That ' + (regContactMethod === 'email' ? 'email' : 'phone number') + ' is already registered.');
    return false;
  }
  const newUser = { username, fullName, passwordHash: simpleHash(password), createdAt: new Date().toISOString(), isAdmin: false, suspended: false, contactType: regContactMethod, contactValue: contactVal };
  users.push(newUser);
  await storeSet('wt_users', users);
  await storeSet('wt_data:' + username, emptyUserData());
  resetRegVerification();
  document.getElementById('registerForm').reset();
  switchAuthTab('login');
  toast('Account created! Please log in.');
  return false;
}

async function handleLogin(evt) {
  evt.preventDefault();
  const username = document.getElementById('loginUsername').value.trim().toLowerCase();
  const password = document.getElementById('loginPassword').value;
  let users = await storeGet('wt_users') || [];
  const u = users.find(u => u.username === username);
  if (!u || u.passwordHash !== simpleHash(password)) { showAuthError('Incorrect username or password.'); return false; }
  if (u.suspended) { showAuthError('This account has been suspended. Contact your administrator.'); return false; }
  await storeSet('wt_session', { username });
  await enterApp(u);
  return false;
}

async function tryResumeSession() {
  const session = await storeGet('wt_session');
  if (session && session.username) {
    let users = await storeGet('wt_users') || [];
    const u = users.find(x => x.username === session.username);
    if (u && !u.suspended) { await enterApp(u); return; }
    if (u && u.suspended) { await storeSet('wt_session', { username: null }); }
  }
  document.getElementById('authScreen').style.display = 'flex';
}

async function enterApp(userObj) {
  currentUser = { username: userObj.username, fullName: userObj.fullName, createdAt: userObj.createdAt, isAdmin: !!userObj.isAdmin };
  userData = await storeGet('wt_data:' + currentUser.username) || emptyUserData();
  if (!userData.schedule) userData.schedule = JSON.parse(JSON.stringify(DEFAULT_SCHEDULE));
  if (!userData.attendance) userData.attendance = {};
  if (!userData.workflow) userData.workflow = {};
  if (!userData.payroll) userData.payroll = { hourlyRate: 0, deductions: {} };
  if (!userData.payroll.deductions) userData.payroll.deductions = {};
  if (!userData.profile) userData.profile = { bio: '', jobTitle: '', email: '', phone: '', coverPhoto: null, avatarPhoto: null };
  await loadUserPhotos(currentUser.username, userData.profile);
  if (!userData.settings) userData.settings = { notifyClockIn: false, notifyBreak: false, notifyClockOut: false, showEmailInDirectory: true };
  if (userData.settings.showEmailInDirectory === undefined) userData.settings.showEmailInDirectory = true;

  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('appScreen').style.display = 'block';

  document.getElementById('sideUserName').textContent = currentUser.fullName;
  document.getElementById('greeting').textContent = 'Hi, ' + currentUser.fullName.split(' ')[0];
  updateAvatarDisplays();

  const navAdminSide = document.getElementById('navAdminSide');
  const navAdminMobile = document.getElementById('navAdminMobile');
  if (navAdminSide) navAdminSide.classList.toggle('hidden', !currentUser.isAdmin);
  if (navAdminMobile) navAdminMobile.classList.toggle('hidden', !currentUser.isAdmin);

  showView('dashboard');
  startClock();
  initPwEyeIcons();
  updateFeaturesBadge();
  initWeather();
  initConnStatus();
  startAdminIdleWatch();
  if (currentUser.isAdmin) cleanupOldVerificationData();
}

async function confirmLogout() {
  if (!(await appConfirm('Log out of Timecard?'))) return;
  logout();
}

async function logout(reason) {
  await storeSet('wt_session', { username: null });
  currentUser = null; userData = null;
  lastReminderMinuteChecked = null;
  clearInterval(clockTimer);
  stopAdminIdleWatch();
  document.getElementById('appScreen').style.display = 'none';
  document.getElementById('authScreen').style.display = 'flex';
  document.getElementById('loginForm').reset();
  document.getElementById('registerForm').reset();
  resetRegVerification();
  switchAuthTab('login');
  if (reason) toast(reason);
}

/* ===================== ADMIN IDLE AUTO-LOGOUT ===================== */
// On a shared kiosk device, an admin who walks away while still logged in
// hands anyone at the keyboard full account control (delete/reset/grant
// admin, payroll edits, etc). This auto-logs an admin session out after a
// period of no interaction. Regular member sessions are left alone since
// they're lower risk and people are often mid-task on the shared device.
const ADMIN_IDLE_LIMIT_MS = 10 * 60 * 1000; // 10 minutes
let _adminIdleTimer = null;
let _adminLastActivityAt = 0;
const _adminIdleActivityHandler = () => { _adminLastActivityAt = Date.now(); };

function startAdminIdleWatch() {
  stopAdminIdleWatch();
  if (!currentUser || !currentUser.isAdmin) return;
  _adminLastActivityAt = Date.now();
  ['mousemove', 'keydown', 'click', 'touchstart', 'scroll'].forEach(evt =>
    window.addEventListener(evt, _adminIdleActivityHandler, { passive: true }));
  _adminIdleTimer = setInterval(() => {
    if (!currentUser || !currentUser.isAdmin) { stopAdminIdleWatch(); return; }
    if (Date.now() - _adminLastActivityAt >= ADMIN_IDLE_LIMIT_MS) {
      logout('You were logged out after being inactive — admin sessions auto-lock on this device for security.');
    }
  }, 15000);
}

function stopAdminIdleWatch() {
  ['mousemove', 'keydown', 'click', 'touchstart', 'scroll'].forEach(evt =>
    window.removeEventListener(evt, _adminIdleActivityHandler));
  if (_adminIdleTimer) { clearInterval(_adminIdleTimer); _adminIdleTimer = null; }
}

/* ===================== VERIFICATION DATA RETENTION ===================== */
// Clock-in verification photos and GPS pings are sensitive personal data.
// Left forever, they just accumulate on the shared device indefinitely.
// This purges verification photos/location older than the configured
// retention window (default 90 days), keeping the rest of the attendance
// record (status, hours, notes) intact. Runs automatically whenever an
// admin logs in, and can also be run on demand from the Admin dashboard.
const DEFAULT_VERIFICATION_RETENTION_DAYS = 90;

async function getVerificationRetentionDays() {
  const v = await storeGet('wt_verification_retention_days');
  return (typeof v === 'number' && v > 0) ? v : DEFAULT_VERIFICATION_RETENTION_DAYS;
}

async function saveVerificationRetentionDays(days) {
  const n = Math.max(1, parseInt(days, 10) || DEFAULT_VERIFICATION_RETENTION_DAYS);
  await storeSet('wt_verification_retention_days', n);
  return n;
}

async function cleanupOldVerificationData(showToast) {
  const retentionDays = await getVerificationRetentionDays();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - retentionDays);
  const cutoffStr = todayStr(cutoff);

  const users = await storeGet('wt_users') || [];
  let purgedCount = 0;
  for (const u of users) {
    const data = await storeGet('wt_data:' + u.username) || {};
    if (!data.attendance) continue;
    let changed = false;
    Object.keys(data.attendance).forEach(ds => {
      if (ds >= cutoffStr) return; // still within retention window
      const rec = data.attendance[ds];
      if (rec && (rec.verifyIn || rec.verifyOut)) {
        delete rec.verifyIn;
        delete rec.verifyOut;
        changed = true;
        purgedCount++;
      }
    });
    if (changed) await storeSet('wt_data:' + u.username, data);
  }
  await storeSet('wt_verification_last_cleanup', new Date().toISOString());
  if (showToast) toast(purgedCount > 0 ? `Cleared ${purgedCount} old verification record(s).` : 'No old verification data to clear.');
  if (typeof renderAdminDataRetention === 'function') renderAdminDataRetention();
  return purgedCount;
}

async function renderAdminDataRetention() {
  const input = document.getElementById('admRetentionDays');
  const lastEl = document.getElementById('admRetentionLast');
  if (!input) return;
  input.value = await getVerificationRetentionDays();
  const last = await storeGet('wt_verification_last_cleanup');
  lastEl.textContent = last ? ('Last cleaned up ' + new Date(last).toLocaleString()) : 'Not run yet on this device.';
}

async function saveAndRunRetentionCleanup() {
  const input = document.getElementById('admRetentionDays');
  await saveVerificationRetentionDays(input.value);
  await cleanupOldVerificationData(true);
}

/* ===================== NAVIGATION ===================== */
function showView(name) {
  if (name === 'admin' && !(currentUser && currentUser.isAdmin)) return;
  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
  document.getElementById('view-' + name).classList.remove('hidden');
  document.querySelectorAll('.nav-item[data-view]').forEach(n => {
    n.classList.toggle('active', n.dataset.view === name);
  });
  if (name === 'calendar') renderCalendar();
  if (name === 'overtime') renderOvertime();
  if (name === 'reports') { if (typeof renderReports === 'function') renderReports(); }
  if (name === 'schedule') { renderSchedule(); if (typeof renderMySwapRequests === 'function') renderMySwapRequests(); }
  if (name === 'workflow') renderWorkflow();
  if (name === 'payroll') renderPayroll();
  if (name === 'profile') renderProfile();
  if (name === 'dashboard') renderDashboard();
  if (name === 'admin') renderAdmin();
  if (name === 'insights') renderInsights();
  if (name === 'features') renderFeaturesHub();
}

/* ===================== CLOCK / TIME IN-OUT ===================== */
function startClock() {
  clearInterval(clockTimer);
  clockTimer = setInterval(() => {
    const now = new Date();
    const lc = document.getElementById('liveClock');
    if (lc) { const parts = fmtTimeParts(now); lc.textContent = parts.digits; const ap = document.getElementById('liveAmpm'); if (ap) ap.textContent = parts.ampm; }
    const ld = document.getElementById('liveDate');
    if (ld) ld.textContent = now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
    if (userData) {
      const rec = userData.attendance[todayStr()];
      const th = document.getElementById('todayHours');
      if (th) { th.textContent = computeHoursForDate(todayStr()).toFixed(1); }
      const tb = document.getElementById('todayBreak');
      if (tb) { tb.textContent = minutesToHours(totalBreakMinutes(rec, true)).toFixed(1); }
      checkReminders();
    }
  }, 1000);
}

function getScheduleFor(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const dow = d.getDay();
  return userData.schedule[dow];
}

async function handleClock() {
  const date = todayStr();
  const sched = getScheduleFor(date);
  let rec = userData.attendance[date] || {};
  const now = new Date();
  const nowHHMM = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');

  if (!rec.timeIn) {
    rec.timeIn = nowHHMM;
    rec.breaks = rec.breaks || [];
    const graceMin = 10;
    const schedStart = sched && !sched.off ? hhmmToMinutes(sched.start) : null;
    if (schedStart !== null && hhmmToMinutes(nowHHMM) > schedStart + graceMin) {
      rec.status = 'late';
    } else {
      rec.status = 'present';
    }
    showStamp('IN', 'var(--teal)');
    toast('Clocked in at ' + nowHHMM);
  } else if (!rec.timeOut) {
    if (isOnBreak(rec)) {
      rec.breaks[rec.breaks.length - 1].end = nowHHMM;
      toast('Break ended automatically at clock out.');
    }
    rec.timeOut = nowHHMM;
    const inMin = hhmmToMinutes(rec.timeIn);
    const outMin = hhmmToMinutes(rec.timeOut);
    let worked = outMin - inMin;
    if (worked < 0) worked += 24 * 60;
    worked = Math.max(0, worked - totalBreakMinutes(rec, false));
    if (sched && !sched.off) {
      const schedEnd = hhmmToMinutes(sched.end);
      const schedStart = hhmmToMinutes(sched.start);
      const schedMinutes = schedEnd - schedStart;
      const overtimeMin = Math.max(0, worked - schedMinutes);
      rec.overtimeHours = minutesToHours(overtimeMin);
    } else if (sched && sched.off) {
      rec.overtimeHours = minutesToHours(worked);
    }
    showStamp('OUT', 'var(--amber)');
    toast('Clocked out at ' + nowHHMM + '. Have a good rest.');
  } else {
    toast('Already clocked in and out for today.');
    return;
  }
  userData.attendance[date] = rec;
  await persistUserData(currentUser.username, userData);
  renderDashboard();
}

async function toggleBreak() {
  const date = todayStr();
  let rec = userData.attendance[date] || {};
  if (!rec.timeIn || rec.timeOut) { toast('Clock in first to take a break.'); return; }
  const now = new Date();
  const nowHHMM = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  if (!rec.breaks) rec.breaks = [];
  if (isOnBreak(rec)) {
    rec.breaks[rec.breaks.length - 1].end = nowHHMM;
    toast('Break ended at ' + nowHHMM);
  } else {
    rec.breaks.push({ start: nowHHMM, end: null });
    toast('Break started at ' + nowHHMM);
  }
  userData.attendance[date] = rec;
  await persistUserData(currentUser.username, userData);
  renderDashboard();
}

async function resetTodayClock() {
  const date = todayStr();
  const rec = userData.attendance[date];
  if (!rec || !rec.timeIn) { toast('Nothing to reset yet.'); return; }
  if (!(await appConfirm("Reset today's time in/out and breaks? This can't be undone."))) return;
  delete userData.attendance[date];
  await persistUserData(currentUser.username, userData);
  const stamp = document.getElementById('stamp');
  if (stamp) stamp.classList.remove('show');
  toast("Today's clock has been reset.");
  renderDashboard();
}

function showStamp(text, color) {
  const s = document.getElementById('stamp');
  s.textContent = text;
  s.style.color = color;
  s.style.borderColor = color;
  s.classList.remove('show');
  void s.offsetWidth;
  s.classList.add('show');
}

function statusPill(status) {
  const map = { present: ['pill-present', 'Present'], late: ['pill-late', 'Late'], absent: ['pill-absent', 'Absent'], off: ['pill-off', 'Day off'], pending: ['pill-pending', 'Pending'] };
  const [cls, label] = map[status] || map.pending;
  return `<span class="status-pill ${cls}"><span class="dot"></span>${label}</span>`;
}

/* ===================== DASHBOARD ===================== */
function renderDashboard() {
  if (!currentUser) return;
  const date = todayStr();
  const now = new Date();
  document.getElementById('todayLabel').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  document.getElementById('liveDate').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });

  const rec = userData.attendance[date] || {};
  const sched = getScheduleFor(date);

  let status = rec.status;
  if (!status) { status = (sched && sched.off) ? 'off' : 'pending'; }
  document.getElementById('statusPillWrap').innerHTML = statusPill(status);

  const onBreak = isOnBreak(rec);
  document.getElementById('breakBadge').innerHTML = onBreak
    ? `<span class="status-pill pill-late"><span class="dot"></span>On break</span>`
    : '';

  document.getElementById('todayIn').textContent = rec.timeIn || '—';
  document.getElementById('todayOut').textContent = rec.timeOut || '—';
  document.getElementById('todayBreak').textContent = minutesToHours(totalBreakMinutes(rec, true)).toFixed(1);
  document.getElementById('todayHours').textContent = computeHoursForDate(date).toFixed(1);

  const btn = document.getElementById('clockBtn');
  const breakBtn = document.getElementById('breakBtn');
  const resetBtn = document.getElementById('resetBtn');
  if (!rec.timeIn) {
    btn.textContent = 'Clock in'; btn.disabled = false;
    breakBtn.style.display = 'none';
    resetBtn.style.display = 'none';
  } else if (!rec.timeOut) {
    btn.textContent = 'Clock out'; btn.disabled = false;
    breakBtn.style.display = 'inline-flex';
    breakBtn.textContent = onBreak ? 'End break' : 'Start break';
    breakBtn.classList.toggle('btn-primary', onBreak);
    resetBtn.style.display = 'inline-flex';
  } else {
    btn.textContent = 'Done for today'; btn.disabled = true;
    breakBtn.style.display = 'none';
    resetBtn.style.display = 'inline-flex';
  }

  const box = document.getElementById('todayScheduleBox');
  if (!sched || sched.off) {
    box.innerHTML = 'No shift scheduled today.';
  } else {
    box.innerHTML = `<strong style="font-family:'JetBrains Mono',monospace;">${sched.start} – ${sched.end}</strong>`;
  }

  // week hours
  const { weekTotal, weekSched } = computeWeekHours(new Date());
  document.getElementById('statWeekHours').textContent = weekTotal.toFixed(1);
  document.getElementById('statWeekSub').textContent = 'of scheduled ' + weekSched.toFixed(1);

  // estimated pay this week
  const earnBox = document.getElementById('dashEarningsBox');
  if (earnBox) {
    const rate = (userData.payroll && userData.payroll.hourlyRate) || 0;
    if (rate > 0) {
      earnBox.innerHTML = `<strong style="font-family:'JetBrains Mono',monospace;font-size:18px;color:var(--text);">$${(weekTotal * rate).toFixed(2)}</strong> so far this week <span style="color:var(--text-faint);">(${weekTotal.toFixed(1)} hrs × $${rate.toFixed(2)}/hr)</span>`;
    } else {
      earnBox.innerHTML = `Set an hourly rate in <a href="#" onclick="showView('payroll');return false;" style="color:var(--amber);">Payroll</a> to see live earnings here.`;
    }
  }

  // OT month
  document.getElementById('statOTMonth').textContent = computeOvertimeForMonth(now.getFullYear(), now.getMonth()).toFixed(1);

  // workflow preview
  const items = (userData.workflow[date] || []);
  const wfBox = document.getElementById('dashWorkflowPreview');
  if (items.length === 0) {
    wfBox.innerHTML = `<div class="empty-state" style="padding:14px;">No tasks logged yet today.</div>`;
  } else {
    wfBox.innerHTML = items.slice(0, 4).map(it => `
      <div style="display:flex;align-items:center;gap:9px;padding:6px 0;font-size:13.5px;">
        <span style="color:${it.done ? 'var(--teal)' : 'var(--text-faint)'};">${it.done ? '✓' : '○'}</span>
        <span style="${it.done ? 'text-decoration:line-through;color:var(--text-faint);' : ''}">${escapeHtml(it.text)}</span>
      </div>`).join('');
  }
}

/* ===================== WEATHER WIDGET (dashboard) ===================== */
/* Real current-conditions data from Open-Meteo (free, no API key) using the
   browser's own geolocation — no server involved, so it works from any
   device without any setup. Reverse-geocoding (city name) uses BigDataCloud's
   free client-side endpoint, also keyless. Cached for 20 minutes so the
   dashboard doesn't re-fetch on every render. */
const WEATHER_CACHE_MS = 20 * 60 * 1000;
function updateConnStatus() {
  const online = navigator.onLine;
  document.querySelectorAll('.conn-badge').forEach((el) => {
    el.classList.toggle('conn-online', online);
    el.classList.toggle('conn-offline', !online);
    el.title = online ? 'Connected' : 'No internet connection — changes are saved on this device';
  });
  document.querySelectorAll('.conn-label').forEach((el) => {
    el.textContent = online ? (typeof t === 'function' ? t('conn.online') : 'Online') : (typeof t === 'function' ? t('conn.offline') : 'Offline');
  });
}

function initConnStatus() {
  updateConnStatus();
  window.addEventListener('online', updateConnStatus);
  window.addEventListener('offline', updateConnStatus);
}

function wmoWeather(code) {
  const map = {
    0: ['☀️', 'Clear sky'], 1: ['🌤️', 'Mostly clear'], 2: ['⛅', 'Partly cloudy'], 3: ['☁️', 'Overcast'],
    45: ['🌫️', 'Fog'], 48: ['🌫️', 'Freezing fog'],
    51: ['🌦️', 'Light drizzle'], 53: ['🌦️', 'Drizzle'], 55: ['🌧️', 'Dense drizzle'],
    56: ['🌧️', 'Freezing drizzle'], 57: ['🌧️', 'Freezing drizzle'],
    61: ['🌧️', 'Light rain'], 63: ['🌧️', 'Rain'], 65: ['🌧️', 'Heavy rain'],
    66: ['🌧️', 'Freezing rain'], 67: ['🌧️', 'Freezing rain'],
    71: ['❄️', 'Light snow'], 73: ['❄️', 'Snow'], 75: ['❄️', 'Heavy snow'], 77: ['❄️', 'Snow grains'],
    80: ['🌦️', 'Rain showers'], 81: ['🌧️', 'Rain showers'], 82: ['⛈️', 'Violent showers'],
    85: ['🌨️', 'Snow showers'], 86: ['🌨️', 'Snow showers'],
    95: ['⛈️', 'Thunderstorm'], 96: ['⛈️', 'Thunderstorm + hail'], 99: ['⛈️', 'Thunderstorm + hail']
  };
  return map[code] || ['🌡️', 'Weather'];
}
function setWeatherUI({ icon, temp, desc, loc, showRetry, feels, humidity, wind, hiLo, updated }) {
  const iconEl = document.getElementById('weatherIcon');
  const tempEl = document.getElementById('weatherTemp');
  const descEl = document.getElementById('weatherDesc');
  const locEl = document.getElementById('weatherLoc');
  const retryBtn = document.getElementById('weatherRetryBtn');
  const feelsEl = document.getElementById('weatherFeels');
  const humidityEl = document.getElementById('weatherHumidity');
  const windEl = document.getElementById('weatherWind');
  const hiLoEl = document.getElementById('weatherHiLo');
  const updatedEl = document.getElementById('weatherUpdated');
  if (!iconEl) return;
  if (icon !== undefined) iconEl.textContent = icon;
  if (temp !== undefined) tempEl.textContent = temp;
  if (desc !== undefined) descEl.textContent = desc;
  if (loc !== undefined) locEl.textContent = loc;
  if (feelsEl) feelsEl.textContent = feels !== undefined ? feels : '—';
  if (humidityEl) humidityEl.textContent = humidity !== undefined ? humidity : '—';
  if (windEl) windEl.textContent = wind !== undefined ? wind : '—';
  if (hiLoEl) hiLoEl.textContent = hiLo !== undefined ? hiLo : '—';
  if (updatedEl) updatedEl.textContent = updated !== undefined ? updated : '';
  if (retryBtn) retryBtn.textContent = showRetry ? 'Enable location' : 'Refresh';
}
function weatherUpdatedLabel(ts) {
  try {
    return 'Updated ' + new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch (e) { return ''; }
}

async function initWeather(forcePrompt) {
  if (!navigator.geolocation) { setWeatherUI({ icon: '🌡️', temp: '--°', desc: 'Location not supported', loc: '', showRetry: false }); return; }

  // Serve a fresh cache immediately so the widget isn't blank while we re-check.
  const cacheRaw = localStorage.getItem('wt_weather_cache');
  if (cacheRaw && !forcePrompt) {
    try {
      const cache = JSON.parse(cacheRaw);
      if (Date.now() - cache.ts < WEATHER_CACHE_MS) {
        setWeatherUI({
          icon: cache.icon, temp: cache.temp, desc: cache.desc, loc: cache.loc, showRetry: false,
          feels: cache.feels, humidity: cache.humidity, wind: cache.wind, hiLo: cache.hiLo,
          updated: weatherUpdatedLabel(cache.ts)
        });
        return;
      }
    } catch (e) { /* ignore bad cache */ }
  }

  setWeatherUI({ desc: 'Fetching weather…', showRetry: false });
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude, longitude } = pos.coords;
      try {
        const wRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,relative_humidity_2m,apparent_temperature,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`);
        const wData = await wRes.json();
        const cur = wData.current || {};
        const daily = wData.daily || {};
        const [icon, desc] = wmoWeather(cur.weather_code);
        const temp = (cur.temperature_2m !== undefined) ? Math.round(cur.temperature_2m) + '°F' : '--°';
        const feels = (cur.apparent_temperature !== undefined) ? Math.round(cur.apparent_temperature) + '°F' : '—';
        const humidity = (cur.relative_humidity_2m !== undefined) ? Math.round(cur.relative_humidity_2m) + '%' : '—';
        const wind = (cur.wind_speed_10m !== undefined) ? Math.round(cur.wind_speed_10m) + ' mph' : '—';
        const hiArr = daily.temperature_2m_max, loArr = daily.temperature_2m_min;
        const hiLo = (hiArr && hiArr[0] !== undefined && loArr && loArr[0] !== undefined)
          ? Math.round(hiArr[0]) + '° / ' + Math.round(loArr[0]) + '°' : '—';

        let loc = 'Your location';
        try {
          const gRes = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latitude}&longitude=${longitude}&localityLanguage=en`);
          const gData = await gRes.json();
          loc = gData.city || gData.locality || gData.principalSubdivision || loc;
        } catch (e) { /* reverse-geocoding is a nice-to-have, not critical */ }

        const ts = Date.now();
        setWeatherUI({ icon, temp, desc, loc, showRetry: false, feels, humidity, wind, hiLo, updated: weatherUpdatedLabel(ts) });
        localStorage.setItem('wt_weather_cache', JSON.stringify({ icon, temp, desc, loc, feels, humidity, wind, hiLo, ts }));
      } catch (e) {
        console.error('Weather fetch failed', e);
        setWeatherUI({ icon: '🌡️', temp: '--°', desc: 'Weather unavailable', loc: '', showRetry: false });
      }
    },
    (err) => {
      setWeatherUI({ icon: '📍', temp: '', desc: 'Location access needed for weather', loc: '', showRetry: true });
    },
    { timeout: 10000, maximumAge: WEATHER_CACHE_MS }
  );
}

function computeWeekHours(refDate) {
  const day = refDate.getDay();
  const monday = new Date(refDate);
  monday.setDate(refDate.getDate() - ((day + 6) % 7));
  let total = 0, sched = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday); d.setDate(monday.getDate() + i);
    const ds = todayStr(d);
    const rec = userData.attendance[ds];
    const s = getScheduleFor(ds);
    if (s && !s.off) sched += minutesToHours(hhmmToMinutes(s.end) - hhmmToMinutes(s.start));
    if (rec && rec.timeIn) {
      const inMin = hhmmToMinutes(rec.timeIn);
      const outMin = rec.timeOut ? hhmmToMinutes(rec.timeOut) : null;
      if (outMin !== null) {
        let w = outMin - inMin; if (w < 0) w += 24 * 60;
        total += minutesToHours(w);
      }
    }
  }
  return { weekTotal: total, weekSched: sched };
}

function computeOvertimeForMonth(year, month) {
  let total = 0;
  Object.keys(userData.attendance).forEach(ds => {
    const d = new Date(ds + 'T00:00:00');
    if (d.getFullYear() === year && d.getMonth() === month) {
      total += (userData.attendance[ds].overtimeHours || 0);
    }
  });
  return total;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ===================== CALENDAR ===================== */
function calShift(n) { calCursor.setMonth(calCursor.getMonth() + n); renderCalendar(); }
function calToday() { calCursor = new Date(); renderCalendar(); }

let bulkMode = false;
let selectedDates = new Set();

function toggleBulkMode() {
  bulkMode = !bulkMode;
  const btn = document.getElementById('bulkToggleBtn');
  btn.textContent = bulkMode ? 'Cancel selecting' : 'Select multiple';
  btn.classList.toggle('btn-primary', bulkMode);
  if (!bulkMode) selectedDates.clear();
  document.getElementById('bulkBar').classList.toggle('hidden', !bulkMode);
  updateBulkBar();
  renderCalendar();
}
function updateBulkBar() {
  const n = selectedDates.size;
  document.getElementById('bulkCount').textContent = n + (n === 1 ? ' day selected' : ' days selected');
}
function clearBulkSelection() {
  selectedDates.clear();
  updateBulkBar();
  renderCalendar();
}
function cellClick(ds) {
  if (bulkMode) {
    if (selectedDates.has(ds)) selectedDates.delete(ds); else selectedDates.add(ds);
    updateBulkBar();
    renderCalendar();
  } else {
    openDayModal(ds);
  }
}

function renderCalendar() {
  const y = calCursor.getFullYear(), m = calCursor.getMonth();
  document.getElementById('calMonthLabel').textContent = calCursor.toLocaleDateString([], { month: 'long', year: 'numeric' });

  const dowWrap = document.getElementById('calDow');
  dowWrap.innerHTML = DOW_NAMES.map(n => `<div class="cal-dow">${n}</div>`).join('');

  const firstDay = new Date(y, m, 1).getDay();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const grid = document.getElementById('calGrid');
  let html = '';
  for (let i = 0; i < firstDay; i++) html += `<div class="cal-cell empty"></div>`;
  const todayS = todayStr();
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(y, m, day);
    const ds = todayStr(d);
    const rec = userData.attendance[ds];
    const sched = getScheduleFor(ds);
    let status = rec ? rec.status : null;
    if (!status) {
      if (sched && sched.off) status = 'off';
      else if (ds < todayS) status = 'absent';
      else status = null;
    }
    let tagHtml = '';
    if (status === 'present') tagHtml = `<span class="cal-tag" style="background:var(--teal-dim);color:var(--teal);">In</span>`;
    else if (status === 'late') tagHtml = `<span class="cal-tag" style="background:var(--amber-dim);color:var(--amber);">Late</span>`;
    else if (status === 'absent') tagHtml = `<span class="cal-tag" style="background:var(--red-dim);color:var(--red);">Absent</span>`;
    else if (status === 'off') tagHtml = `<span class="cal-tag" style="background:var(--panel);color:var(--slate);">Off</span>`;
    const hrs = computeHoursForDate(ds);
    const hoursHtml = hrs > 0 ? `<span class="mono" style="font-size:9.5px;color:var(--text-faint);">${hrs.toFixed(1)}h</span>` : '';
    const isSelected = selectedDates.has(ds);
    html += `<div class="cal-cell ${ds === todayS ? 'today' : ''} ${isSelected ? 'selected' : ''}" onclick="cellClick('${ds}')" tabindex="0" role="button" aria-label="${d.toLocaleDateString([], { month: 'long', day: 'numeric' })}${status ? ', ' + status : ''}">
      <div class="cal-daynum">${day}</div>
      <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:4px;">${tagHtml}${hoursHtml}</div>
    </div>`;
  }
  grid.innerHTML = html;
}

let activeModalDate = null;
function openDayModal(ds) {
  activeModalDate = ds;
  const rec = userData.attendance[ds] || {};
  const sched = getScheduleFor(ds);
  const d = new Date(ds + 'T00:00:00');
  document.getElementById('dayModalTitle').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  document.getElementById('dayStatus').value = rec.status || (sched && sched.off ? 'off' : 'present');
  document.getElementById('dayTimeIn').value = rec.timeIn || '';
  document.getElementById('dayTimeOut').value = rec.timeOut || '';
  document.getElementById('dayOvertime').value = rec.overtimeHours || '';
  document.getElementById('dayNote').value = rec.note || '';
  document.getElementById('dayModal').classList.add('show');
  recalcDayModalHours();
}
function closeDayModal() { document.getElementById('dayModal').classList.remove('show'); activeModalDate = null; }
function recalcDayModalHours() {
  const box = document.getElementById('dayHoursWorked');
  const inV = document.getElementById('dayTimeIn').value;
  const outV = document.getElementById('dayTimeOut').value;
  if (!inV || !outV) { box.value = '—'; return; }
  let w = hhmmToMinutes(outV) - hhmmToMinutes(inV);
  if (w < 0) w += 24 * 60;
  box.value = minutesToHours(w).toFixed(2) + ' hrs';
}

async function saveDayRecord() {
  if (!activeModalDate) return;
  const rec = {
    status: document.getElementById('dayStatus').value,
    timeIn: document.getElementById('dayTimeIn').value || null,
    timeOut: document.getElementById('dayTimeOut').value || null,
    overtimeHours: parseFloat(document.getElementById('dayOvertime').value) || 0,
    note: document.getElementById('dayNote').value.trim()
  };
  userData.attendance[activeModalDate] = rec;
  await persistUserData(currentUser.username, userData);
  closeDayModal();
  renderCalendar();
  renderDashboard();
  toast('Day updated.');
}
async function clearDayRecord() {
  if (!activeModalDate) return;
  delete userData.attendance[activeModalDate];
  await persistUserData(currentUser.username, userData);
  closeDayModal();
  renderCalendar();
  renderDashboard();
  toast('Record cleared.');
}

/* ---------- Bulk edit (multiple selected days at once) ---------- */
function openBulkModal() {
  if (selectedDates.size === 0) { toast('Select at least one day first.'); return; }
  document.getElementById('bulkModalTitle').textContent = 'Edit ' + selectedDates.size + (selectedDates.size === 1 ? ' day' : ' days');
  document.getElementById('bulkModal').classList.add('show');
}
function closeBulkModal() { document.getElementById('bulkModal').classList.remove('show'); }

async function saveBulkEdit() {
  const applyStatus = document.getElementById('bulkApplyStatus').checked;
  const applyIn = document.getElementById('bulkApplyIn').checked;
  const applyOut = document.getElementById('bulkApplyOut').checked;
  const applyOT = document.getElementById('bulkApplyOT').checked;
  const applyNote = document.getElementById('bulkApplyNote').checked;

  if (!applyStatus && !applyIn && !applyOut && !applyOT && !applyNote) {
    toast('Check at least one field to apply.');
    return;
  }

  const status = document.getElementById('bulkStatus').value;
  const timeIn = document.getElementById('bulkTimeIn').value;
  const timeOut = document.getElementById('bulkTimeOut').value;
  const overtime = parseFloat(document.getElementById('bulkOvertime').value) || 0;
  const note = document.getElementById('bulkNote').value.trim();
  const count = selectedDates.size;

  selectedDates.forEach(ds => {
    const rec = userData.attendance[ds] || {};
    if (applyStatus) rec.status = status;
    if (applyIn) rec.timeIn = timeIn || null;
    if (applyOut) rec.timeOut = timeOut || null;
    if (applyOT) rec.overtimeHours = overtime;
    if (applyNote) rec.note = note;
    userData.attendance[ds] = rec;
  });

  await persistUserData(currentUser.username, userData);
  closeBulkModal();
  toggleBulkMode();
  renderCalendar();
  renderDashboard();
  toast('Updated ' + count + (count === 1 ? ' day.' : ' days.'));
}

async function clearBulkRecords() {
  const count = selectedDates.size;
  if (count === 0) { toast('Select at least one day first.'); return; }
  selectedDates.forEach(ds => delete userData.attendance[ds]);
  await persistUserData(currentUser.username, userData);
  closeBulkModal();
  toggleBulkMode();
  renderCalendar();
  renderDashboard();
  toast('Cleared ' + count + (count === 1 ? ' day.' : ' days.'));
}

/* ===================== OVERTIME ===================== */
function renderOvertime() {
  const now = new Date();
  document.getElementById('otThisMonth').textContent = computeOvertimeForMonth(now.getFullYear(), now.getMonth()).toFixed(1) + ' hrs';
  let weekOT = 0;
  const day = now.getDay(); const monday = new Date(now); monday.setDate(now.getDate() - ((day + 6) % 7));
  for (let i = 0; i < 7; i++) { const d = new Date(monday); d.setDate(monday.getDate() + i); const rec = userData.attendance[todayStr(d)]; if (rec) weekOT += (rec.overtimeHours || 0); }
  document.getElementById('otThisWeek').textContent = weekOT.toFixed(1) + ' hrs';

  let allTime = 0;
  const rows = [];
  Object.keys(userData.attendance).sort().reverse().forEach(ds => {
    const rec = userData.attendance[ds];
    if (rec.overtimeHours && rec.overtimeHours > 0) {
      allTime += rec.overtimeHours;
      rows.push({ ds, rec });
    }
  });
  document.getElementById('otAllTime').textContent = allTime.toFixed(1) + ' hrs';

  const wrap = document.getElementById('otTableWrap');
  if (rows.length === 0) {
    wrap.innerHTML = `<div class="empty-state">No overtime logged yet. It shows up here once you clock out past your scheduled end time.</div>`;
    return;
  }
  wrap.innerHTML = `<table class="data"><thead><tr><th>Date</th><th>Time in</th><th>Time out</th><th>Overtime</th></tr></thead><tbody>
    ${rows.map(({ ds, rec }) => {
    const d = new Date(ds + 'T00:00:00');
    return `<tr><td>${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</td><td class="mono">${rec.timeIn || '—'}</td><td class="mono">${rec.timeOut || '—'}</td><td class="mono" style="color:var(--amber);font-weight:600;">${rec.overtimeHours.toFixed(2)} hrs</td></tr>`;
  }).join('')}
  </tbody></table>`;
}

function exportCSV() {
  const rows = [['Date', 'Status', 'Time In', 'Time Out', 'Overtime Hours', 'Note']];
  Object.keys(userData.attendance).sort().forEach(ds => {
    const r = userData.attendance[ds];
    rows.push([ds, r.status || '', r.timeIn || '', r.timeOut || '', r.overtimeHours || 0, (r.note || '').replace(/,/g, ';')]);
  });
  const csv = rows.map(r => r.join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'attendance_' + currentUser.username + '.csv';
  a.click();
  URL.revokeObjectURL(url);
}

/* ===================== SCHEDULE ===================== */
function renderSchedule() {
  const editor = document.getElementById('scheduleEditor');
  let html = '';
  for (let dow = 1; dow <= 6; dow++) { html += scheduleRowHtml(dow); }
  html += scheduleRowHtml(0);
  editor.innerHTML = html;

  const upcoming = document.getElementById('upcomingSchedule');
  let uhtml = '';
  const now = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now); d.setDate(now.getDate() + i);
    const ds = todayStr(d);
    const s = getScheduleFor(ds);
    uhtml += `<div class="sched-row" style="grid-template-columns:110px 1fr;">
      <div class="sched-day">${i === 0 ? 'Today' : d.toLocaleDateString([], { weekday: 'short' })}, ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}</div>
      <div style="color:var(--text-dim);font-size:13.5px;">${s && !s.off ? `<span class="mono">${s.start} – ${s.end}</span>` : 'Day off'}</div>
    </div>`;
  }
  upcoming.innerHTML = uhtml;
}
function scheduleRowHtml(dow) {
  const s = userData.schedule[dow];
  return `<div class="sched-row">
    <div class="sched-day">${DOW_FULL[dow]}</div>
    <input type="time" id="schedStart${dow}" value="${s.start}" ${s.off ? 'disabled' : ''}>
    <input type="time" id="schedEnd${dow}" value="${s.end}" ${s.off ? 'disabled' : ''}>
    <label class="toggle"><input type="checkbox" id="schedOff${dow}" ${s.off ? 'checked' : ''} onchange="toggleDayOff(${dow})"> Off</label>
  </div>`;
}
function toggleDayOff(dow) {
  const off = document.getElementById('schedOff' + dow).checked;
  document.getElementById('schedStart' + dow).disabled = off;
  document.getElementById('schedEnd' + dow).disabled = off;
}
async function saveSchedule() {
  for (let dow = 0; dow <= 6; dow++) {
    const off = document.getElementById('schedOff' + dow).checked;
    userData.schedule[dow] = {
      off,
      start: document.getElementById('schedStart' + dow).value || '09:00',
      end: document.getElementById('schedEnd' + dow).value || '18:00'
    };
  }
  await persistUserData(currentUser.username, userData);
  toast('Schedule saved.');
  renderSchedule();
  renderDashboard();
}

/* ===================== WORKFLOW ===================== */
let wfSelectedDate = todayStr();
function onWfDateChange() {
  wfSelectedDate = document.getElementById('wfDatePicker').value || todayStr();
  renderWorkflow();
}
function renderWorkflow() {
  document.getElementById('wfDatePicker').value = wfSelectedDate;
  const d = new Date(wfSelectedDate + 'T00:00:00');
  const isToday = wfSelectedDate === todayStr();
  document.getElementById('wfDateLabel').textContent = (isToday ? 'Today — ' : '') + d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

  renderWorkflowChart();

  const items = userData.workflow[wfSelectedDate] || [];
  const list = document.getElementById('wfList');
  if (items.length === 0) {
    list.innerHTML = `<div class="empty-state">No tasks logged for this day yet. Add what you're working on below.</div>`;
  } else {
    list.innerHTML = items.map((it, idx) => `
      <div class="wf-item">
        <div class="wf-check ${it.done ? 'done' : ''}" onclick="toggleWfItem(${idx})" tabindex="0" role="checkbox" aria-checked="${it.done ? 'true' : 'false'}" aria-label="Mark task done"></div>
        <div style="flex:1;">
          <div class="wf-text ${it.done ? 'done' : ''}">${escapeHtml(it.text)}</div>
          <div class="wf-time">${it.time}</div>
        </div>
        <button class="mini-btn" onclick="deleteWfItem(${idx})">Remove</button>
      </div>`).join('');
  }
}
async function addWorkflowItem() {
  const input = document.getElementById('wfInput');
  const text = input.value.trim();
  if (!text) return;
  if (!userData.workflow[wfSelectedDate]) userData.workflow[wfSelectedDate] = [];
  userData.workflow[wfSelectedDate].push({ text, time: fmtTime(), done: false });
  await persistUserData(currentUser.username, userData);
  input.value = '';
  renderWorkflow();
  if (wfSelectedDate === todayStr()) renderDashboard();
}
async function toggleWfItem(idx) {
  userData.workflow[wfSelectedDate][idx].done = !userData.workflow[wfSelectedDate][idx].done;
  await persistUserData(currentUser.username, userData);
  renderWorkflow();
  if (wfSelectedDate === todayStr()) renderDashboard();
}
async function deleteWfItem(idx) {
  userData.workflow[wfSelectedDate].splice(idx, 1);
  await persistUserData(currentUser.username, userData);
  renderWorkflow();
  if (wfSelectedDate === todayStr()) renderDashboard();
}

function renderWorkflowChart() {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const ds = todayStr(d);
    const items = userData.workflow[ds] || [];
    days.push({ ds, d, total: items.length, done: items.filter(x => x.done).length });
  }
  const maxVal = Math.max(1, ...days.map(x => x.total));
  const w = 640, h = 170, padL = 26, padR = 10, padT = 14, padB = 26;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const stepX = days.length > 1 ? plotW / (days.length - 1) : 0;
  const xAt = i => padL + i * stepX;
  const yAt = v => padT + plotH - (v / maxVal) * plotH;

  let gridlines = '';
  const gridCount = 3;
  for (let g = 0; g <= gridCount; g++) {
    const gy = padT + (plotH / gridCount) * g;
    gridlines += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${w - padR}" y2="${gy.toFixed(1)}" stroke="var(--border-soft)" stroke-width="1"/>`;
  }

  const totalPoints = days.map((day, i) => `${xAt(i).toFixed(1)},${yAt(day.total).toFixed(1)}`).join(' ');
  const donePoints = days.map((day, i) => `${xAt(i).toFixed(1)},${yAt(day.done).toFixed(1)}`).join(' ');
  const totalDots = days.map((day, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(day.total).toFixed(1)}" r="3" fill="var(--text-faint)"><title>${day.total} logged on ${day.d.toLocaleDateString([], { month: 'short', day: 'numeric' })}</title></circle>`).join('');
  const doneDots = days.map((day, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(day.done).toFixed(1)}" r="3.5" fill="var(--amber)" style="filter:drop-shadow(0 0 5px var(--glow-a));"><title>${day.done} completed on ${day.d.toLocaleDateString([], { month: 'short', day: 'numeric' })}</title></circle>`).join('');
  const labels = days.map((day, i) => `<text x="${xAt(i).toFixed(1)}" y="${h - 6}" font-size="10" fill="var(--text-faint)" text-anchor="middle">${day.d.toLocaleDateString([], { weekday: 'short' })}</text>`).join('');

  const svg = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    ${gridlines}
    <polyline points="${totalPoints}" fill="none" stroke="var(--text-faint)" stroke-width="1.5" stroke-dasharray="4 3"/>
    <polyline points="${donePoints}" fill="none" stroke="var(--amber)" stroke-width="2.5" style="filter:drop-shadow(0 0 6px var(--glow-a));"/>
    ${totalDots}${doneDots}${labels}
  </svg>`;
  document.getElementById('wfChartWrap').innerHTML = svg;

  const totalTasks = days.reduce((s, x) => s + x.total, 0);
  const totalDone = days.reduce((s, x) => s + x.done, 0);
  document.getElementById('wfChartSub').textContent = totalDone + ' of ' + totalTasks + ' tasks completed';
}

/* ===================== INSIGHTS / ANALYTICS ===================== */
function renderInsights() {
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const ds = todayStr(d);
    days.push({ ds, d, hours: computeHoursForDate(ds) });
  }
  renderHoursBarChart(days);

  // monthly status breakdown + punctuality
  const now = new Date();
  const counts = { present: 0, late: 0, absent: 0, off: 0 };
  let totalHoursMonth = 0, otMonth = 0;
  Object.keys(userData.attendance).forEach(ds => {
    const d = new Date(ds + 'T00:00:00');
    if (d.getFullYear() !== now.getFullYear() || d.getMonth() !== now.getMonth()) return;
    const rec = userData.attendance[ds];
    if (rec.status && counts.hasOwnProperty(rec.status)) counts[rec.status]++;
    totalHoursMonth += computeHoursForRecord(rec, ds);
    otMonth += (rec.overtimeHours || 0);
  });
  renderStatusDonut(counts);

  const workedDays = counts.present + counts.late;
  const punctuality = workedDays > 0 ? Math.round((counts.present / workedDays) * 100) : 100;
  document.getElementById('insPunctuality').textContent = punctuality + '%';
  document.getElementById('insAvgHours').textContent = (days.reduce((s, x) => s + x.hours, 0) / 14).toFixed(1);
  document.getElementById('insMonthHours').textContent = totalHoursMonth.toFixed(1);
  document.getElementById('insMonthOT').textContent = otMonth.toFixed(1);
}

function renderHoursBarChart(days) {
  const w = 680, h = 200, padL = 32, padR = 10, padT = 14, padB = 28;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const maxVal = Math.max(4, ...days.map(x => x.hours));
  const barGap = 6;
  const barW = (plotW / days.length) - barGap;

  let gridlines = '';
  for (let g = 0; g <= 3; g++) {
    const gy = padT + (plotH / 3) * g;
    gridlines += `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${w - padR}" y2="${gy.toFixed(1)}" stroke="var(--border-soft)" stroke-width="1"/>`;
  }
  const bars = days.map((day, i) => {
    const x = padL + i * (plotW / days.length) + barGap / 2;
    const barH = (day.hours / maxVal) * plotH;
    const y = padT + plotH - barH;
    const isToday = day.ds === todayStr();
    const color = isToday ? 'var(--amber)' : 'var(--teal)';
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${color}" ${isToday ? 'style="filter:drop-shadow(0 0 6px var(--glow-a));"' : ''}><title>${day.hours.toFixed(1)}h on ${day.d.toLocaleDateString([], { month: 'short', day: 'numeric' })}</title></rect>`;
  }).join('');
  const labels = days.map((day, i) => {
    if (i % 2 !== 0) return '';
    const x = padL + i * (plotW / days.length) + (plotW / days.length) / 2;
    return `<text x="${x.toFixed(1)}" y="${h - 8}" font-size="9.5" fill="var(--text-faint)" text-anchor="middle">${day.d.toLocaleDateString([], { day: 'numeric' })}</text>`;
  }).join('');

  document.getElementById('insHoursChart').innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${gridlines}${bars}${labels}</svg>`;
}

function renderStatusDonut(counts) {
  const total = counts.present + counts.late + counts.absent + counts.off;
  const wrap = document.getElementById('insStatusDonut');
  if (total === 0) { wrap.innerHTML = `<div class="empty-state">No attendance recorded this month yet.</div>`; return; }
  const segments = [
    { key: 'present', color: 'var(--teal)', label: 'Present' },
    { key: 'late', color: 'var(--amber)', label: 'Late' },
    { key: 'absent', color: 'var(--red)', label: 'Absent' },
    { key: 'off', color: 'var(--slate)', label: 'Day off' }
  ];
  const r = 54, cx = 64, cy = 64, circumference = 2 * Math.PI * r;
  let offset = 0;
  const arcs = segments.map(seg => {
    const val = counts[seg.key];
    if (val === 0) return '';
    const frac = val / total;
    const dash = frac * circumference;
    const arc = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${seg.color}" stroke-width="16"
      stroke-dasharray="${dash.toFixed(1)} ${(circumference - dash).toFixed(1)}" stroke-dashoffset="${(-offset).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"><title>${seg.label}: ${val}</title></circle>`;
    offset += dash;
    return arc;
  }).join('');
  const legend = segments.filter(s => counts[s.key] > 0).map(s => `<span><span class="legend-swatch" style="background:${s.color};"></span>${s.label} (${counts[s.key]})</span>`).join('');
  wrap.innerHTML = `<div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap;">
    <svg viewBox="0 0 128 128" width="128" height="128">${arcs}</svg>
    <div class="cal-legend" style="margin-top:0;">${legend}</div>
  </div>`;
}

/* ===================== PROFILE ===================== */
function updateAvatarDisplays() {
  if (!currentUser) return;
  const ini = initials(currentUser.fullName);
  const photo = userData && userData.profile ? userData.profile.avatarPhoto : null;
  ['sideAvatar', 'sideAvatarM'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (photo) {
      el.style.backgroundImage = `url(${photo})`;
      el.style.backgroundSize = 'cover';
      el.style.backgroundPosition = 'center';
      el.textContent = '';
    } else {
      el.style.backgroundImage = '';
      el.textContent = ini;
    }
  });
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

async function uploadCoverPhoto(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('Please choose an image file.'); evt.target.value = ''; return; }
  const label = evt.target.previousElementSibling;
  const prevLabel = label ? label.textContent : null;
  if (label) label.textContent = 'Uploading…';
  try {
    const dataUrl = await compressImage(file, 1400, 420, 0.82);
    const ok = await storeSet('wt_photo:' + currentUser.username + ':cover', dataUrl);
    if (!ok) { toast("Couldn't save the cover photo — storage may be full."); return; }
    userData.profile.coverPhoto = dataUrl;
    renderProfile();
    toast('Cover photo updated.');
  } catch (e) {
    console.error(e); toast('That image could not be processed. Try a different file.');
  } finally {
    evt.target.value = '';
    if (label) label.textContent = prevLabel;
  }
}

async function uploadAvatarPhoto(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('Please choose an image file.'); evt.target.value = ''; return; }
  try {
    const dataUrl = await compressImage(file, 400, 400, 0.85);
    const ok = await storeSet('wt_photo:' + currentUser.username + ':avatar', dataUrl);
    if (!ok) { toast("Couldn't save the photo — storage may be full."); return; }
    userData.profile.avatarPhoto = dataUrl;
    renderProfile();
    toast('Profile photo updated.');
  } catch (e) {
    console.error(e); toast('That image could not be processed. Try a different file.');
  } finally {
    evt.target.value = '';
  }
}

async function removeCoverPhoto() {
  userData.profile.coverPhoto = null;
  try { localStorage.removeItem('wt_photo:' + currentUser.username + ':cover'); } catch (e) { }
  renderProfile();
  toast('Cover photo removed.');
}
async function removeAvatarPhoto() {
  userData.profile.avatarPhoto = null;
  try { localStorage.removeItem('wt_photo:' + currentUser.username + ':avatar'); } catch (e) { }
  renderProfile();
  toast('Profile photo removed.');
}

function syncProfileThemeLabel() {
  const lbl = document.getElementById('themeStateLabel');
  if (lbl) lbl.textContent = currentTheme() === 'light' ? 'Light mode' : 'Dark mode';
  paintThemeKnobs();
}

function renderProfile() {
  if (!userData.profile) userData.profile = { bio: '', jobTitle: '', email: '', phone: '', coverPhoto: null, avatarPhoto: null };
  const p = userData.profile;

  document.getElementById('profFullName').value = currentUser.fullName || '';
  document.getElementById('profJobTitle').value = p.jobTitle || '';
  document.getElementById('profEmail').value = p.email || '';
  document.getElementById('profPhone').value = p.phone || '';
  document.getElementById('profBio').value = p.bio || '';
  document.getElementById('profUsername').textContent = currentUser.username;
  document.getElementById('profMemberSince').textContent = currentUser.createdAt
    ? new Date(currentUser.createdAt).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })
    : '—';

  document.getElementById('profileNameDisplay').textContent = currentUser.fullName;
  document.getElementById('profileRoleDisplay').textContent = p.jobTitle || 'Add a job title';

  const cover = document.getElementById('profileCover');
  cover.style.backgroundImage = p.coverPhoto ? `url(${p.coverPhoto})` : '';

  const profAv = document.getElementById('profileAvatar');
  if (p.avatarPhoto) {
    profAv.style.backgroundImage = `url(${p.avatarPhoto})`;
    profAv.style.backgroundSize = 'cover';
    profAv.style.backgroundPosition = 'center';
    profAv.textContent = '';
  } else {
    profAv.style.backgroundImage = '';
    profAv.textContent = initials(currentUser.fullName);
  }

  const removeCoverBtn = document.getElementById('removeCoverBtn');
  if (removeCoverBtn) removeCoverBtn.classList.toggle('hidden', !p.coverPhoto);
  const removeAvatarBtn = document.getElementById('removeAvatarBtn');
  if (removeAvatarBtn) removeAvatarBtn.classList.toggle('hidden', !p.avatarPhoto);

  updateAvatarDisplays();
  syncProfileThemeLabel();
  renderStorageMeter();
  updateBackupHint();
  renderNotificationSettings();
}

async function saveProfile() {
  const newName = document.getElementById('profFullName').value.trim();
  if (!newName) { toast('Full name cannot be empty.'); return; }

  userData.profile.jobTitle = document.getElementById('profJobTitle').value.trim();
  userData.profile.email = document.getElementById('profEmail').value.trim();
  userData.profile.phone = document.getElementById('profPhone').value.trim();
  userData.profile.bio = document.getElementById('profBio').value.trim();
  await persistUserData(currentUser.username, userData);

  if (newName !== currentUser.fullName) {
    let users = await storeGet('wt_users') || [];
    const u = users.find(x => x.username === currentUser.username);
    if (u) { u.fullName = newName; await storeSet('wt_users', users); }
    currentUser.fullName = newName;
    document.getElementById('sideUserName').textContent = newName;
    document.getElementById('greeting').textContent = 'Hi, ' + newName.split(' ')[0];
  }
  renderProfile();
  toast('Profile saved.');
}

async function changePassword() {
  const cur = document.getElementById('profCurPass').value;
  const n1 = document.getElementById('profNewPass').value;
  const n2 = document.getElementById('profNewPass2').value;
  if (!cur || !n1 || !n2) { toast('Fill in all password fields.'); return; }
  if (n1.length < 4) { toast('New password must be at least 4 characters.'); return; }
  if (n1.length > 16) { toast('New password must be 16 characters or fewer.'); return; }
  if (n1 !== n2) { toast('New passwords do not match.'); return; }

  let users = await storeGet('wt_users') || [];
  const u = users.find(x => x.username === currentUser.username);
  if (!u || u.passwordHash !== simpleHash(cur)) { toast('Current password is incorrect.'); return; }

  u.passwordHash = simpleHash(n1);
  await storeSet('wt_users', users);
  document.getElementById('profCurPass').value = '';
  document.getElementById('profNewPass').value = '';
  document.getElementById('profNewPass2').value = '';
  updatePwStrength('profNewPass', 'profPwStrengthFill', 'profPwStrengthLabel');
  toast('Password updated.');
}

/* ===================== PAYROLL ===================== */
let payYear, payMonth, payCutoff;

function initPayPeriodToToday() {
  const now = new Date();
  payYear = now.getFullYear();
  payMonth = now.getMonth();
  payCutoff = now.getDate() <= 15 ? 'A' : 'B';
}
function payToday() { initPayPeriodToToday(); renderPayroll(); }
function payShift(dir) {
  if (payYear === undefined) initPayPeriodToToday();
  if (dir > 0) {
    if (payCutoff === 'A') { payCutoff = 'B'; }
    else { payCutoff = 'A'; payMonth++; if (payMonth > 11) { payMonth = 0; payYear++; } }
  } else {
    if (payCutoff === 'B') { payCutoff = 'A'; }
    else { payCutoff = 'B'; payMonth--; if (payMonth < 0) { payMonth = 11; payYear--; } }
  }
  renderPayroll();
}
function payPeriodRange(year, month, cutoff) {
  const start = cutoff === 'A' ? 1 : 16;
  const end = cutoff === 'A' ? 15 : new Date(year, month + 1, 0).getDate();
  return { start, end };
}
function payPeriodKey(year, month, cutoff) {
  return `${year}-${String(month + 1).padStart(2, '0')}-${cutoff}`;
}

/* ---- Deduction line items (shared by user + admin payroll views) ---- */
function getDeductionArr(dataObj, key) {
  let d = dataObj.payroll.deductions[key];
  if (d === undefined || d === null) d = [];
  if (typeof d === 'number') { d = d > 0 ? [{ id: 'legacy', label: 'Deduction', amount: d }] : []; }
  dataObj.payroll.deductions[key] = d;
  return d;
}
function sumDeductions(arr) { return arr.reduce((s, x) => s + (parseFloat(x.amount) || 0), 0); }
function deductionContext(scope) {
  if (payYear === undefined) initPayPeriodToToday();
  const key = payPeriodKey(payYear, payMonth, payCutoff);
  if (scope === 'admin') {
    return { dataObj: adminTargetData, key, persistFn: () => persistUserData(adminTargetUser.username, adminTargetData), renderFn: renderAdminPayrollTab };
  }
  return { dataObj: userData, key, persistFn: () => persistUserData(currentUser.username, userData), renderFn: renderPayroll };
}
function renderDeductionRows(containerId, arr, scope) {
  const wrap = document.getElementById(containerId);
  if (!wrap) return;
  if (arr.length === 0) { wrap.innerHTML = '<p class="modal-note" style="margin:0 0 6px 0;">No deductions added for this period.</p>'; return; }
  wrap.innerHTML = arr.map(item => `
    <div class="dedu-row">
      <input type="text" class="dedu-label" value="${escapeHtmlText(item.label)}" maxlength="40" placeholder="Deduction name"
        onchange="updateDeductionLabel('${scope}','${item.id}', this.value)">
      <input type="number" class="dedu-amount" value="${item.amount || ''}" step="0.01" min="0" max="1000000" placeholder="0.00"
        oninput="clampNumberInput(this,1000000)" onchange="updateDeductionAmount('${scope}','${item.id}', this.value)">
      <button type="button" class="mini-btn dedu-remove" onclick="removeDeduction('${scope}','${item.id}')" aria-label="Remove deduction">✕</button>
    </div>`).join('');
}
async function addPayDeduction() {
  const { dataObj, key, persistFn, renderFn } = deductionContext('user');
  const arr = getDeductionArr(dataObj, key);
  arr.push({ id: 'd' + Date.now() + Math.random().toString(36).slice(2, 6), label: 'Deduction ' + (arr.length + 1), amount: 0 });
  await persistFn(); renderFn();
}
async function addAdminDeduction() {
  const { dataObj, key, persistFn, renderFn } = deductionContext('admin');
  const arr = getDeductionArr(dataObj, key);
  arr.push({ id: 'd' + Date.now() + Math.random().toString(36).slice(2, 6), label: 'Deduction ' + (arr.length + 1), amount: 0 });
  await persistFn(); renderFn();
}
async function updateDeductionLabel(scope, id, value) {
  const { dataObj, key, persistFn, renderFn } = deductionContext(scope);
  const arr = getDeductionArr(dataObj, key);
  const item = arr.find(x => x.id === id);
  if (item) item.label = value.trim().slice(0, 40) || 'Deduction';
  await persistFn(); renderFn();
}
async function updateDeductionAmount(scope, id, value) {
  const { dataObj, key, persistFn, renderFn } = deductionContext(scope);
  const arr = getDeductionArr(dataObj, key);
  const item = arr.find(x => x.id === id);
  if (item) item.amount = Math.max(0, Math.min(1000000, parseFloat(value) || 0));
  await persistFn(); renderFn();
}
async function removeDeduction(scope, id) {
  const { dataObj, key, persistFn, renderFn } = deductionContext(scope);
  const arr = getDeductionArr(dataObj, key);
  const idx = arr.findIndex(x => x.id === id);
  if (idx > -1) arr.splice(idx, 1);
  await persistFn(); renderFn();
  toast('Deduction removed.');
}

function renderPayroll() {
  if (payYear === undefined) initPayPeriodToToday();
  document.getElementById('payHourlyRate').value = userData.payroll.hourlyRate || '';

  const { start, end } = payPeriodRange(payYear, payMonth, payCutoff);
  const monthName = new Date(payYear, payMonth, 1).toLocaleDateString([], { month: 'long' });
  document.getElementById('payPeriodLabel').textContent = `${monthName} ${start}–${end}, ${payYear}`;

  const rate = userData.payroll.hourlyRate || 0;
  const key = payPeriodKey(payYear, payMonth, payCutoff);
  const deductArr = getDeductionArr(userData, key);
  const deduction = sumDeductions(deductArr);
  renderDeductionRows('payDeductionList', deductArr, 'user');
  document.getElementById('payDeductionTotal').textContent = deduction > 0 ? '−' + deduction.toFixed(2) : '';

  let daysWorked = 0, totalHours = 0;
  const rows = [];
  for (let day = start; day <= end; day++) {
    const d = new Date(payYear, payMonth, day);
    const ds = todayStr(d);
    const rec = userData.attendance[ds];
    const sched = getScheduleFor(ds);
    const isOff = (rec && rec.status === 'off') || (!rec && sched && sched.off);
    const hrs = isOff ? 0 : computeHoursForDate(ds);
    if (!isOff && hrs > 0) { daysWorked++; totalHours += hrs; }
    let statusLabel = 'Absent';
    if (rec && rec.status) statusLabel = rec.status.charAt(0).toUpperCase() + rec.status.slice(1);
    else if (hrs > 0) statusLabel = 'Present';
    rows.push({ d, statusLabel, hrs, isOff, pay: hrs * rate });
  }
  const gross = totalHours * rate;
  const net = gross - deduction;

  document.getElementById('payDaysWorked').textContent = daysWorked;
  document.getElementById('payTotalHours').textContent = totalHours.toFixed(1);
  document.getElementById('payGross').textContent = gross.toFixed(2);
  document.getElementById('payNet').textContent = net.toFixed(2);

  const wrap = document.getElementById('payTableWrap');
  wrap.innerHTML = `<table class="data"><thead><tr><th>Date</th><th>Status</th><th>Hours</th><th>Pay</th></tr></thead><tbody>
    ${rows.map(r => `<tr>
      <td>${r.d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</td>
      <td>${r.isOff ? '<span style="color:var(--slate);">Day off</span>' : r.statusLabel}</td>
      <td class="mono">${r.hrs > 0 ? r.hrs.toFixed(2) : '—'}</td>
      <td class="mono">${r.isOff ? '—' : r.pay.toFixed(2)}</td>
    </tr>`).join('')}
  </tbody></table>`;
}

async function savePayRate() {
  let v = parseFloat(document.getElementById('payHourlyRate').value) || 0;
  v = Math.max(0, Math.min(100000, v));
  userData.payroll.hourlyRate = v;
  await persistUserData(currentUser.username, userData);
  toast('Hourly rate saved.');
  renderPayroll();
}

function renderAll() {
  renderDashboard();
}

/* ===================== NOTIFICATIONS & REMINDERS ===================== */
function notifSupported() { return typeof Notification !== 'undefined'; }

function renderNotificationSettings() {
  if (!userData.settings) userData.settings = { notifyClockIn: false, notifyBreak: false, notifyClockOut: false, showEmailInDirectory: true };
  if (userData.settings.showEmailInDirectory === undefined) userData.settings.showEmailInDirectory = true;
  const s = userData.settings;
  const permEl = document.getElementById('notifPermStatus');
  const cbIn = document.getElementById('notifClockIn');
  const cbBreak = document.getElementById('notifBreak');
  const cbOut = document.getElementById('notifClockOut');
  if (!permEl || !cbIn) return;
  if (!notifSupported()) {
    permEl.textContent = 'Notifications are not supported in this browser.';
  } else if (Notification.permission === 'granted') {
    permEl.textContent = 'Browser notifications are enabled.';
  } else if (Notification.permission === 'denied') {
    permEl.textContent = 'Notifications are blocked in your browser settings. You\'ll still get in-app alerts.';
  } else {
    permEl.textContent = 'Turn on a reminder below to be asked for permission.';
  }
  cbIn.checked = !!s.notifyClockIn;
  cbBreak.checked = !!s.notifyBreak;
  cbOut.checked = !!s.notifyClockOut;

  const cbDir = document.getElementById('privShowEmailDirectory');
  if (cbDir) cbDir.checked = s.showEmailInDirectory !== false;
}

async function toggleNotifSetting(key, checkbox) {
  if (checkbox.checked && notifSupported() && Notification.permission === 'default') {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Permission not granted — you\'ll still get in-app alerts.'); }
  }
  userData.settings[key] = checkbox.checked;
  await persistUserData(currentUser.username, userData);
  renderNotificationSettings();
  toast('Reminder preference saved.');
}

async function togglePrivacySetting(key, checkbox) {
  userData.settings[key] = checkbox.checked;
  await persistUserData(currentUser.username, userData);
  if (typeof invalidateDirectoryCache === 'function') invalidateDirectoryCache();
  toast(checkbox.checked ? 'Your email is visible in the team directory.' : 'Your email is now hidden from the team directory.');
}

function notifyUser(title, body) {
  if (notifSupported() && Notification.permission === 'granted') {
    try { new Notification(title, { body, icon: 'icon.svg' }); return; } catch (e) { }
  }
  toast(title + (body ? ' — ' + body : ''));
}

let lastReminderMinuteChecked = null;
function checkReminders() {
  if (!currentUser || !userData || !userData.settings) return;
  const now = new Date();
  const minuteKey = now.getHours() + ':' + now.getMinutes();
  if (minuteKey === lastReminderMinuteChecked) return; // only evaluate once per minute
  lastReminderMinuteChecked = minuteKey;

  const ds = todayStr();
  const rec = userData.attendance[ds] || {};
  const sched = getScheduleFor(ds);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const flagKey = 'wt_reminders:' + currentUser.username + ':' + ds;
  const flags = JSON.parse(localStorage.getItem(flagKey) || '{}');
  let flagsChanged = false;
  const setFlag = (k) => { flags[k] = true; flagsChanged = true; };

  if (userData.settings.notifyClockIn && sched && !sched.off && !rec.timeIn && !flags.clockIn) {
    const start = hhmmToMinutes(sched.start);
    if (nowMin >= start - 10 && nowMin <= start + 30) {
      notifyUser('Shift starting', `Your shift starts at ${sched.start} — don't forget to clock in.`);
      setFlag('clockIn');
    }
  }
  if (userData.settings.notifyBreak && rec.timeIn && !rec.timeOut && !isOnBreak(rec) && !flags.breakReminder) {
    const inMin = hhmmToMinutes(rec.timeIn);
    let worked = nowMin - inMin; if (worked < 0) worked += 24 * 60;
    worked -= totalBreakMinutes(rec, true);
    if (worked >= 240) {
      notifyUser('Time for a break?', "You've been working for 4+ hours straight.");
      setFlag('breakReminder');
    }
  }
  if (userData.settings.notifyClockOut && rec.timeIn && !rec.timeOut && sched && !sched.off && !flags.clockOut) {
    const end = hhmmToMinutes(sched.end);
    if (nowMin >= end - 10 && nowMin <= end + 5) {
      notifyUser('Shift wrapping up', `Your scheduled shift ends at ${sched.end}.`);
      setFlag('clockOut');
    }
  }
  if (flagsChanged) { try { localStorage.setItem(flagKey, JSON.stringify(flags)); } catch (e) { } }
}

/* ===================== BACKUP / EXPORT / IMPORT ===================== */
const BACKUP_VERSION = 1;

function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportMyData() {
  const payload = {
    kind: 'timecard-user-backup',
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    username: currentUser.username,
    fullName: currentUser.fullName,
    data: userData
  };
  downloadJSON(payload, `timecard_${currentUser.username}_backup.json`);
  try { localStorage.setItem('wt_last_backup:' + currentUser.username, Date.now().toString()); } catch (e) { }
  toast('Backup downloaded.');
  updateBackupHint();
}

function importMyData(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(reader.result);
      const incoming = parsed && parsed.data ? parsed.data : parsed;
      if (!incoming || typeof incoming !== 'object' || !incoming.attendance) {
        toast('That file doesn\'t look like a valid Timecard backup.'); return;
      }
      if (!(await appConfirm('Import this backup? It will replace your current schedule, attendance, workflow and payroll data on this device.'))) return;
      const photos = { avatarPhoto: userData.profile.avatarPhoto, coverPhoto: userData.profile.coverPhoto };
      userData = incoming;
      if (!userData.schedule) userData.schedule = JSON.parse(JSON.stringify(DEFAULT_SCHEDULE));
      if (!userData.attendance) userData.attendance = {};
      if (!userData.workflow) userData.workflow = {};
      if (!userData.payroll) userData.payroll = { hourlyRate: 0, deductions: {} };
      if (!userData.profile) userData.profile = { bio: '', jobTitle: '', email: '', phone: '' };
      if (!userData.settings) userData.settings = { notifyClockIn: false, notifyBreak: false, notifyClockOut: false };
      // keep photos that already live in this browser unless the backup carried its own
      userData.profile.avatarPhoto = incoming.profile && incoming.profile.avatarPhoto ? incoming.profile.avatarPhoto : photos.avatarPhoto;
      userData.profile.coverPhoto = incoming.profile && incoming.profile.coverPhoto ? incoming.profile.coverPhoto : photos.coverPhoto;
      if (incoming.profile && incoming.profile.avatarPhoto) await storeSet('wt_photo:' + currentUser.username + ':avatar', incoming.profile.avatarPhoto);
      if (incoming.profile && incoming.profile.coverPhoto) await storeSet('wt_photo:' + currentUser.username + ':cover', incoming.profile.coverPhoto);
      await persistUserData(currentUser.username, userData);
      toast('Backup imported.');
      renderAll(); renderProfile();
    } catch (e) {
      console.error(e); toast('Could not read that file — is it a Timecard backup JSON?');
    } finally {
      evt.target.value = '';
    }
  };
  reader.readAsText(file);
}

function updateBackupHint() {
  const el = document.getElementById('backupHint');
  if (!el || !currentUser) return;
  const ts = parseInt(localStorage.getItem('wt_last_backup:' + currentUser.username) || '0', 10);
  if (!ts) { el.textContent = "You haven't downloaded a backup yet — it's the only copy of your data if this device is lost."; return; }
  const days = Math.floor((Date.now() - ts) / 86400000);
  el.textContent = days === 0 ? 'Last backup: today.' : `Last backup: ${days} day${days === 1 ? '' : 's'} ago.`;
}

async function renderStorageMeter() {
  const bar = document.getElementById('storageBar');
  const label = document.getElementById('storageLabel');
  if (!bar || !label) return;
  const bytes = await estimateStorageUsage();
  const approxQuota = 5 * 1024 * 1024; // conservative baseline most browsers guarantee
  const pct = Math.min(100, (bytes / approxQuota) * 100);
  bar.style.width = pct.toFixed(1) + '%';
  bar.style.background = pct > 85 ? 'var(--red)' : (pct > 60 ? 'var(--amber)' : 'var(--teal)');
  label.textContent = `${(bytes / 1024).toFixed(0)} KB used on this device (~${pct.toFixed(0)}% of a typical quota)`;
}

/* ---- Admin: full-system backup across every member ---- */
async function exportAllMembers() {
  const users = await storeGet('wt_users') || [];
  const all = [];
  for (const u of users) {
    const data = await storeGet('wt_data:' + u.username) || emptyUserData();
    const avatarPhoto = await storeGet('wt_photo:' + u.username + ':avatar');
    const coverPhoto = await storeGet('wt_photo:' + u.username + ':cover');
    data.profile = data.profile || {};
    if (avatarPhoto) data.profile.avatarPhoto = avatarPhoto;
    if (coverPhoto) data.profile.coverPhoto = coverPhoto;
    all.push({ user: u, data });
  }
  downloadJSON({
    kind: 'timecard-system-backup', version: BACKUP_VERSION, exportedAt: new Date().toISOString(), members: all
  }, `timecard_all_members_backup.json`);
  toast('Full system backup downloaded.');
}

function importAllMembers(evt) {
  const file = evt.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(reader.result);
      if (!parsed || !Array.isArray(parsed.members)) { toast('That file doesn\'t look like a system backup.'); return; }
      if (!(await appConfirm(`Import ${parsed.members.length} member record(s)? Existing members with the same username will be overwritten.`))) return;
      let users = await storeGet('wt_users') || [];
      for (const m of parsed.members) {
        const idx = users.findIndex(x => x.username === m.user.username);
        if (idx > -1) users[idx] = m.user; else users.push(m.user);
        const data = m.data || emptyUserData();
        const avatarPhoto = data.profile && data.profile.avatarPhoto;
        const coverPhoto = data.profile && data.profile.coverPhoto;
        if (data.profile) { delete data.profile.avatarPhoto; delete data.profile.coverPhoto; }
        await storeSet('wt_data:' + m.user.username, data);
        if (avatarPhoto) await storeSet('wt_photo:' + m.user.username + ':avatar', avatarPhoto);
        if (coverPhoto) await storeSet('wt_photo:' + m.user.username + ':cover', coverPhoto);
      }
      await storeSet('wt_users', users);
      toast('System backup imported.');
      renderAdmin();
    } catch (e) {
      console.error(e); toast('Could not read that file.');
    } finally {
      evt.target.value = '';
    }
  };
  reader.readAsText(file);
}

/* ===================== ADMIN ===================== */
const ADMIN_SEED_USERNAME = 'admin';
const ADMIN_SEED_PASSWORD = 'admin123';

async function seedAdminAccount() {
  let users = await storeGet('wt_users') || [];
  if (!users.find(u => u.username === ADMIN_SEED_USERNAME)) {
    users.push({
      username: ADMIN_SEED_USERNAME,
      fullName: 'Administrator',
      passwordHash: simpleHash(ADMIN_SEED_PASSWORD),
      createdAt: new Date().toISOString(),
      isAdmin: true,
      suspended: false
    });
    await storeSet('wt_users', users);
    await storeSet('wt_data:' + ADMIN_SEED_USERNAME, emptyUserData());
  }
}

let adminMembersCache = [];
let adminTargetUsername = null;
let adminTargetUser = null;
let adminTargetData = null;

/* ---- Admin audit log: a lightweight local record of what an admin changed ---- */
const ADMIN_AUDIT_MAX = 50;
function logAdminAction(msg) {
  try {
    const arr = JSON.parse(localStorage.getItem('wt_admin_audit') || '[]');
    arr.unshift({ msg, by: currentUser ? currentUser.fullName : 'Admin', ts: new Date().toISOString() });
    while (arr.length > ADMIN_AUDIT_MAX) arr.pop();
    localStorage.setItem('wt_admin_audit', JSON.stringify(arr));
  } catch (e) { /* audit log is best-effort */ }
}
function renderAdminAudit() {
  const wrap = document.getElementById('admAuditWrap');
  if (!wrap) return;
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem('wt_admin_audit') || '[]'); } catch (e) { }
  if (arr.length === 0) { wrap.innerHTML = '<p class="modal-note" style="margin:0;">No admin actions logged yet.</p>'; return; }
  wrap.innerHTML = arr.map(a => `
    <div style="display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px solid var(--border-soft);font-size:13px;">
      <span>${escapeHtmlText(a.msg)} <span style="color:var(--text-faint);">— ${escapeHtmlText(a.by)}</span></span>
      <span class="mono" style="color:var(--text-faint);white-space:nowrap;">${new Date(a.ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
    </div>`).join('');
}

async function renderAdmin() {
  if (!currentUser || !currentUser.isAdmin) return;
  const users = await storeGet('wt_users') || [];
  const today = todayStr();
  const rows = await Promise.all(users.map(async (u) => {
    const data = await storeGet('wt_data:' + u.username) || emptyUserData();
    const rec = data.attendance ? data.attendance[today] : null;
    let status = rec ? rec.status : null;
    if (!status) {
      const sched = data.schedule ? data.schedule[new Date().getDay()] : null;
      status = (sched && sched.off) ? 'off' : 'pending';
    }
    const rate = (data.payroll && data.payroll.hourlyRate) || 0;
    const weekHours = weekHoursForData(data, new Date());
    return {
      user: u,
      hoursToday: computeHoursForRecord(rec, today),
      status,
      onBreak: isOnBreak(rec),
      weekPayCost: weekHours * rate
    };
  }));
  adminMembersCache = rows;
  renderAdminStats(rows);
  renderAdminTable(rows);
  await renderAdminApprovals();
  renderAdminAudit();
  renderAdminDataRetention();
}
function weekHoursForData(data, refDate) {
  const day = refDate.getDay();
  const monday = new Date(refDate);
  monday.setDate(refDate.getDate() - ((day + 6) % 7));
  let total = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday); d.setDate(monday.getDate() + i);
    const ds = todayStr(d);
    const rec = data.attendance ? data.attendance[ds] : null;
    total += computeHoursForRecord(rec, ds);
  }
  return total;
}
async function renderAdminApprovals() {
  const wrap = document.getElementById('admApprovalsWrap');
  const badge = document.getElementById('admApprovalsBadge');
  if (!wrap) return;
  const all = await loadRequests();
  const pending = all.filter(r => r.status === 'pending');
  document.getElementById('admStatPending').textContent = pending.length;
  if (badge) {
    if (pending.length > 0) { badge.textContent = pending.length > 9 ? '9+' : String(pending.length); badge.classList.remove('hidden'); }
    else badge.classList.add('hidden');
  }
  if (pending.length === 0) { wrap.innerHTML = '<p class="modal-note" style="margin:0;">Nothing waiting on you — all caught up.</p>'; return; }
  wrap.innerHTML = `<div style="overflow-x:auto;"><table class="data"><thead><tr><th>Member</th><th>Type</th><th>Date(s)</th><th>Reason</th><th></th></tr></thead><tbody>
    ${pending.map(r => `<tr><td>${escapeHtmlText(r.fullName)}</td><td>${r.kind === 'leave' ? 'Leave' : 'Sick leave'}</td><td>${requestDateLabel(r)}</td><td>${escapeHtmlText(r.reason) || '—'}</td>
      <td style="white-space:nowrap;text-align:right;">
        <button class="mini-btn" onclick="decideRequest('${r.id}','approved')">Approve</button>
        <button class="mini-btn" onclick="decideRequest('${r.id}','denied')">Deny</button>
      </td></tr>`).join('')}
  </tbody></table></div>`;
}

function renderAdminStats(rows) {
  let onBreakNow = 0, lateToday = 0, payrollCost = 0;
  rows.forEach(r => {
    if (r.onBreak) onBreakNow++;
    if (r.status === 'late') lateToday++;
    payrollCost += r.weekPayCost || 0;
  });
  const clockedInNow = rows.filter(r => r.hoursToday > 0 || r.onBreak).length;
  document.getElementById('admStatTotal').textContent = rows.length;
  document.getElementById('admStatClockedIn').textContent = clockedInNow;
  document.getElementById('admStatBreak').textContent = onBreakNow;
  document.getElementById('admStatLate').textContent = lateToday;
  document.getElementById('admStatPayrollCost').textContent = '₱' + payrollCost.toFixed(0);
}

function renderAdminTable(rows) {
  const wrap = document.getElementById('admMembersWrap');
  const q = (document.getElementById('admSearch').value || '').trim().toLowerCase();
  const filtered = q ? rows.filter(r => r.user.fullName.toLowerCase().includes(q) || r.user.username.toLowerCase().includes(q)) : rows;

  if (filtered.length === 0) {
    wrap.innerHTML = `<div class="empty-state">No members match your search.</div>`;
    return;
  }

  wrap.innerHTML = `<div style="overflow-x:auto;"><table class="data">
    <thead><tr>
    <th>Member</th><th>Today</th><th>Hours</th><th>Member since</th><th></th>
  </tr></thead><tbody>
    ${filtered.map(r => {
    const u = r.user;
    const badges = (u.isAdmin ? '<span class="badge-admin">Admin</span>' : '') + (u.suspended ? '<span class="badge-suspended">Suspended</span>' : '');
    const since = u.createdAt ? new Date(u.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
    return `<tr>
        <td>
          <div class="member-cell">
            <div class="avatar">${initials(u.fullName)}</div>
            <div>
              <div style="font-weight:600;">${escapeHtml(u.fullName)}${badges}</div>
              <div class="mono" style="font-size:11.5px;color:var(--text-faint);">@${escapeHtml(u.username)}</div>
            </div>
          </div>
        </td>
        <td>${statusPill(r.status)}${r.onBreak ? ' <span class="status-pill pill-late"><span class="dot"></span>Break</span>' : ''}</td>
        <td class="mono">${r.hoursToday > 0 ? r.hoursToday.toFixed(1) : '—'}</td>
        <td style="white-space:nowrap;">${since}</td>
        <td style="text-align:right;white-space:nowrap;"><button class="mini-btn" onclick="openMemberModal('${u.username}')">Manage</button></td>
      </tr>`;
  }).join('')}
  </tbody></table></div>`;
}

function filterAdminMembers() {
  renderAdminTable(adminMembersCache);
}

async function openMemberModal(username) {
  const users = await storeGet('wt_users') || [];
  adminTargetUser = users.find(u => u.username === username);
  if (!adminTargetUser) { toast('Member not found.'); return; }
  adminTargetUsername = username;
  adminTargetData = await storeGet('wt_data:' + username) || emptyUserData();
  if (!adminTargetData.schedule) adminTargetData.schedule = JSON.parse(JSON.stringify(DEFAULT_SCHEDULE));
  if (!adminTargetData.attendance) adminTargetData.attendance = {};
  if (!adminTargetData.workflow) adminTargetData.workflow = {};
  if (!adminTargetData.payroll) adminTargetData.payroll = { hourlyRate: 0, deductions: {} };
  if (!adminTargetData.profile) adminTargetData.profile = { bio: '', jobTitle: '', email: '', phone: '' };
  if (!adminTargetData.settings) adminTargetData.settings = { notifyClockIn: false, notifyBreak: false, notifyClockOut: false };
  await loadUserPhotos(username, adminTargetData.profile);

  document.getElementById('adminMemberModalTitle').textContent = adminTargetUser.fullName;
  document.getElementById('admWfDate').value = todayStr();

  renderAdminAccessTab();
  renderAdminScheduleTab();
  renderAdminAttendanceTab();
  renderAdminWorkflowTab();
  renderAdminPayrollTab();
  switchAdminTab('access');
  document.getElementById('adminMemberModal').classList.add('show');
}
function closeMemberModal() {
  document.getElementById('adminMemberModal').classList.remove('show');
  adminTargetUsername = null; adminTargetUser = null; adminTargetData = null;
}
function switchAdminTab(tab) {
  ['access', 'schedule', 'attendance', 'workflow', 'payroll'].forEach(t => {
    document.getElementById('adminTabBtn-' + t).classList.toggle('active', t === tab);
    document.getElementById('adminPanel-' + t).classList.toggle('hidden', t !== tab);
  });
}

/* ---- Access / credentials tab ---- */
function renderAdminAccessTab() {
  const u = adminTargetUser;
  const p = adminTargetData.profile || {};
  document.getElementById('admFullName').value = u.fullName || '';
  document.getElementById('admUsername').value = u.username || '';
  document.getElementById('admJobTitle').value = p.jobTitle || '';
  document.getElementById('admEmail').value = p.email || '';
  document.getElementById('admNewPassword').value = '';
  document.getElementById('admIsAdmin').checked = !!u.isAdmin;
  document.getElementById('admSuspended').checked = !!u.suspended;

  const isSelf = currentUser.username === u.username;
  document.getElementById('admIsAdmin').disabled = isSelf;
  document.getElementById('admSuspended').disabled = isSelf;
}

async function saveAdminAccess() {
  const newFullName = document.getElementById('admFullName').value.trim();
  const newUsername = document.getElementById('admUsername').value.trim().toLowerCase();
  const jobTitle = document.getElementById('admJobTitle').value.trim();
  const email = document.getElementById('admEmail').value.trim();
  const newPassword = document.getElementById('admNewPassword').value;
  const isAdminChecked = document.getElementById('admIsAdmin').checked;
  const suspendedChecked = document.getElementById('admSuspended').checked;
  const isSelf = currentUser.username === adminTargetUser.username;

  if (!newFullName || !newUsername) { toast('Name and username are required.'); return; }
  if (newPassword && newPassword.length < 4) { toast('New password must be at least 4 characters.'); return; }
  if (newPassword && newPassword.length > 16) { toast('New password must be 16 characters or fewer.'); return; }

  // Granting admin access to someone who didn't already have it is high
  // privilege — make the acting admin re-confirm their own password first.
  const isNewAdminGrant = !isSelf && isAdminChecked && !adminTargetUser.isAdmin;
  if (isNewAdminGrant) {
    requestAdminReauth(`grant admin access to ${adminTargetUser.fullName}`, () => _doSaveAdminAccess({
      newFullName, newUsername, jobTitle, email, newPassword, isAdminChecked, suspendedChecked, isSelf
    }));
    return;
  }
  await _doSaveAdminAccess({ newFullName, newUsername, jobTitle, email, newPassword, isAdminChecked, suspendedChecked, isSelf });
}

async function _doSaveAdminAccess({ newFullName, newUsername, jobTitle, email, newPassword, isAdminChecked, suspendedChecked, isSelf }) {
  let users = await storeGet('wt_users') || [];
  const oldUsername = adminTargetUser.username;
  if (newUsername !== oldUsername && users.find(x => x.username === newUsername)) {
    toast('That username is already taken.'); return;
  }

  const idx = users.findIndex(x => x.username === oldUsername);
  if (idx === -1) { toast('Member no longer exists.'); return; }

  users[idx].fullName = newFullName;
  users[idx].username = newUsername;
  if (newPassword) users[idx].passwordHash = simpleHash(newPassword);
  if (!isSelf) {
    users[idx].isAdmin = isAdminChecked;
    users[idx].suspended = suspendedChecked;
  }

  adminTargetData.profile = adminTargetData.profile || {};
  adminTargetData.profile.jobTitle = jobTitle;
  adminTargetData.profile.email = email;

  // move the per-user data record if the username changed
  if (newUsername !== oldUsername) {
    await persistUserData(newUsername, adminTargetData);
    // (old key just becomes orphaned — harmless for localStorage-based storage)
  } else {
    await persistUserData(oldUsername, adminTargetData);
  }
  await storeSet('wt_users', users);

  if (isSelf) {
    currentUser.fullName = newFullName;
    currentUser.username = newUsername;
    document.getElementById('sideUserName').textContent = newFullName;
    document.getElementById('greeting').textContent = 'Hi, ' + newFullName.split(' ')[0];
  }

  toast('Member updated.');
  logAdminAction(`Updated access/credentials for ${newFullName}${isAdminChecked ? ' (granted admin)' : ''}${suspendedChecked ? ' (suspended)' : ''}`);
  closeMemberModal();
  renderAdmin();
}

async function resetAdminMemberData() {
  if (!adminTargetUser) return;
  if (!(await appConfirm(`Reset ${adminTargetUser.fullName}'s attendance, schedule, workflow and payroll data? Their login and profile info stay intact. This can't be undone.`))) return;
  requestAdminReauth(`reset ${adminTargetUser.fullName}'s data`, async () => {
    const fresh = emptyUserData();
    fresh.profile = adminTargetData.profile || fresh.profile;
    adminTargetData = fresh;
    await persistUserData(adminTargetUser.username, adminTargetData);
    toast("Member's data has been reset.");
    logAdminAction(`Reset all data for ${adminTargetUser.fullName}`);
    renderAdminScheduleTab();
    renderAdminAttendanceTab();
    renderAdminWorkflowTab();
    renderAdminPayrollTab();
    renderAdmin();
  });
}

async function deleteAdminMember() {
  if (!adminTargetUser) return;
  if (currentUser.username === adminTargetUser.username) { toast("You can't delete your own account."); return; }
  if (!(await appConfirm(`Permanently delete ${adminTargetUser.fullName} (@${adminTargetUser.username})? This removes their login and all their data. This can't be undone.`))) return;
  requestAdminReauth(`delete ${adminTargetUser.fullName}'s account`, async () => {
    const deletedName = adminTargetUser.fullName, deletedUser = adminTargetUser.username;
    let users = await storeGet('wt_users') || [];
    users = users.filter(x => x.username !== adminTargetUser.username);
    await storeSet('wt_users', users);
    try { localStorage.removeItem('wt_data:' + adminTargetUser.username); } catch (e) { }
    toast('Member deleted.');
    logAdminAction(`Deleted member ${deletedName} (@${deletedUser})`);
    closeMemberModal();
    renderAdmin();
  });
}

/* ===================== ADMIN RE-AUTHENTICATION ===================== */
// Requires the currently-logged-in admin to re-enter THEIR OWN password
// before a destructive/high-privilege action runs (delete account, reset
// a member's data, or grant admin access to someone new). This is a
// client-side speed bump — not a real security boundary — but it stops
// the common "admin walked away from the shared kiosk while logged in"
// scenario from turning into an unattended account deletion or privilege
// grant with a single accidental click.
let _pendingAdminReauth = null;

function requestAdminReauth(actionLabel, onConfirmed) {
  _pendingAdminReauth = onConfirmed;
  const overlay = document.getElementById('adminReauthModal');
  if (!overlay) { onConfirmed(); return; } // markup missing (older cached HTML) — degrade gracefully
  document.getElementById('adminReauthActionLabel').textContent = actionLabel;
  document.getElementById('adminReauthPassword').value = '';
  overlay.classList.add('show');
  setTimeout(() => document.getElementById('adminReauthPassword').focus(), 50);
}

async function confirmAdminReauth() {
  const pw = document.getElementById('adminReauthPassword').value;
  if (!pw) { toast('Enter your password to continue.'); return; }
  const users = await storeGet('wt_users') || [];
  const me = users.find(x => x.username === currentUser.username);
  if (!me || me.passwordHash !== simpleHash(pw)) { toast('Incorrect password.'); return; }
  const action = _pendingAdminReauth;
  cancelAdminReauth();
  if (action) await action();
}

function cancelAdminReauth() {
  const overlay = document.getElementById('adminReauthModal');
  if (overlay) overlay.classList.remove('show');
  _pendingAdminReauth = null;
}

/* ---- Schedule tab ---- */
function renderAdminScheduleTab() {
  const editor = document.getElementById('admScheduleEditor');
  let html = '';
  for (let dow = 1; dow <= 6; dow++) html += adminScheduleRowHtml(dow);
  html += adminScheduleRowHtml(0);
  editor.innerHTML = html;
}
function adminScheduleRowHtml(dow) {
  const s = adminTargetData.schedule[dow];
  return `<div class="sched-row">
    <div class="sched-day">${DOW_FULL[dow]}</div>
    <input type="time" id="admSchedStart${dow}" value="${s.start}" ${s.off ? 'disabled' : ''}>
    <input type="time" id="admSchedEnd${dow}" value="${s.end}" ${s.off ? 'disabled' : ''}>
    <label class="toggle"><input type="checkbox" id="admSchedOff${dow}" ${s.off ? 'checked' : ''} onchange="adminToggleDayOff(${dow})"> Off</label>
  </div>`;
}
function adminToggleDayOff(dow) {
  const off = document.getElementById('admSchedOff' + dow).checked;
  document.getElementById('admSchedStart' + dow).disabled = off;
  document.getElementById('admSchedEnd' + dow).disabled = off;
}
async function saveAdminSchedule() {
  for (let dow = 0; dow <= 6; dow++) {
    const off = document.getElementById('admSchedOff' + dow).checked;
    adminTargetData.schedule[dow] = {
      off,
      start: document.getElementById('admSchedStart' + dow).value || '09:00',
      end: document.getElementById('admSchedEnd' + dow).value || '18:00'
    };
  }
  await persistUserData(adminTargetUser.username, adminTargetData);
  toast("Member's schedule saved.");
  renderAdmin();
}

/* ---- Attendance tab ---- */
function renderAdminAttendanceTab() {
  const wrap = document.getElementById('admAttendanceWrap');
  let html = `<div class="admin-attend-row" style="border-bottom:1px solid var(--border);font-size:11px;color:var(--text-faint);font-weight:700;text-transform:uppercase;">
    <div>Date</div><div>Status</div><div>Time in</div><div>Time out</div><div>Hours</div><div></div>
  </div>`;
  for (let i = 0; i < 14; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = todayStr(d);
    const rec = adminTargetData.attendance[ds] || {};
    const hrs = computeHoursForRecord(rec, ds);
    html += `<div class="admin-attend-row">
      <div>${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}${ds === todayStr() ? ' (today)' : ''}</div>
      <select id="admAttStatus-${ds}">
        <option value="" ${!rec.status ? 'selected' : ''}>—</option>
        <option value="present" ${rec.status === 'present' ? 'selected' : ''}>Present</option>
        <option value="late" ${rec.status === 'late' ? 'selected' : ''}>Late</option>
        <option value="absent" ${rec.status === 'absent' ? 'selected' : ''}>Absent</option>
        <option value="off" ${rec.status === 'off' ? 'selected' : ''}>Day off</option>
      </select>
      <input type="time" id="admAttIn-${ds}" value="${rec.timeIn || ''}">
      <input type="time" id="admAttOut-${ds}" value="${rec.timeOut || ''}">
      <div class="mono" style="font-size:12.5px;">${hrs > 0 ? hrs.toFixed(1) : '—'}</div>
      <button class="mini-btn" onclick="saveAdminAttendanceRow('${ds}')">Save</button>
    </div>`;
  }
  wrap.innerHTML = html;
}
async function saveAdminAttendanceRow(ds) {
  const status = document.getElementById('admAttStatus-' + ds).value;
  const timeIn = document.getElementById('admAttIn-' + ds).value;
  const timeOut = document.getElementById('admAttOut-' + ds).value;
  if (!status && !timeIn && !timeOut) {
    delete adminTargetData.attendance[ds];
  } else {
    const rec = adminTargetData.attendance[ds] || {};
    rec.status = status || rec.status;
    rec.timeIn = timeIn || null;
    rec.timeOut = timeOut || null;
    adminTargetData.attendance[ds] = rec;
  }
  await persistUserData(adminTargetUser.username, adminTargetData);
  toast('Attendance record saved.');
  renderAdminAttendanceTab();
  renderAdminPayrollTab();
  renderAdmin();
}

/* ---- Workflow tab (view + toggle/remove tasks) ---- */
function renderAdminWorkflowTab() {
  const ds = document.getElementById('admWfDate').value || todayStr();
  const items = adminTargetData.workflow[ds] || [];
  const wrap = document.getElementById('admWorkflowWrap');
  if (items.length === 0) {
    wrap.innerHTML = `<div class="empty-state">No tasks logged for this day.</div>`;
    return;
  }
  wrap.innerHTML = items.map((it, idx) => `
    <div class="wf-item">
      <div class="wf-check ${it.done ? 'done' : ''}" onclick="adminToggleWfItem('${ds}',${idx})" tabindex="0" role="checkbox" aria-checked="${it.done ? 'true' : 'false'}" aria-label="Mark task done"></div>
      <div style="flex:1;">
        <div class="wf-text ${it.done ? 'done' : ''}">${escapeHtml(it.text)}</div>
        <div class="wf-time">${it.time}</div>
      </div>
      <button class="mini-btn" onclick="adminDeleteWfItem('${ds}',${idx})">Remove</button>
    </div>`).join('');
}
async function adminToggleWfItem(ds, idx) {
  const items = adminTargetData.workflow[ds];
  if (!items || !items[idx]) return;
  items[idx].done = !items[idx].done;
  await persistUserData(adminTargetUser.username, adminTargetData);
  renderAdminWorkflowTab();
}
async function adminDeleteWfItem(ds, idx) {
  const items = adminTargetData.workflow[ds];
  if (!items) return;
  items.splice(idx, 1);
  await persistUserData(adminTargetUser.username, adminTargetData);
  renderAdminWorkflowTab();
}

/* ---- Payroll tab ---- */
function renderAdminPayrollTab() {
  document.getElementById('admPayRate').value = adminTargetData.payroll.hourlyRate || '';
  let totalHours = 0, totalOT = 0;
  Object.keys(adminTargetData.attendance).forEach(ds => {
    const rec = adminTargetData.attendance[ds];
    totalHours += computeHoursForRecord(rec, ds);
    totalOT += (rec.overtimeHours || 0);
  });
  document.getElementById('admPayTotalHours').textContent = totalHours.toFixed(1);
  document.getElementById('admPayTotalOT').textContent = totalOT.toFixed(1);

  if (payYear === undefined) initPayPeriodToToday();
  const key = payPeriodKey(payYear, payMonth, payCutoff);
  const deductArr = getDeductionArr(adminTargetData, key);
  renderDeductionRows('admDeductionList', deductArr, 'admin');
  const total = sumDeductions(deductArr);
  document.getElementById('admDeductionTotal').textContent = total > 0 ? '−' + total.toFixed(2) : '';
}
async function saveAdminPayRate() {
  let v = parseFloat(document.getElementById('admPayRate').value) || 0;
  v = Math.max(0, Math.min(100000, v));
  adminTargetData.payroll.hourlyRate = v;
  await persistUserData(adminTargetUser.username, adminTargetData);
  toast("Member's hourly rate saved.");
  logAdminAction(`Set hourly rate for ${adminTargetUser.fullName} to $${v.toFixed(2)}/hr`);
}

/* ===================== FEATURES: LEAVE, SICK LEAVE, ANNOUNCEMENTS, VOTING ===================== */
function switchFeatureTab(tab) {
  ['leave', 'sick', 'announcements', 'voting'].forEach(t => {
    document.getElementById('featTabBtn-' + t).classList.toggle('active', t === tab);
    document.getElementById('featPanel-' + t).classList.toggle('hidden', t !== tab);
  });
  if (tab === 'announcements') markAnnouncementsSeen();
}

/* ---- Leave / sick-leave requests (shared global list, filtered by kind) ---- */
async function loadRequests() { return await storeGet('wt_requests') || []; }
async function saveRequests(arr) { return await storeSet('wt_requests', arr); }

async function submitRequest(kind) {
  const startId = kind === 'leave' ? 'leaveStartDate' : 'sickStartDate';
  const endId = kind === 'leave' ? 'leaveEndDate' : 'sickEndDate';
  const reasonId = kind === 'leave' ? 'leaveReason' : 'sickReason';
  const start = document.getElementById(startId).value;
  let end = document.getElementById(endId).value || start;
  const reason = document.getElementById(reasonId).value.trim();
  if (!start) { toast('Pick a start date.'); return; }
  if (end < start) { toast('End date cannot be before the start date.'); return; }
  const arr = await loadRequests();
  arr.unshift({
    id: 'r' + Date.now() + Math.random().toString(36).slice(2, 6),
    username: currentUser.username, fullName: currentUser.fullName,
    kind, startDate: start, endDate: end, reason,
    status: 'pending', createdAt: new Date().toISOString()
  });
  await saveRequests(arr);
  document.getElementById(startId).value = '';
  document.getElementById(endId).value = '';
  document.getElementById(reasonId).value = '';
  toast((kind === 'leave' ? 'Leave' : 'Sick leave') + ' request submitted.');
  renderFeaturesHub();
}

function requestDateLabel(r) {
  const s = new Date(r.startDate + 'T00:00:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  if (r.endDate && r.endDate !== r.startDate) {
    const e = new Date(r.endDate + 'T00:00:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    return s + ' – ' + e;
  }
  return s;
}
function requestStatusPill(status) {
  const map = { pending: ['pill-pending', 'Pending'], approved: ['pill-present', 'Approved'], denied: ['pill-absent', 'Denied'] };
  const [cls, label] = map[status] || map.pending;
  return `<span class="status-pill ${cls}"><span class="dot"></span>${label}</span>`;
}
async function renderRequestHistory(kind) {
  const wrapId = kind === 'leave' ? 'leaveHistoryWrap' : 'sickHistoryWrap';
  const wrap = document.getElementById(wrapId);
  if (!wrap) return;
  const all = await loadRequests();
  const mine = all.filter(r => r.kind === kind && r.username === currentUser.username);
  if (mine.length === 0) { wrap.innerHTML = '<p class="modal-note" style="margin:0;">No requests yet.</p>'; return; }
  wrap.innerHTML = `<div style="overflow-x:auto;"><table class="data"><thead><tr><th>Date(s)</th><th>Reason</th><th>Status</th></tr></thead><tbody>
    ${mine.map(r => `<tr><td>${requestDateLabel(r)}</td><td>${escapeHtmlText(r.reason) || '—'}</td><td>${requestStatusPill(r.status)}</td></tr>`).join('')}
  </tbody></table></div>`;
}
async function renderAdminRequestApprovals(kind) {
  const cardId = kind === 'leave' ? 'leaveAdminCard' : 'sickAdminCard';
  const wrapId = kind === 'leave' ? 'leaveAdminWrap' : 'sickAdminWrap';
  const card = document.getElementById(cardId);
  if (!card) return;
  if (!currentUser.isAdmin) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const all = await loadRequests();
  const pending = all.filter(r => r.kind === kind && r.status === 'pending');
  const wrap = document.getElementById(wrapId);
  if (pending.length === 0) { wrap.innerHTML = '<p class="modal-note" style="margin:0;">No pending requests.</p>'; return; }
  wrap.innerHTML = `<div style="overflow-x:auto;"><table class="data"><thead><tr><th>Member</th><th>Date(s)</th><th>Reason</th><th></th></tr></thead><tbody>
    ${pending.map(r => `<tr><td>${escapeHtmlText(r.fullName)}</td><td>${requestDateLabel(r)}</td><td>${escapeHtmlText(r.reason) || '—'}</td>
      <td style="white-space:nowrap;text-align:right;">
        <button class="mini-btn" onclick="decideRequest('${r.id}','approved')">Approve</button>
        <button class="mini-btn" onclick="decideRequest('${r.id}','denied')">Deny</button>
      </td></tr>`).join('')}
  </tbody></table></div>`;
}
async function decideRequest(id, status) {
  const arr = await loadRequests();
  const r = arr.find(x => x.id === id);
  if (!r) return;
  r.status = status; r.decidedAt = new Date().toISOString(); r.decidedBy = currentUser.username;
  await saveRequests(arr);
  toast('Request ' + status + '.');
  logAdminAction(`${status === 'approved' ? 'Approved' : 'Denied'} ${r.kind === 'leave' ? 'leave' : 'sick leave'} request from ${r.fullName}`);
  renderFeaturesHub();
  renderAdminApprovals();
}

/* ---- Announcements ---- */
async function loadAnnouncements() { return await storeGet('wt_announcements') || []; }
async function saveAnnouncements(arr) { return await storeSet('wt_announcements', arr); }

async function postAnnouncement() {
  const title = document.getElementById('announceTitle').value.trim();
  const body = document.getElementById('announceBody').value.trim();
  if (!title || !body) { toast('Add a title and a message.'); return; }
  const arr = await loadAnnouncements();
  arr.unshift({ id: 'a' + Date.now() + Math.random().toString(36).slice(2, 6), title, body, author: currentUser.fullName, authorUsername: currentUser.username, createdAt: new Date().toISOString(), reactions: {} });
  await saveAnnouncements(arr);
  document.getElementById('announceTitle').value = '';
  document.getElementById('announceBody').value = '';
  toast('Announcement posted.');
  renderFeaturesHub();
}
async function deleteAnnouncement(id) {
  let arr = await loadAnnouncements();
  arr = arr.filter(a => a.id !== id);
  await saveAnnouncements(arr);
  renderFeaturesHub();
}
async function renderAnnouncements() {
  const composer = document.getElementById('announceComposerCard');
  if (!composer) return;
  composer.classList.toggle('hidden', !currentUser.isAdmin);
  const arr = await loadAnnouncements();
  const wrap = document.getElementById('announcementsWrap');
  if (arr.length === 0) { wrap.innerHTML = '<p class="modal-note" style="margin:0;">No announcements yet.</p>'; return; }
  wrap.innerHTML = arr.map(a => `
    <div class="announce-card" data-announce-id="${a.id}">
      <div class="announce-head">
        <strong>${escapeHtmlText(a.title)}</strong>
        ${currentUser.isAdmin ? `<button class="mini-btn" onclick="deleteAnnouncement('${a.id}')">Delete</button>` : ''}
      </div>
      <p class="announce-body">${escapeHtmlText(a.body)}</p>
      <div class="announce-meta">${escapeHtmlText(a.author)} · ${new Date(a.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</div>
      <div class="announce-reactions">${typeof reactionBarHtml === 'function' ? reactionBarHtml(a) : ''}</div>
    </div>`).join('');
}

/* ---- Voting / polls ---- */
async function loadPolls() { return await storeGet('wt_polls') || []; }
async function savePolls(arr) { return await storeSet('wt_polls', arr); }

function addPollOptionInput() {
  const wrap = document.getElementById('pollOptionInputs');
  const count = wrap.querySelectorAll('.poll-opt-input').length;
  if (count >= 6) { toast('Maximum of 6 options per poll.'); return; }
  const field = document.createElement('div');
  field.className = 'field';
  field.innerHTML = `<label>Option ${count + 1}</label><input type="text" class="poll-opt-input" maxlength="80">`;
  wrap.appendChild(field);
}
async function createPoll() {
  const q = document.getElementById('pollQuestion').value.trim();
  const optionEls = Array.from(document.querySelectorAll('.poll-opt-input'));
  const options = optionEls.map(el => el.value.trim()).filter(Boolean);
  if (!q) { toast('Add a question.'); return; }
  if (options.length < 2) { toast('Add at least 2 options.'); return; }
  const arr = await loadPolls();
  arr.unshift({
    id: 'p' + Date.now() + Math.random().toString(36).slice(2, 6), question: q, author: currentUser.fullName,
    options: options.map((text, i) => ({ id: 'o' + i, text, votes: [] })),
    createdAt: new Date().toISOString(), closed: false
  });
  await savePolls(arr);
  document.getElementById('pollQuestion').value = '';
  document.getElementById('pollOptionInputs').innerHTML =
    '<div class="field"><label>Option 1</label><input type="text" class="poll-opt-input" maxlength="80"></div>' +
    '<div class="field"><label>Option 2</label><input type="text" class="poll-opt-input" maxlength="80"></div>';
  toast('Poll published.');
  renderFeaturesHub();
}
async function votePoll(pollId, optionId) {
  const arr = await loadPolls();
  const poll = arr.find(p => p.id === pollId);
  if (!poll || poll.closed) return;
  poll.options.forEach(o => { o.votes = o.votes.filter(v => v !== currentUser.username); });
  const opt = poll.options.find(o => o.id === optionId);
  if (opt) opt.votes.push(currentUser.username);
  await savePolls(arr);
  renderFeaturesHub();
}
async function closePoll(pollId) {
  const arr = await loadPolls();
  const poll = arr.find(p => p.id === pollId);
  if (poll) poll.closed = true;
  await savePolls(arr);
  renderFeaturesHub();
}
function pollTotalVotes(poll) { return poll.options.reduce((s, o) => s + o.votes.length, 0); }
async function renderPolls() {
  const composer = document.getElementById('pollComposerCard');
  if (!composer) return;
  composer.classList.toggle('hidden', !currentUser.isAdmin);
  const arr = await loadPolls();
  const wrap = document.getElementById('pollsWrap');
  if (arr.length === 0) { wrap.innerHTML = '<p class="modal-note" style="margin:0;">No polls yet.</p>'; return; }
  wrap.innerHTML = arr.map(poll => {
    const total = pollTotalVotes(poll);
    const maxVotes = Math.max(0, ...poll.options.map(o => o.votes.length));
    const myVote = poll.options.find(o => o.votes.includes(currentUser.username));
    const rows = poll.options.map(o => {
      const pct = total > 0 ? Math.round((o.votes.length / total) * 100) : 0;
      const isMajority = total > 0 && o.votes.length === maxVotes && maxVotes > 0;
      const clickable = poll.closed ? '' : ` onclick="votePoll('${poll.id}','${o.id}')"`;
      return `<div class="poll-option${myVote && myVote.id === o.id ? ' poll-option-mine' : ''}${poll.closed ? ' poll-option-closed' : ''}"${clickable}>
        <div class="poll-option-head">
          <span>${escapeHtmlText(o.text)}${myVote && myVote.id === o.id ? ' ✓' : ''}</span>
          <span class="mono">${pct}% · ${o.votes.length}</span>
        </div>
        <div class="poll-bar-track"><div class="poll-bar-fill${isMajority ? ' poll-bar-majority' : ''}" style="width:${pct}%;"></div></div>
      </div>`;
    }).join('');
    const closeBtn = (currentUser.isAdmin && !poll.closed) ? ` · <button class="mini-btn" onclick="closePoll('${poll.id}')">Close poll</button>` : '';
    return `<div class="card poll-card">
      <div class="card-title">${escapeHtmlText(poll.question)} ${poll.closed ? '<span class="status-pill pill-off">Closed</span>' : ''}</div>
      ${rows}
      <div class="announce-meta" style="margin-top:8px;">${total} vote${total === 1 ? '' : 's'} · by ${escapeHtmlText(poll.author)}${closeBtn}</div>
    </div>`;
  }).join('');
}

/* ---- Features hub orchestration ---- */
async function renderFeaturesHub() {
  await renderRequestHistory('leave');
  await renderRequestHistory('sick');
  await renderAdminRequestApprovals('leave');
  await renderAdminRequestApprovals('sick');
  await renderAnnouncements();
  await renderPolls();
  await updateFeaturesBadge();
}
async function updateFeaturesBadge() {
  const badge = document.getElementById('featuresNavBadge');
  const announceBadge = document.getElementById('announceTabBadge');
  if (!currentUser) return;
  if (badge) {
    let count = 0;
    if (currentUser.isAdmin) {
      const reqs = await loadRequests();
      count = reqs.filter(r => r.status === 'pending').length;
    }
    count += await unreadAnnouncementCount();
    if (count > 0) { badge.textContent = count > 9 ? '9+' : String(count); badge.classList.remove('hidden'); }
    else { badge.classList.add('hidden'); }
  }
  if (announceBadge) {
    const unread = await unreadAnnouncementCount();
    if (unread > 0) { announceBadge.textContent = unread > 9 ? '9+' : String(unread); announceBadge.classList.remove('hidden'); }
    else { announceBadge.classList.add('hidden'); }
  }
}
async function unreadAnnouncementCount() {
  if (!currentUser) return 0;
  const seen = parseInt(localStorage.getItem('wt_announce_seen:' + currentUser.username) || '0', 10);
  const arr = await loadAnnouncements();
  return arr.filter(a => new Date(a.createdAt).getTime() > seen).length;
}
function markAnnouncementsSeen() {
  if (!currentUser) return;
  localStorage.setItem('wt_announce_seen:' + currentUser.username, String(Date.now()));
  updateFeaturesBadge();
}

/* ===================== KEYBOARD SHORTCUTS & ACCESSIBILITY ===================== */
const VIEW_SHORTCUTS = { '1': 'dashboard', '2': 'calendar', '3': 'overtime', '4': 'insights', '5': 'schedule', '6': 'workflow', '7': 'payroll', '8': 'profile' };

function anyOverlayOpen() {
  return !!document.querySelector('.overlay.show');
}
function closeAnyOpenOverlay() {
  document.querySelectorAll('.overlay.show').forEach(o => o.classList.remove('show'));
  activeModalDate = null;
}
function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && anyOverlayOpen()) { closeAnyOpenOverlay(); return; }
  const active = document.activeElement;
  if ((e.key === 'Enter' || e.key === ' ') && active && active.matches && active.matches('.cal-cell,.wf-check,.nav-item[data-view]')) {
    e.preventDefault(); active.click(); return;
  }
  if (isTypingTarget(document.activeElement)) return;
  if (!currentUser) return;
  if (VIEW_SHORTCUTS[e.key] && !e.metaKey && !e.ctrlKey && !e.altKey) {
    const view = VIEW_SHORTCUTS[e.key];
    if (view === 'insights' || document.getElementById('view-' + view)) {
      showView(view);
    }
  }
});
// focus the first field whenever a modal opens, for keyboard users
new MutationObserver((mutations) => {
  mutations.forEach(m => {
    const el = m.target;
    if (el.classList && el.classList.contains('overlay') && el.classList.contains('show')) {
      const focusable = el.querySelector('input:not([disabled]), select, textarea, button');
      if (focusable) setTimeout(() => focusable.focus(), 60);
    }
  });
}).observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });

/* ===================== PWA: INSTALL PROMPT + SERVICE WORKER ===================== */
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  document.querySelectorAll('.install-app-btn').forEach(b => b.classList.remove('hidden'));
});
async function installApp() {
  if (!deferredInstallPrompt) { toast('Use your browser\'s "Add to Home Screen" option to install.'); return; }
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.querySelectorAll('.install-app-btn').forEach(b => b.classList.add('hidden'));
}
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(err => console.warn('Service worker registration failed', err));
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'SW_UPDATED') toast('Updated — refresh for the newest version.');
    });
  });
}

/* ===================== INIT ===================== */
initTheme();
initPwEyeIcons();
seedAdminAccount().then(tryResumeSession);