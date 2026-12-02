/* =====================================================================
   I18N — lightweight multi-language support
   English / Filipino / Español, switchable from the sidebar & login
   screen. New keys can be added to I18N_DICT without touching markup —
   just add data-i18n="key" to any element's text, or data-i18n-ph="key"
   for its placeholder.
===================================================================== */
const I18N_DICT = {
  en: {
    'auth.title': 'Timecard', 'auth.sub': 'Your work hours, on your own device.',
    'auth.login': 'Log in', 'auth.register': 'Register',
    'auth.username': 'Username', 'auth.password': 'Password',
    'auth.hint': 'Data is stored only on this device / browser. Add this page to your home screen for one‑tap access.',
    'nav.dashboard': 'Dashboard', 'nav.attendance': 'Attendance', 'nav.overtime': 'Overtime',
    'nav.insights': 'Insights', 'nav.reports': 'Reports', 'nav.schedule': 'Schedule',
    'nav.workflow': 'Workflow', 'nav.payroll': 'Payroll', 'nav.features': 'Features',
    'nav.profile': 'Profile', 'nav.admin': 'Admin', 'nav.logout': 'Log out',
    'dash.clock': 'Time clock', 'dash.clockin': 'Clock in', 'dash.startbreak': 'Start break',
    'dash.timein': 'Time in', 'dash.timeout': 'Time out', 'dash.breaktime': 'Break time', 'dash.hourstoday': 'Hours today',
    'conn.online': 'Online', 'conn.offline': 'Offline',
    'reports.title': 'Reports', 'reports.sub': 'Deeper analytics, trends, and exportable reports.',
    'reports.exportpdf': 'Export PDF', 'reports.exportxlsx': 'Export Excel',
    'verify.title': 'Verify it\'s you', 'verify.gps': 'Location', 'verify.photo': 'Take photo',
    'verify.skip': 'Skip', 'verify.confirm': 'Confirm & clock in/out',
    'swap.title': 'Shift swaps', 'swap.request': 'Request a swap', 'swap.mine': 'My swap requests',
    'profile.changecover': 'Change cover', 'profile.removecover': 'Remove',
    'directory.title': 'Directory', 'directory.sub': 'Find teammates',
    'directory.search': 'Search by name, role or department…',
  },
  fil: {
    'auth.title': 'Timecard', 'auth.sub': 'Ang oras ng trabaho mo, nasa sarili mong device.',
    'auth.login': 'Mag-log in', 'auth.register': 'Magrehistro',
    'auth.username': 'Username', 'auth.password': 'Password',
    'auth.hint': 'Naka-save lang ang data sa device / browser na ito. I-add ang page na ito sa home screen para mas mabilis ma-access.',
    'nav.dashboard': 'Dashboard', 'nav.attendance': 'Pagdalo', 'nav.overtime': 'Overtime',
    'nav.insights': 'Mga Insight', 'nav.reports': 'Mga Ulat', 'nav.schedule': 'Iskedyul',
    'nav.workflow': 'Workflow', 'nav.payroll': 'Payroll', 'nav.features': 'Mga Feature',
    'nav.profile': 'Profile', 'nav.admin': 'Admin', 'nav.logout': 'Mag-log out',
    'dash.clock': 'Oras', 'dash.clockin': 'Mag-time in', 'dash.startbreak': 'Magsimula ng break',
    'dash.timein': 'Time in', 'dash.timeout': 'Time out', 'dash.breaktime': 'Oras ng break', 'dash.hourstoday': 'Oras ngayon',
    'conn.online': 'Online', 'conn.offline': 'Offline',
    'reports.title': 'Mga Ulat', 'reports.sub': 'Mas malalim na analytics, uso, at ma-export na mga ulat.',
    'reports.exportpdf': 'I-export bilang PDF', 'reports.exportxlsx': 'I-export bilang Excel',
    'verify.title': 'I-verify na ikaw ito', 'verify.gps': 'Lokasyon', 'verify.photo': 'Kumuha ng litrato',
    'verify.skip': 'Laktawan', 'verify.confirm': 'Kumpirmahin at mag-time in/out',
    'swap.title': 'Palitan ng shift', 'swap.request': 'Humiling ng swap', 'swap.mine': 'Aking mga swap request',
    'profile.changecover': 'Palitan ang cover', 'profile.removecover': 'Alisin',
    'directory.title': 'Direktoryo', 'directory.sub': 'Hanapin ang mga katrabaho',
    'directory.search': 'Maghanap sa pangalan, tungkulin o departamento…',
  },
  es: {
    'auth.title': 'Timecard', 'auth.sub': 'Tus horas de trabajo, en tu propio dispositivo.',
    'auth.login': 'Iniciar sesión', 'auth.register': 'Registrarse',
    'auth.username': 'Usuario', 'auth.password': 'Contraseña',
    'auth.hint': 'Los datos se guardan solo en este dispositivo / navegador. Añade esta página a tu pantalla de inicio para acceso rápido.',
    'nav.dashboard': 'Panel', 'nav.attendance': 'Asistencia', 'nav.overtime': 'Horas extra',
    'nav.insights': 'Estadísticas', 'nav.reports': 'Informes', 'nav.schedule': 'Horario',
    'nav.workflow': 'Flujo de trabajo', 'nav.payroll': 'Nómina', 'nav.features': 'Funciones',
    'nav.profile': 'Perfil', 'nav.admin': 'Administración', 'nav.logout': 'Cerrar sesión',
    'dash.clock': 'Reloj', 'dash.clockin': 'Marcar entrada', 'dash.startbreak': 'Iniciar descanso',
    'dash.timein': 'Entrada', 'dash.timeout': 'Salida', 'dash.breaktime': 'Descanso', 'dash.hourstoday': 'Horas de hoy',
    'conn.online': 'En línea', 'conn.offline': 'Sin conexión',
    'reports.title': 'Informes', 'reports.sub': 'Análisis más profundo, tendencias e informes exportables.',
    'reports.exportpdf': 'Exportar PDF', 'reports.exportxlsx': 'Exportar Excel',
    'verify.title': 'Verifica que eres tú', 'verify.gps': 'Ubicación', 'verify.photo': 'Tomar foto',
    'verify.skip': 'Omitir', 'verify.confirm': 'Confirmar y marcar',
    'swap.title': 'Cambios de turno', 'swap.request': 'Solicitar cambio', 'swap.mine': 'Mis solicitudes de cambio',
    'profile.changecover': 'Cambiar portada', 'profile.removecover': 'Quitar',
    'directory.title': 'Directorio', 'directory.sub': 'Encuentra a tu equipo',
    'directory.search': 'Buscar por nombre, puesto o departamento…',
  }
};
const I18N_LANGS = [
  { code: 'en', label: 'English' },
  { code: 'fil', label: 'Filipino' },
  { code: 'es', label: 'Español' },
];

