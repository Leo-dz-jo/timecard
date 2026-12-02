# Packaging Timecard as installable apps

Timecard already works as an installable web app (PWA) on every platform —
on desktop Chrome/Edge, an install icon appears in the address bar; on
Android Chrome, an "Add to Home screen" / "Install app" prompt appears; on
iOS Safari, use Share → "Add to Home Screen". No extra steps are required
for that path, and it gives full offline support via the service worker.

The two folders below let you go one step further and ship **native
installers** (a `.exe`/`.dmg`/`.AppImage` for desktop, and an Android/iOS
app-store build) using the exact same HTML/CSS/JS — nothing in the app
itself needs to change.

## Desktop (.exe / .dmg / .AppImage) via Electron

```bash
cd desktop
mkdir -p app && cp ../index.html ../styles.css ../app.js ../storage-engine.js \
  ../i18n.js ../verify.js ../reports.js ../scheduling-extra.js ../features-extra.js ../manifest.json ../icon.svg app/
npm install
npm run build
```

This produces installers under `desktop/dist/` for Windows, macOS, and
Linux (electron-builder auto-detects your current OS; cross-building for
another OS needs that OS's toolchain or a CI runner).

## Mobile (Android / iOS) via Capacitor

```bash
cd mobile
mkdir -p app && cp ../index.html ../styles.css ../app.js ../storage-engine.js \
  ../i18n.js ../verify.js ../reports.js ../scheduling-extra.js ../features-extra.js ../manifest.json ../icon.svg app/
npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios
npx cap add android
npx cap add ios
npx cap sync
npx cap open android   # opens Android Studio to build a signed APK/AAB
npx cap open ios       # opens Xcode to build/archive for the App Store (needs a Mac)
```

## Notes

- All data still lives only on each device (IndexedDB via `storage-engine.js`).
  Wrapping the app doesn't add a server — if you later want cross-device
  sync, that's a separate backend project.
- Camera/geolocation permissions (used for clock-in verification) need to
  be declared in `AndroidManifest.xml` / `Info.plist` when building the
  native wrappers — Capacitor's docs cover the exact entries.
