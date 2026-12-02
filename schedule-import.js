/* =====================================================================
   SCHEDULE IMPORT — photo of a schedule -> reviewed -> committed shifts
   ---------------------------------------------------------------------
   FREE VERSION: uses Tesseract.js (runs fully in the browser, no server,
   no API key, no billing) instead of a paid vision API.

   IMPORTANT SCOPE NOTE: Tesseract.js reads TEXT. It cannot visually
   interpret a Gantt-chart bar's position against an hour axis — it has
   no idea "this red bar starts at column 6." So this works well for a
   handwritten/typed note in the format:
       Name - start - end - code
       Carlo 12mn-6am - Prep
       Rod 12mn-6am - CA
   ...but will NOT correctly parse a dense Gantt-style consolidated
   schedule chart. If your photos are usually the chart, have whoever
   writes the schedule also jot the simple note format on a sticky —
   that's the format this pipeline is built for.

   Pipeline:
     1) Admin picks/snaps a photo of the schedule note.
     2) extractScheduleFromImage() runs Tesseract.js OCR in-browser,
        then a regex-based parser turns the raw text into entries.
     3) Each entry is fuzzy-matched against the directory
        (directory-extra.js). Confident matches are pre-filled;
        ambiguous ones get a picker; no-match names go to the
        unmatched queue instead of silently creating anything.
     4) Admin reviews a table (name | matched member | time | station),
        edits anything wrong, then commits.
     5) On commit: writes scheduleOverrides for each matched member/date,
        AND checks the Article 91 six-consecutive-day rule before
        writing, flagging (not blocking) any 7th-day-straight case so
        the admin can either fix it or explicitly authorize rest-day
        pay (see computeConsecutiveWorkDays below).

   Nothing here auto-touches attendance records — only the *schedule*.
   Actual attendance still comes from your existing clock-in flow.

   SETUP: add these two lines to index.html (both copies), BEFORE
   schedule-import.js, so the Tesseract and pdf.js libraries are available:
     <script src="https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js"></script>
     <script src="https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.379/legacy/build/pdf.min.js"></script>
   NOTE: this must be the "legacy/build" path, not "build" — the plain
   "build" path in pdfjs-dist 4.x ships as an ES module and will NOT
   expose the window.pdfjsLib global that a plain <script> tag needs.

   PDF SUPPORT: the file picker also accepts .pdf files now. A PDF is just
   a container — usually a scanned/printed page holding the schedule
   photo — so before anything else runs, convertPdfFileToImage() uses
   pdf.js to render the chosen page onto an offscreen <canvas> and reads
   that back out as the exact same base64 image string a camera photo
   would produce. Everything downstream (OCR, fuzzy matching, review,
   commit) is completely unaware the source was ever a PDF.
   Multi-page PDFs get a quick "which page is the schedule?" picker
   (reusing the existing #scheduleImportModal) before rendering.
===================================================================== */

const IMPORT_STORE_KEY = 'wt_schedule_imports';
const PDF_RENDER_SCALE = 2.5; // higher = crisper OCR/vision input, at the cost of a larger image

/* ---- Stage 1: free OCR extraction via Tesseract.js ----
   Runs entirely on-device. Returns the same shape the rest of the
   pipeline expects:
   {
     date: "2026-08-24",
     entries: [
       { rawName: "Carlo", start: "00:00", end: "06:00", station: "Prep" },
       ...
     ]
   }

   onProgress(pct, label) is called repeatedly during recognition so the
   UI can show real progress instead of a toast that vanishes after 2.2s
   while OCR keeps running silently in the background — on a full-size
   phone photo, recognition (plus a first-time download of Tesseract's
   core/language files, ~10-15MB) can take well over a minute, and with
   no progress shown that looks identical to the app being frozen.
   A 90-second safety timeout also guards against a genuinely stuck
   worker (e.g. a blocked CDN request) hanging forever with no feedback.
*/
const OCR_TIMEOUT_MS = 90000;

