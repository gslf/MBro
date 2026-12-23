const releases = 'https://github.com/gslf/MBro/releases/latest';

function createUpdates({ app, updater, dialog, shell, manualMac }) {
  // Check the stable tag before starting the automatic download.
  updater.autoDownload = false;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  updater.autoInstallOnAppQuit = !manualMac;

  let busy = false;
  let ready;
  let downloadedFile;
  updater.on('update-downloaded', (event) => { downloadedFile = event.downloadedFile; });

  const message = (text, detail = '', buttons = ['OK'], cancelId = 0) => dialog.showMessageBox({
    type: 'info', title: 'MBro updates', message: text, detail, buttons,
    defaultId: 0, cancelId,
  });

  async function showReady() {
    const title = `MBro ${ready} is ready`;
    if (manualMac) {
      // Squirrel.Mac needs a Developer ID signature to replace the running app.
      const { response } = await message(title,
        'Open the downloaded ZIP, quit MBro and move the new app into Applications.',
        ['Show in Finder', 'Later'], 1);
      if (response === 0) shell.showItemInFolder(downloadedFile);
    } else {
      const { response } = await message(title,
        'The update will install when you quit MBro. Save your project before closing.',
        ['Keep working', 'Quit and update']);
      // A regular quit lets the editor cancel closing if there are unsaved edits.
      if (response === 1) app.quit();
    }
  }

  async function check(manual = false) {
    if (!app.isPackaged) {
      if (manual) await message('Updates are disabled in development builds.');
      return;
    }
    if (busy) {
      if (manual) await message('An update check or download is already running.');
      return;
    }
    busy = true;
    try {
      if (ready) {
        if (manual) await showReady();
        return;
      }
      const result = await updater.checkForUpdates();
      if (!result) throw new Error('Unsupported installation type');
      if (!result.isUpdateAvailable) {
        if (manual) await message(`MBro ${app.getVersion()} is up to date.`);
        return;
      }
      const { version, tag } = result.updateInfo;
      if (!/^\d+\.\d+\.\d+$/.test(version) || tag !== 'v' + version) throw new Error('Invalid release tag');
      await updater.downloadUpdate(result.cancellationToken);
      ready = version;
      await showReady();
    } catch (error) {
      console.warn('MBro update failed:', error.message);
      if (manual) {
        const { response } = await message('Could not update MBro.',
          'Check your connection or get the latest installer from GitHub.', ['Try later', 'View releases']);
        if (response === 1) await shell.openExternal(releases);
      }
    } finally {
      busy = false;
    }
  }

  function start() {
    if (!app.isPackaged) return;
    const initial = setTimeout(check, 10_000);
    const periodic = setInterval(check, 6 * 60 * 60 * 1000);
    app.once('will-quit', () => {
      clearTimeout(initial);
      clearInterval(periodic);
    });
  }
  return { check, start };
}

module.exports = { createUpdates };
