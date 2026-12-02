/* =====================================================================
   REPORTS — deeper analytics + PDF / Excel export
   ---------------------------------------------------------------------
   Adds a "Reports" view (own hours) and, for admins, an all-members
   report. Reuses the existing computeHoursForRecord/computeHoursForDate
   helpers from app.js so the numbers always match Dashboard/Insights.
   Export uses jsPDF and SheetJS, loaded from CDN in index.html.
===================================================================== */
function reportRangeDates(days) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); out.push(todayStr(d)); }
  return out;
}

function renderReports() {
  const rangeSel = document.getElementById('reportRange');
  const days = rangeSel ? parseInt(rangeSel.value, 10) : 30;
  const dates = reportRangeDates(days);

  let totalHours = 0, totalOT = 0, present = 0, late = 0, absent = 0, off = 0;
  const series = dates.map(ds => {
    const rec = userData.attendance[ds];
    const hrs = computeHoursForDate(ds);
    totalHours += hrs;
    totalOT += (rec && rec.overtimeHours) || 0;
    if (rec && rec.status === 'present') present++;
    else if (rec && rec.status === 'late') late++;
    else if (rec && rec.status === 'absent') absent++;
    else if (rec && rec.status === 'off') off++;
    return { ds, hrs };
  });

  const el = id => document.getElementById(id);
  if (el('repTotalHours')) el('repTotalHours').textContent = totalHours.toFixed(1);
  if (el('repTotalOT')) el('repTotalOT').textContent = totalOT.toFixed(1);
  if (el('repAvgHours')) el('repAvgHours').textContent = (totalHours / days).toFixed(1);
  const workedDays = present + late;
  if (el('repPunctuality')) el('repPunctuality').textContent = (workedDays > 0 ? Math.round((present / workedDays) * 100) : 100) + '%';

  const chartWrap = el('reportTrendChart');
  if (chartWrap) chartWrap.innerHTML = reportLineChartSvg(series);

  const rate = (userData.payroll && userData.payroll.hourlyRate) || 0;
  if (el('repEstPay')) el('repEstPay').textContent = '₱' + (totalHours * rate).toFixed(2);

  window._reportSeries = series; // used by export
}

function reportLineChartSvg(series) {
  const w = 700, h = 220, padL = 34, padR = 12, padT = 14, padB = 30;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  const maxVal = Math.max(4, ...series.map(x => x.hrs));
  const stepX = series.length > 1 ? plotW / (series.length - 1) : 0;
  const pts = series.map((x, i) => {
    const px = padL + i * stepX;
    const py = padT + plotH - (x.hrs / maxVal) * plotH;
    return `${px.toFixed(1)},${py.toFixed(1)}`;
  });
  let grid = '';
  for (let g = 0; g <= 3; g++) {
    const gy = padT + (plotH / 3) * g;
    grid += `<line x1="${padL}" y1="${gy}" x2="${w - padR}" y2="${gy}" stroke="var(--border-soft)" stroke-width="1"/>`;
    grid += `<text x="${padL - 6}" y="${gy + 4}" font-size="10" fill="var(--text-faint)" text-anchor="end">${(maxVal * (3 - g) / 3).toFixed(0)}</text>`;
  }
  const path = pts.length ? 'M' + pts.join(' L') : '';
  const area = pts.length ? `M${padL},${padT + plotH} L${pts.join(' L')} L${padL + (series.length - 1) * stepX},${padT + plotH} Z` : '';
  const showEvery = Math.ceil(series.length / 8);
  let labels = '';
  series.forEach((x, i) => {
    if (i % showEvery !== 0) return;
    const px = padL + i * stepX;
    const d = new Date(x.ds + 'T00:00:00');
    labels += `<text x="${px}" y="${h - 8}" font-size="10" fill="var(--text-faint)" text-anchor="middle">${d.getMonth() + 1}/${d.getDate()}</text>`;
  });
  return `<svg viewBox="0 0 ${w} ${h}" class="chart-svg">
    ${grid}
    <path d="${area}" fill="var(--glow-b)" opacity="0.5"/>
    <path d="${path}" fill="none" stroke="var(--amber)" stroke-width="2.5" stroke-linejoin="round"/>
    ${labels}
  </svg>`;
}

/* ---- Exports ---- */
async function exportReportPDF() {
  if (!window.jspdf) { toast('PDF library still loading — try again in a moment.'); return; }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();
  const series = window._reportSeries || [];
  doc.setFontSize(16); doc.text('Timecard — Hours Report', 14, 18);
  doc.setFontSize(10); doc.text(`${currentUser.fullName} (${currentUser.username})`, 14, 25);
  doc.text(`Generated ${new Date().toLocaleString()}`, 14, 30);

  let y = 42;
  doc.setFontSize(12); doc.text('Summary', 14, y); y += 6;
  doc.setFontSize(10);
  const totalHours = series.reduce((s, x) => s + x.hrs, 0);
  doc.text(`Total hours: ${totalHours.toFixed(1)}`, 14, y); y += 6;
  doc.text(`Average per day: ${(totalHours / (series.length || 1)).toFixed(1)}`, 14, y); y += 10;

  doc.setFontSize(12); doc.text('Daily breakdown', 14, y); y += 6;
  doc.setFontSize(9);
  series.forEach(x => {
    if (y > 280) { doc.addPage(); y = 20; }
    doc.text(`${x.ds}    ${x.hrs.toFixed(2)} h`, 14, y);
    y += 5;
  });
  doc.save(`timecard_report_${currentUser.username}.pdf`);
  toast('PDF report downloaded.');
}

async function exportReportExcel() {
  if (!window.XLSX) { toast('Excel library still loading — try again in a moment.'); return; }
  const series = window._reportSeries || [];
  const rows = [['Date', 'Hours', 'Overtime', 'Status']];
  series.forEach(x => {
    const rec = userData.attendance[x.ds] || {};
    rows.push([x.ds, +x.hrs.toFixed(2), rec.overtimeHours || 0, rec.status || '']);
  });
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  XLSX.writeFile(wb, `timecard_report_${currentUser.username}.xlsx`);
  toast('Excel report downloaded.');
}

/* ---- Admin: all-members export ---- */
async function exportAllMembersExcel() {
  if (!window.XLSX) { toast('Excel library still loading — try again in a moment.'); return; }
  const users = await storeGet('wt_users') || [];
  const rows = [['Username', 'Full name', 'Date', 'Status', 'Time In', 'Time Out', 'Hours', 'Overtime']];
  for (const u of users) {
    const data = await storeGet('wt_data:' + u.username) || {};
    Object.keys(data.attendance || {}).sort().forEach(ds => {
      const r = data.attendance[ds];
      rows.push([u.username, u.fullName, ds, r.status || '', r.timeIn || '', r.timeOut || '', computeHoursForRecord(r, ds).toFixed(2), r.overtimeHours || 0]);
    });
  }
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'All members');
  XLSX.writeFile(wb, 'timecard_all_members.xlsx');
  toast('Company-wide Excel export downloaded.');
}
