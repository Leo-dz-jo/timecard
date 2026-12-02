/* =====================================================================
   CLOCK-IN VERIFICATION — geolocation + optional selfie photo
   ---------------------------------------------------------------------
   Wraps the existing handleClock() (defined in app.js) so every clock
   in/out can optionally be verified with the device's GPS position and
   a quick camera snapshot, without touching the original clock logic.
   Admins can require this per member from the Access tab in the member
   modal, and can review captured verification for any day from the
   Attendance calendar's day modal.
===================================================================== */
let _pendingVerification = null; // {lat,lng,accuracy,photo,ts} captured just before a clock action commits

function verificationRequired() {
  return !!(userData && userData.settings && userData.settings.requireVerification);
}

async function captureGeo() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: +pos.coords.latitude.toFixed(5), lng: +pos.coords.longitude.toFixed(5), accuracy: Math.round(pos.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 }
    );
  });
}

let _verifyStream = null;
async function openVerifyModal() {
  const overlay = document.getElementById('verifyModal');
  if (!overlay) { return proceedClockAfterVerify(); } // markup missing (older cached HTML) — degrade gracefully
  overlay.classList.add('show');
  document.getElementById('verifyGeoStatus').textContent = 'Locating…';
  document.getElementById('verifyPhotoPreview').classList.add('hidden');
  document.getElementById('verifyPhotoPreview').removeAttribute('src');
  _pendingVerification = { ts: Date.now() };
  captureGeo().then(geo => {
    _pendingVerification.geo = geo;
    document.getElementById('verifyGeoStatus').textContent = geo
      ? `Location captured (±${geo.accuracy}m)`
      : 'Location unavailable — continuing without it.';
  });
  try {
    _verifyStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
    const video = document.getElementById('verifyVideo');
    video.srcObject = _verifyStream;
    video.classList.remove('hidden');
    document.getElementById('verifySnapBtn').classList.remove('hidden');
  } catch (e) {
    document.getElementById('verifyCamStatus').textContent = 'Camera unavailable — continuing without a photo.';
  }
}
function snapVerifyPhoto() {
  const video = document.getElementById('verifyVideo');
  if (!video || !video.videoWidth) return;
  const canvas = document.createElement('canvas');
  canvas.width = 240; canvas.height = 240 * (video.videoHeight / video.videoWidth);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const photo = canvas.toDataURL('image/jpeg', 0.6);
  _pendingVerification.photo = photo;
  const preview = document.getElementById('verifyPhotoPreview');
  preview.src = photo; preview.classList.remove('hidden');
  video.classList.add('hidden');
  stopVerifyStream();
}
function stopVerifyStream() {
  if (_verifyStream) { _verifyStream.getTracks().forEach(tr => tr.stop()); _verifyStream = null; }
}
function closeVerifyModal(skip) {
  const overlay = document.getElementById('verifyModal');
  if (overlay) overlay.classList.remove('show');
  stopVerifyStream();
  if (skip) _pendingVerification = null;
  proceedClockAfterVerify();
}

function proceedClockAfterVerify() {
  const verify = _pendingVerification;
  _pendingVerification = null;
  _origHandleClock().then(() => {
    if (!verify || !userData || !currentUser) return;
    const date = todayStr();
    const rec = userData.attendance[date];
    if (!rec) return;
    const stampKey = rec.timeOut ? 'verifyOut' : 'verifyIn';
    rec[stampKey] = { lat: verify.geo ? verify.geo.lat : null, lng: verify.geo ? verify.geo.lng : null, accuracy: verify.geo ? verify.geo.accuracy : null, photo: verify.photo || null, ts: verify.ts };
    userData.attendance[date] = rec;
    persistUserData(currentUser.username, userData);
  });
}

// Wrap the original clock handler once app.js has defined it.
let _origHandleClock = null;
document.addEventListener('DOMContentLoaded', () => {
  if (typeof handleClock === 'function') {
    _origHandleClock = handleClock;
    window.handleClock = function () {
      if (verificationRequired()) { openVerifyModal(); return; }
      return _origHandleClock();
    };
  }
  // Reflect + persist the per-member "require verification" toggle in the
  // admin Access tab, alongside the rest of that member's access settings.
  if (typeof renderAdminAccessTab === 'function') {
    const _origRenderAccess = renderAdminAccessTab;
    window.renderAdminAccessTab = function () {
      _origRenderAccess();
      const cb = document.getElementById('admRequireVerify');
      if (cb) cb.checked = !!(adminTargetData.settings && adminTargetData.settings.requireVerification);
    };
  }
  if (typeof saveAdminAccess === 'function') {
    const _origSaveAccess = saveAdminAccess;
    window.saveAdminAccess = function () {
      const cb = document.getElementById('admRequireVerify');
      if (cb) { adminTargetData.settings = adminTargetData.settings || {}; adminTargetData.settings.requireVerification = cb.checked; }
      return _origSaveAccess();
    };
  }
});

// ---- Small read-only viewer for a saved verification stamp (used in the day modal) ----
function verificationBadgeHtml(rec) {
  if (!rec || (!rec.verifyIn && !rec.verifyOut)) return '';
  const parts = [];
  ['verifyIn', 'verifyOut'].forEach(k => {
    const v = rec[k]; if (!v) return;
    const label = k === 'verifyIn' ? 'In' : 'Out';
    const mapLink = (v.lat != null) ? `<a href="https://www.google.com/maps?q=${v.lat},${v.lng}" target="_blank" rel="noopener">📍 ${v.lat}, ${v.lng}</a>` : 'no location';
    const photoThumb = v.photo ? `<img src="${v.photo}" class="verify-thumb" alt="Verification photo">` : '';
    parts.push(`<div class="verify-chip">${photoThumb}<div><b>${label}:</b> ${mapLink}</div></div>`);
  });
  return `<div class="verify-badges">${parts.join('')}</div>`;
}
