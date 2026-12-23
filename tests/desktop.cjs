// Start the real editor with an isolated profile and simulated native file dialogs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

// Remove the profile only after Chromium releases its file locks.
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mbro-test-'));
  try {
    const args = [__filename, '--user-data-dir=' + dir, ...process.argv.slice(2)];
    if (args.includes('--packaged')) {
      const pattern = process.platform === 'darwin'
        ? 'release/mac*/MBro.app/Contents/Resources/app.asar'
        : `release/${process.platform === 'win32' ? 'win' : 'linux'}*-unpacked/resources/app.asar`;
      const archives = fs.globSync(pattern);
      assert.equal(archives.length, 1, 'Expected one packaged editor for the current OS');
      const config = path.join(path.dirname(archives[0]), 'app-update.yml');
      const feed = require('js-yaml').load(fs.readFileSync(config, 'utf8'));
      assert.deepEqual([feed.provider, feed.owner, feed.repo], ['github', 'gslf', 'MBro']);
      args.push('--archive=' + path.resolve(archives[0]));
    }
    const child = require('node:child_process').spawnSync(require('electron'), args, { stdio: 'inherit' });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  return;
}

const { app, dialog } = require('electron');
const profile = app.getPath('userData');
const timeout = setTimeout(() => {
  console.error('Desktop test timed out');
  app.exit(1);
}, 30000);

async function testEditor(win) {
  const page = win.webContents;
  const run = (script) => page.executeJavaScript(script);
  const fonts = new Set();
  page.session.webRequest.onCompleted((request) => {
    if (request.url.startsWith('mbro://app/') && request.url.endsWith('.woff') && request.statusCode === 200) fonts.add(request.url);
  });
  await once(page, 'did-finish-load');
  assert.equal(await run('typeof require'), 'undefined');
  assert.equal(await run('typeof window.mbroDesktop.checkUpdates'), 'function');
  assert.equal(await run("!!document.querySelector('#canvas')"), true);
  await run(`mbro.openFiles([new File(['<svg xmlns="http://www.w3.org/2000/svg"><rect width="100" height="50"/></svg>'], 'test.svg')])`);
  assert.equal(await run('mbro.app.design.objects.length'), 1);
  assert.ok(await run('mbro.app.currentPlan().stats.stitches') > 0);

  const project = path.join(profile, 'project.mbro');
  dialog.showSaveDialog = async () => ({ canceled: true });
  await run('mbro.cmd.save()');
  assert.equal(await run('mbro.app.dirty'), true);
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: project });
  await run('mbro.cmd.save()');
  assert.equal(await run('mbro.app.dirty'), false);
  assert.equal(JSON.parse(fs.readFileSync(project, 'utf8')).objects.length, 1);

  const machine = path.join(profile, 'design.jef');
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: machine });
  await run(`mbro.cmd.exportMachine();
    document.querySelector('.modal footer .primary').click();
    new Promise(resolve => {
      const check = () => document.querySelector('.modal') ? setTimeout(check, 20) : resolve();
      check();
    })`);
  assert.ok(fs.statSync(machine).size > 100);

  const worksheet = once(page, 'did-create-window');
  await run("window.dispatchEvent(new KeyboardEvent('keydown', {ctrlKey: true, key: 'p'}))");
  const [sheet] = await worksheet;
  assert.equal(await sheet.webContents.executeJavaScript("document.querySelector('button').textContent"), 'Print');
  sheet.close();
  await run('mbro.app.flushAutosave()');
  const reload = once(page, 'did-finish-load');
  page.reload();
  await reload;
  for (let i = 0; i < 100; i++) {
    if (fonts.size === 8 && await run('mbro.app.design.objects.length === 1')) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(fonts.size, 8);
  assert.equal(await run('mbro.app.design.objects.length'), 1);

  await run("mbro.app.edit(d => { d.name = 'Unsaved'; })");
  const prompt = once(page, 'will-prevent-unload');
  dialog.showMessageBoxSync = () => 0;
  win.close();
  await prompt;
  assert.equal(await run('mbro.app.design.name'), 'Unsaved');
}

app.once('browser-window-created', (_event, win) => {
  testEditor(win).then(() => {
    clearTimeout(timeout);
    console.log('Desktop checks passed');
    app.exit(0);
  }).catch((error) => {
    console.error(error);
    app.exit(1);
  });
});
const archive = app.commandLine.getSwitchValue('archive');
require(path.join(archive || path.resolve(__dirname, '..'), 'desktop/main.cjs'));