async function extractScheduleFromImage(imageBase64, onProgress) {
  if (typeof Tesseract === 'undefined') {
    throw new Error('Tesseract.js not loaded — add the <script> tag from the comment above to index.html.');
  }
  const recognizePromise = Tesseract.recognize(imageBase64, 'eng', {
    logger: (m) => {
      if (!onProgress) return;
      if (m.status === 'recognizing text') {
        onProgress(Math.round((m.progress || 0) * 100), 'Reading text…');
      } else if (m.status) {
        // e.g. "loading tesseract core", "initializing api", "loading language traineddata"
        onProgress(null, m.status.charAt(0).toUpperCase() + m.status.slice(1) + '…');
      }
    }
  });

  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('OCR timed out after 90 seconds — check your connection and try again.')), OCR_TIMEOUT_MS);
  });

  const { data } = await Promise.race([recognizePromise, timeoutPromise]);
  const rawText = data.text || '';
  return parseScheduleNoteText(rawText);
}

/* ---- Turns raw OCR text into structured entries ----
   Handles lines roughly shaped like:
     "Carlo 12mn-6am - Prep"
     "Rod 12mn - 6Am - CA"
     "Lorenzo 6Am-2pm Maint"
   Time formats understood: 12mn/12nn (midnight/noon), h(:mm)am/pm.
   Admin can correct anything this gets wrong in the review screen —
   this parser is deliberately generous rather than strict, since OCR
   text is noisy and a missed row is worse than a row needing a fix. */
function parseScheduleNoteText(rawText) {
  const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);
  const entries = [];
  const timeToken = /(\d{1,2}(?::\d{2})?\s*(?:am|pm|mn|nn)|12mn|12nn)/i;
  const lineRe = new RegExp(
    `^([A-Za-z][A-Za-z .]{1,20}?)\\s*[-–,]?\\s*${timeToken.source}\\s*[-–to]{1,4}\\s*${timeToken.source}\\s*[-–,]?\\s*([A-Za-z]{1,10})?`,
    'i'
  );
  for (const line of lines) {
    const m = line.match(lineRe);
    if (!m) continue;
    entries.push({
      rawName: m[1].trim(),
      start: normalizeOcrTime(m[2]),
      end: normalizeOcrTime(m[3]),
      station: (m[4] || '').trim() || 'GEN'
    });
  }
  return { date: guessDateFromText(rawText) || todayStr(), entries };
}

function normalizeOcrTime(token) {
  if (!token) return '00:00';
  const t = token.trim().toLowerCase();
  if (t === '12mn' || t === '12nn' && false) return '00:00';
  if (t.includes('mn')) return '00:00'; // midnight
  if (t.includes('nn')) return '12:00'; // noon
  const m = t.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/);
  if (!m) return '00:00';
  let h = parseInt(m[1], 10);
  const min = m[2] || '00';
  const ampm = m[3];
  if (ampm === 'am' && h === 12) h = 0;
  if (ampm === 'pm' && h !== 12) h += 12;
  return `${String(h).padStart(2, '0')}:${min}`;
}

