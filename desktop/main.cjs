const { app, BrowserWindow, dialog, Menu, net, protocol, session, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const { createUpdates } = require('./updates.cjs');
const metadata = require('../package.json');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const home = 'mbro://app/index.html';
const mac = process.platform === 'darwin';
const updates = createUpdates({
  app, dialog, shell, updater: autoUpdater,
  manualMac: mac && !metadata.macDeveloperId,
});

// A stable origin for autosave and fetch() of the bundled lettering fonts.
protocol.registerSchemesAsPrivileged([{
  scheme: 'mbro',
  privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);

async function serve({ url }) {
  const { host, pathname } = new URL(url);
  if (host !== 'app' || !(pathname === '/index.html' || /^\/assets\/[\w.-]+\.(js|css|woff)$/.test(pathname))) {
    return new Response(null, { status: 404 });
  }
  const file = path.join(__dirname, '../dist', pathname);
  const response = await net.fetch(pathToFileURL(file).href);
  if (pathname !== '/index.html') return response;
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'");
  return new Response(response.body, { headers });
}

function createEditor() {
  const win = new BrowserWindow({
    title: 'MBro',
    width: 1440, height: 900,
    minWidth: 850, minHeight: 560,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  const contents = win.webContents;
  // The only popup is the printable worksheet created by the editor.
  contents.setWindowOpenHandler(({ url }) => url === 'about:blank'
    ? { action: 'allow', overrideBrowserWindowOptions: { parent: win } }
    : { action: 'deny' });
  contents.on('did-create-window', (sheet) => {
    sheet.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    sheet.webContents.on('will-navigate', (event) => event.preventDefault());
  });
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', message: 'Close without saving your changes?',
      buttons: ['Keep editing', 'Close'], defaultId: 0, cancelId: 0,
    });
    if (choice === 1) event.preventDefault();
  });

  contents.ipc.handle('mbro:check-updates', ({ senderFrame }) => {
    if (senderFrame === contents.mainFrame && senderFrame.url === home) return updates.check(true);
  });
  contents.ipc.handle('mbro:save', async ({ senderFrame }, name, bytes) => {
    if (senderFrame !== contents.mainFrame || senderFrame.url !== home ||
        typeof name !== 'string' || !(bytes instanceof Uint8Array)) return false;
    const ext = path.extname(name).slice(1);
    if (!['mbro', 'jef', 'dst', 'exp', 'svg', 'png'].includes(ext)) return false;
    const result = await dialog.showSaveDialog(win, {
      defaultPath: name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_'),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (result.canceled) return false;
    await writeFile(result.filePath, bytes);
    return true;
  });
  win.loadURL(home);
}

app.whenReady().then(() => {
  protocol.handle('mbro', serve);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
  ]) : null);
  createEditor();
  updates.start();
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createEditor();
  });
});
app.on('window-all-closed', () => { if (!mac) app.quit(); });
