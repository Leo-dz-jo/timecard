// Minimal Electron wrapper that loads the same PWA files as a native
// desktop window. The web app itself is 100% unchanged — this file only
// creates the window and points it at app/index.html.
const { app, BrowserWindow, session, systemPreferences } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');

// Loading via file:// (the old win.loadFile approach) gives the page no
// real origin, which EmailJS's domain allowlist rejects — email codes
// that work fine on http://localhost silently fail in the packaged app.
// Serving the same files over a local http:// server fixes that: add
// this exact address once to your EmailJS allowed domains and it'll
// keep working across rebuilds since the port is fixed, not random.
const LOCAL_SERVER_PORT = 17421;
const LOCAL_SERVER_HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon'
};

function startLocalServer(rootDir, port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/') urlPath = '/index.html';
      const filePath = path.normalize(path.join(rootDir, urlPath));
      if (!filePath.startsWith(rootDir)) { res.writeHead(403); res.end('Forbidden'); return; }
      fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); res.end('Not found'); return; }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(port, LOCAL_SERVER_HOST, () => resolve(server));
  });
}

function createWindow(port) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#111116',
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  win.loadURL(`http://${LOCAL_SERVER_HOST}:${port}/index.html`);
}

// Electron denies ALL permission requests (camera, mic, geolocation) by
// default. Without this handler, the clock-in verification modal in
// verify.js silently gets nothing back from getUserMedia()/geolocation,
// even though the UI and code are otherwise wired correctly.
function allowVerificationPermissions() {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowed = ['media', 'geolocation', 'camera', 'microphone'];
    callback(allowed.includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    const allowed = ['media', 'geolocation', 'camera', 'microphone'];
    return allowed.includes(permission);
  });
}

// On macOS, the OS itself also gate-keeps camera/location access separately
// from Electron/Chromium's own prompt — this asks the OS for access too.
async function requestMacOSPermissions() {
  if (process.platform !== 'darwin' || !systemPreferences.askForMediaAccess) return;
  try { await systemPreferences.askForMediaAccess('camera'); } catch (e) { /* ignore */ }
}

let localServer = null;

app.whenReady().then(async () => {
  allowVerificationPermissions();
  await requestMacOSPermissions();
  const rootDir = path.join(__dirname, 'app');
  try {
    localServer = await startLocalServer(rootDir, LOCAL_SERVER_PORT);
  } catch (e) {
    console.error('Could not start local server on port', LOCAL_SERVER_PORT, e);
  }
  createWindow(LOCAL_SERVER_PORT);
});
app.on('window-all-closed', () => {
  if (localServer) localServer.close();
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(LOCAL_SERVER_PORT); });