// Application de bureau DEKU JARVIS : démarre le serveur local, affiche la console, vit dans la zone de notification.
import { app, BrowserWindow, Tray, Menu, Notification, safeStorage, shell, ipcMain, nativeImage } from 'electron';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createJarvisServer } from '../../server/app.js';
import { createSafeStorageCipher } from '../../server/security/secrets.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assets = (f) => path.join(__dirname, 'assets', f);

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null; let tray = null; let server = null; let quitting = false; let localUrl = '';
const adminToken = crypto.randomBytes(32).toString('hex');
const startHidden = process.argv.includes('--hidden');

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 420, minHeight: 600, show: false, backgroundColor: '#03060c',
    icon: assets('icon.png'), title: 'DEKU JARVIS', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false },
  });
  win.setMenu(null);
  win.loadURL(`${localUrl}/`);
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(localUrl)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(assets('tray.png')));
  tray.setToolTip('DEKU JARVIS');
  const menu = () => Menu.buildFromTemplate([
    { label: 'Ouvrir DEKU JARVIS', click: showWindow },
    { label: 'Appairer un téléphone', click: () => { showWindow(); win?.loadURL(`${localUrl}/#/settings`); } },
    { type: 'separator' },
    { label: 'Lancer au démarrage de Windows', type: 'checkbox', checked: getAutoStart(), click: (i) => setAutoStart(i.checked) },
    { type: 'separator' },
    { label: 'Quitter', click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu());
  tray.on('click', showWindow);
  tray.on('right-click', () => tray.setContextMenu(menu()));
}

const getAutoStart = () => app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
const setAutoStart = (on) => app.setLoginItemSettings({ openAtLogin: Boolean(on), args: ['--hidden'] });

async function checkUpdates() {
  if (!app.isPackaged) return { ok: false, message: 'Mises à jour disponibles uniquement dans l\'application installée' };
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    const r = await autoUpdater.checkForUpdates();
    const v = r?.updateInfo?.version;
    return v && v !== app.getVersion() ? { ok: true, available: true, version: v } : { ok: true, available: false };
  } catch (e) { return { ok: false, message: `Recherche impossible : ${e.message}` }; }
}

function notify(title, body, opts = {}) {
  if (!Notification.isSupported() || !server) return;
  try {
    if (server.settings.get('desktop').notifications === false) return;
    const n = new Notification({ title, body, icon: assets('icon.png') });
    n.on('click', () => { showWindow(); if (opts.confirmId) win?.webContents.send('jarvis:focus-confirm', opts.confirmId); });
    n.show();
    if (opts.show) showWindow();
  } catch { /* notification facultative */ }
}

ipcMain.on('jarvis:boot', (e) => { e.returnValue = { adminToken, version: app.getVersion() }; });
ipcMain.handle('jarvis:open-external', (_e, url) => { if (/^https?:\/\//.test(url)) return shell.openExternal(url); });
app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { /* reste en arrière-plan */ });

async function boot() {
  const desktop = {
    notify, getAutoStart, setAutoStart, checkUpdates,
    restart: () => { app.relaunch({ args: process.argv.slice(1) }); quitting = true; app.exit(0); },
  };
  server = await createJarvisServer({
    adminToken, desktop, ciphers: safeStorage.isEncryptionAvailable() ? [createSafeStorageCipher(safeStorage)] : [],
    dataDir: path.join(app.getPath('userData'), 'data'),
  });
  const info = await server.start();
  localUrl = info.localUrl;
  const st = server.settings.get('desktop');
  if (st.autoStart !== getAutoStart()) setAutoStart(st.autoStart);
  createTray();
  createWindow();
}

app.whenReady().then(boot).catch((e) => {
  require('electron').dialog.showErrorBox('DEKU JARVIS', `Impossible de démarrer le serveur :\n${e.message}`);
  app.exit(1);
});
app.on('will-quit', async () => { try { await server?.stop(); } catch { /* */ } });