function guessDateFromText(rawText) {
  const m = rawText.match(/(\w+)\s+(\d{1,2}),?\s*(\d{4})/);
  if (!m) return null;
  const d = new Date(`${m[1]} ${m[2]}, ${m[3]}`);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

/* ---- Kick off an import from a captured/selected photo ----
   Shows live progress inside #scheduleImportModal (not a toast — a toast
   auto-hides after 2.2s while OCR can genuinely take 30s-2min on a real
   phone photo, especially the first time Tesseract downloads its core
   files). The modal stays open and gets replaced with the review table
   once parsing finishes, or a clear error if it fails/times out. */
async function requestScheduleImport(imageBase64) {
  const modal = document.getElementById('scheduleImportModal');
  const body = document.getElementById('scheduleImportBody');
  if (modal && body) {
    body.innerHTML = `
      <p class="modal-note" id="schedImportProgressLabel">Starting…</p>
      <div style="background:rgba(255,255,255,0.08); border-radius:6px; height:10px; overflow:hidden; margin-top:8px;">
        <div id="schedImportProgressBar" style="background:var(--accent, #4c8bf5); height:100%; width:0%; transition:width .2s;"></div>
      </div>
      <div class="modal-actions" style="margin-top:16px;">
        <button class="btn btn-danger" onclick="document.getElementById('scheduleImportModal').classList.add('hidden')">Cancel</button>
      </div>`;
    modal.classList.remove('hidden');
  }

  const updateProgress = (pct, label) => {
    const barEl = document.getElementById('schedImportProgressBar');
    const labelEl = document.getElementById('schedImportProgressLabel');
    if (pct != null && barEl) barEl.style.width = pct + '%';
    if (label && labelEl) labelEl.textContent = pct != null ? `${label} (${pct}%)` : label;
  };

  let parsed;
  try {
    parsed = await extractScheduleFromImage(imageBase64, updateProgress);
  } catch (err) {
    if (modal && body) {
      body.innerHTML = `
        <p class="modal-note">${escapeHtml(err.message || 'Could not read that photo. Try a clearer shot or enter it manually.')}</p>
        <div class="modal-actions" style="margin-top:12px;">
          <button class="btn btn-danger" onclick="document.getElementById('scheduleImportModal').classList.add('hidden')">Close</button>
        </div>`;
    } else {
      toast('Could not read that photo. Try a clearer shot or enter it manually.');
    }
    console.error(err);
    return;
  }

  // Merge multi-segment rows per rawName into one entry with a segment list.
  const byName = {};
  for (const e of parsed.entries || []) {
    if (!byName[e.rawName]) {
      byName[e.rawName] = { rawName: e.rawName, segments: [] };
    }
    byName[e.rawName].segments.push({ start: e.start, end: e.end, station: e.station });
  }

  const entries = [];
  for (const rawName of Object.keys(byName)) {
    const segs = byName[rawName].segments.sort((a, b) => a.start.localeCompare(b.start));
    const match = await fuzzyMatchName(rawName);
    entries.push({
      rawName,
      segments: segs,
      shiftStart: segs[0].start,
      shiftEnd: segs[segs.length - 1].end,
      matchedUsername: match && matchBand(match.confidence) === 'confident' ? match.username : null,
      matchCandidate: match && matchBand(match.confidence) === 'ambiguous' ? match : null,
      confidence: match ? match.confidence : 0
    });
  }

  const arr = await storeGet(IMPORT_STORE_KEY) || [];
  const record = {
    id: 'imp_' + Date.now(),
    date: parsed.date || todayStr(),
    createdAt: new Date().toISOString(),
    status: 'pending_review',
    entries
  };
  arr.unshift(record);
  await storeSet(IMPORT_STORE_KEY, arr);

  if (entries.length === 0) {
    if (body) {
      body.innerHTML = `
        <p class="modal-note">No shift lines were recognized in that photo. This works best on a simple note like "Carlo 6am-2pm Prep" — a dense Gantt-style chart won't parse correctly with free OCR. You can enter this schedule manually instead.</p>
        <div class="modal-actions" style="margin-top:12px;">
          <button class="btn btn-danger" onclick="document.getElementById('scheduleImportModal').classList.add('hidden')">Close</button>
        </div>`;
    } else {
      toast('No shift lines recognized — try a clearer note or enter it manually.');
    }
    return;
  }

  openScheduleImportReview(record.id);
}

/* ---- Stage 2/3: review screen ---- */
async function openScheduleImportReview(importId) {
  const arr = await storeGet(IMPORT_STORE_KEY) || [];
  const record = arr.find(r => r.id === importId);
  if (!record) return;
  const users = (await storeGet('wt_users') || []).filter(u => !u.suspended);
  const modal = document.getElementById('scheduleImportModal');
  const body = document.getElementById('scheduleImportBody');
  if (!modal || !body) { console.error('Add #scheduleImportModal / #scheduleImportBody to index.html'); return; }

  body.innerHTML = `
    <p class="modal-note">Review before committing — nothing is saved to anyone's schedule yet.</p>
    <table class="admin-table">
      <thead><tr><th>Read name</th><th>Member</th><th>Shift</th><th>Station(s)</th></tr></thead>
      <tbody>
        ${record.entries.map((e, i) => `
          <tr>
            <td>${escapeHtml(e.rawName)}</td>
            <td>
              ${e.matchedUsername
                ? `<b>${escapeHtml(users.find(u => u.username === e.matchedUsername)?.fullName || e.matchedUsername)}</b>`
                : `<select id="impSel-${importId}-${i}">
                    <option value="">— no match, will queue —</option>
                    ${users.map(u => `<option value="${u.username}" ${e.matchCandidate && e.matchCandidate.username === u.username ? 'selected' : ''}>${escapeHtml(u.fullName)}</option>`).join('')}
                   </select>`}
            </td>
            <td>${e.shiftStart}–${e.shiftEnd}</td>
            <td>${e.segments.map(s => escapeHtml(s.station)).join(', ')}</td>
          </tr>`).join('')}
      </tbody>
    </table>
    <div class="modal-actions" style="margin-top:12px;">
      <button class="btn btn-primary" onclick="commitScheduleImport('${importId}')">Commit to schedule</button>
      <button class="btn btn-danger" onclick="discardScheduleImport('${importId}')">Discard</button>
    </div>`;
  modal.classList.remove('hidden');
}

/* ---- Article 91: has this member already worked 6 straight days
   ending the day before dateStr? Scans schedule + overrides backward. ---- */
async function computeConsecutiveWorkDays(username, dateStr) {
  const data = await storeGet('wt_data:' + username) || emptyUserData();
  const schedule = data.schedule || DEFAULT_SCHEDULE;
  let streak = 0;
  let cursor = new Date(dateStr + 'T00:00:00');
  cursor.setDate(cursor.getDate() - 1); // start checking the day before the imported date
  for (let i = 0; i < 13; i++) { // cap the scan; 6-day rule never needs more
    const ds = cursor.toISOString().slice(0, 10);
    const override = data.scheduleOverrides && data.scheduleOverrides[ds];
    const working = override ? !override.off : !schedule[cursor.getDay()]?.off;
    if (working) { streak++; cursor.setDate(cursor.getDate() - 1); }
    else break;
  }
  return streak; // consecutive days worked immediately BEFORE dateStr
}

/* ---- Stage 4: commit ---- */
async function commitScheduleImport(importId) {
  const arr = await storeGet(IMPORT_STORE_KEY) || [];
  const record = arr.find(r => r.id === importId);
  if (!record) return;

  const warnings = [];
  for (let i = 0; i < record.entries.length; i++) {
    const e = record.entries[i];
    let username = e.matchedUsername;
    if (!username) {
      const sel = document.getElementById(`impSel-${importId}-${i}`);
      username = sel && sel.value ? sel.value : null;
    }
    if (!username) {
      await pushUnmatchedName(e.rawName, importId, i);
      continue;
    }
    if (e.rawName && e.rawName !== username) await addMemberAlias(username, e.rawName);

    const priorStreak = await computeConsecutiveWorkDays(username, record.date);
    if (priorStreak >= 6) {
      warnings.push(`${e.rawName}: this would be day ${priorStreak + 1} straight with no rest day (Art. 91).`);
    }

    const data = await storeGet('wt_data:' + username) || emptyUserData();
    data.scheduleOverrides = data.scheduleOverrides || {};
    data.scheduleOverrides[record.date] = {
      off: false, start: e.shiftStart, end: e.shiftEnd,
      stations: e.segments.map(s => ({ start: s.start, end: s.end, code: s.station })),
      importedFrom: importId
    };
    await storeSet('wt_data:' + username, data);
  }

  record.status = 'committed';
  await storeSet(IMPORT_STORE_KEY, arr);
  logAdminAction && logAdminAction(`Committed schedule import for ${record.date} (${record.entries.length} entries)`);

  document.getElementById('scheduleImportModal')?.classList.add('hidden');
  renderUnmatchedQueue();
  if (typeof renderAdminCoverageTab === 'function') renderAdminCoverageTab();

  if (warnings.length) {
    toast(`Committed, with ${warnings.length} rest-day warning(s) — check the Coverage tab.`);
    console.warn('Rest-day (Art. 91) warnings:', warnings);
  } else {
    toast('Schedule committed.');
  }
}

async function discardScheduleImport(importId) {
  const arr = await storeGet(IMPORT_STORE_KEY) || [];
  const record = arr.find(r => r.id === importId);
  if (record) record.status = 'discarded';
  await storeSet(IMPORT_STORE_KEY, arr);
  document.getElementById('scheduleImportModal')?.classList.add('hidden');
}

/* ---- Wire up a file input to base64 + kick off import ----
   Accepts image files (unchanged behavior) or a .pdf file (new: routed
   through convertPdfFileToImage() first, then handled identically). */
function handleScheduleImportFile(inputEl) {
  const file = inputEl.files && inputEl.files[0];
  if (!file) return;

  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  if (isPdf) {
    convertPdfFileToImage(file);
    inputEl.value = ''; // allow re-selecting the same file later
    return;
  }

  const reader = new FileReader();
  reader.onload = () => requestScheduleImport(reader.result);
  reader.readAsDataURL(file);
  inputEl.value = '';
}

/* ---- PDF support: load the file with pdf.js, resolve which page to
   use, render it to an offscreen canvas, and hand the resulting image
   off to the normal requestScheduleImport() pipeline. ---- */
async function convertPdfFileToImage(file) {
  if (typeof pdfjsLib === 'undefined') {
    toast('PDF support isn\'t loaded — add the pdf.js <script> tag from the comment in schedule-import.js to index.html.');
    console.error('pdfjsLib is undefined.');
    return;
  }
  // pdf.js needs its worker script location set once.
  if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.0.379/legacy/build/pdf.worker.min.js';
  }

  toast('Opening PDF…');
  let pdfDoc;
  try {
    const buf = await file.arrayBuffer();
    pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;
  } catch (err) {
    toast('Could not open that PDF. Try a different file or export it as an image instead.');
    console.error(err);
    return;
  }

  if (pdfDoc.numPages <= 1) {
    await renderPdfPageAndImport(pdfDoc, 1);
    return;
  }
  openPdfPagePicker(pdfDoc);
}

