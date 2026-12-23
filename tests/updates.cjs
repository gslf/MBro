const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { NsisUpdater } = require('electron-updater');
const { createUpdates } = require('../desktop/updates.cjs');

function setup(t, { manualMac = false, response = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mbro-feed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, version: '0.1.0', userDataPath: dir,
    getVersion: () => app.version, whenReady: async () => {}, quit: t.mock.fn(),
  });
  // Exercise the real GitHub provider and semver comparison without contacting GitHub.
  const updater = new NsisUpdater(null, app);
  updater.logger = null;
  const feed = { version: '0.1.1', tag: 'v0.1.1' };
  const request = t.mock.fn(async ({ hostname, path }) => {
    assert.equal(hostname, 'github.com');
    if (path.endsWith('.atom')) return `<feed><entry><link href="https://github.com/gslf/MBro/releases/tag/${feed.tag}"/></entry></feed>`;
    if (path.endsWith('/latest')) return JSON.stringify({ tag_name: feed.tag });
    assert.ok(path.startsWith('/gslf/MBro/releases/download/' + feed.tag + '/latest'));
    return JSON.stringify({ version: feed.version, files: [{ url: 'MBro.exe', sha512: 'test' }] });
  });
  updater.httpExecutor = { request };
  updater.setFeedURL({ provider: 'github', owner: 'gslf', repo: 'MBro' });
  updater.downloadUpdate = t.mock.fn(async () => updater.emit('update-downloaded', { downloadedFile: 'update.zip' }));
  const dialog = { showMessageBox: t.mock.fn(async () => ({ response })) };
  const shell = { showItemInFolder: t.mock.fn(), openExternal: t.mock.fn() };
  return { app, updater, feed, request, dialog, shell, ...createUpdates({ app, updater, dialog, shell, manualMac }) };
}

test('polls after startup and every six hours until normal quit', async t => {
  const { app, start, updater } = setup(t);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const poll = t.mock.method(updater, 'checkForUpdates', async () => ({ isUpdateAvailable: false }));
  start();
  assert.equal(poll.mock.callCount(), 0);
  t.mock.timers.tick(10_000);
  await Promise.resolve();
  assert.equal(poll.mock.callCount(), 1);
  t.mock.timers.tick(6 * 60 * 60 * 1000);
  await Promise.resolve();
  assert.equal(poll.mock.callCount(), 2);
  app.emit('will-quit');
  t.mock.timers.tick(6 * 60 * 60 * 1000);
  assert.equal(poll.mock.callCount(), 2);
});

test('downloads a stable update once, then waits for normal quit', async t => {
  const { check, updater, app, dialog } = setup(t);
  await Promise.all([check(), check()]);
  await check();
  assert.equal(updater.downloadUpdate.mock.callCount(), 1);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(dialog.showMessageBox.mock.callCount(), 1);
  assert.equal(app.quit.mock.callCount(), 0);
});

test('explicit quit follows the editor close flow', async t => {
  const { check, app } = setup(t, { response: 1 });
  await check(true);
  assert.equal(app.quit.mock.callCount(), 1);
});

test('ad hoc macOS builds offer the downloaded ZIP in Finder', async t => {
  const { check, updater, shell } = setup(t, { manualMac: true });
  await check();
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.deepEqual(shell.showItemInFolder.mock.calls[0].arguments, ['update.zip']);
});

test('ignores equal, older, prerelease and mismatched tags', async t => {
  const { check, feed, updater, request } = setup(t);
  for (const version of ['0.1.0', '0.0.9', '0.2.0-beta.1']) {
    Object.assign(feed, { version, tag: 'v' + version });
    await check();
  }
  feed.version = '0.2.0';
  await check();
  assert.equal(request.mock.callCount(), 12);
  assert.equal(updater.downloadUpdate.mock.callCount(), 0);
});

test('development builds never poll, and offline checks retry without interrupting editing', async t => {
  const { check, app, request, updater, dialog } = setup(t);
  app.isPackaged = false;
  await check();
  assert.equal(request.mock.callCount(), 0);
  app.isPackaged = true;
  request.mock.mockImplementationOnce(async () => { throw new Error('offline'); });
  await check();
  assert.equal(dialog.showMessageBox.mock.callCount(), 0);
  await check();
  assert.equal(updater.downloadUpdate.mock.callCount(), 1);
});