function currentLang() {
  try { return localStorage.getItem('wt_lang') || 'en'; } catch (e) { return 'en'; }
}
function t(key) {
  const lang = currentLang();
  return (I18N_DICT[lang] && I18N_DICT[lang][key]) || (I18N_DICT.en && I18N_DICT.en[key]) || key;
}
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.getAttribute('data-i18n')); });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => { el.setAttribute('placeholder', t(el.getAttribute('data-i18n-ph'))); });
  document.querySelectorAll('.lang-switch').forEach(sel => { sel.value = currentLang(); });
}
function setLanguage(code) {
  try { localStorage.setItem('wt_lang', code); } catch (e) { }
  applyI18n();
  if (typeof toast === 'function') toast(I18N_LANGS.find(l => l.code === code)?.label + ' selected.');
}
function buildLangSwitchHtml(idSuffix) {
  const opts = I18N_LANGS.map(l => `<option value="${l.code}">${l.label}</option>`).join('');
  return `<select class="lang-switch" id="langSwitch${idSuffix}" onchange="setLanguage(this.value)" aria-label="Language">${opts}</select>`;
}
document.addEventListener('DOMContentLoaded', () => {
  // Inject language switchers where placeholders exist, then translate.
  document.querySelectorAll('[data-lang-switch-slot]').forEach((slot, i) => {
    slot.innerHTML = buildLangSwitchHtml(i);
  });
  applyI18n();
});