/* ---- Multi-page PDF: reuse the schedule import modal to ask which
   page holds the schedule, before doing any OCR/vision work. ---- */
function openPdfPagePicker(pdfDoc) {
  const modal = document.getElementById('scheduleImportModal');
  const body = document.getElementById('scheduleImportBody');
  if (!modal || !body) { console.error('Add #scheduleImportModal / #scheduleImportBody to index.html'); return; }

  const pageButtons = Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1)
    .map(n => `<button class="btn" style="margin:4px;" onclick="renderPdfPageAndImport(pdfPagePickerDoc, ${n})">Page ${n}</button>`)
    .join('');

  // Stash the doc where the onclick handler above can reach it.
  window.pdfPagePickerDoc = pdfDoc;

  body.innerHTML = `
    <p class="modal-note">This PDF has ${pdfDoc.numPages} pages — which one is the schedule?</p>
    <div style="display:flex; flex-wrap:wrap;">${pageButtons}</div>
    <div class="modal-actions" style="margin-top:12px;">
      <button class="btn btn-danger" onclick="document.getElementById('scheduleImportModal').classList.add('hidden')">Cancel</button>
    </div>`;
  modal.classList.remove('hidden');
}

/* ---- Render one PDF page to a data URL, then feed it into the same
   pipeline a camera photo would go through. ---- */
async function renderPdfPageAndImport(pdfDoc, pageNum) {
  document.getElementById('scheduleImportModal')?.classList.add('hidden');
  toast('Reading page ' + pageNum + '…');
  try {
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/png');
    await requestScheduleImport(dataUrl);
  } catch (err) {
    toast('Could not render that PDF page. Try a different page or an image instead.');
    console.error(err);
  } finally {
    window.pdfPagePickerDoc = null;
  }
}
