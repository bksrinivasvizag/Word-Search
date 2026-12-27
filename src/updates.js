// New versions of the app, from the project's GitHub releases. With automatic updates on, a new version
// is downloaded in the background and installed when the app is closed, or at once with "Restart now".
// With them off, nothing is checked until the user asks.
//
// updater is electron-updater's autoUpdater. It reads latest.yml of the newest release, so every release
// needs that file beside the installer, and it checks the download against the checksum in it.
const FIRST_CHECK = 10 * 1000; // after the start: the folder is opened first
const CHECK_EVERY = 4 * 60 * 60 * 1000;

// state.status: idle, checking, latest, available (found, not downloaded), downloading, ready, error
function createUpdates({ updater, version, auto, saveAuto, onChange }) {
  const state = { version, auto, status: 'idle', next: null, percent: 0 };
  let asked = false; // the user asked for this check or download: then a problem is shown
  let timers = [];

  const set = (patch) => {
    Object.assign(state, patch);
    onChange({ ...state });
  };

  updater.autoDownload = false; // decided in update-available, so the option counts at that moment
  updater.autoInstallOnAppQuit = auto;
  updater.on('update-available', (info) => {
    set({ status: 'available', next: info.version });
    if (state.auto) download();
  });
  updater.on('update-not-available', () => set({ status: 'latest', next: null }));
  updater.on('download-progress', (p) => set({ status: 'downloading', percent: Math.floor(p.percent) }));
  updater.on('update-downloaded', (info) => set({ status: 'ready', next: info.version, percent: 100 }));
  updater.on('error', () => {
    if (state.status === 'ready') return; // what was downloaded is still there
    set({ status: asked ? 'error' : 'idle' }); // offline at an automatic check: try again at the next one
  });

  function check(byUser = false) {
    if (['checking', 'downloading', 'ready'].includes(state.status)) return;
    asked = byUser;
    set({ status: 'checking' });
    updater.checkForUpdates().catch(() => {}); // reported by the error event
  }

  function download(byUser = false) {
    if (state.status !== 'available') return;
    asked = asked || byUser;
    updater.autoInstallOnAppQuit = true; // also when only this one version was asked for
    set({ status: 'downloading', percent: 0 });
    updater.downloadUpdate().catch(() => {});
  }

  function restart() {
    if (state.status === 'ready') updater.quitAndInstall(true, true); // no installer windows; start again after
  }

  function schedule() {
    timers.forEach(clearTimeout);
    timers = [];
    if (!state.auto) return;
    timers = [setTimeout(check, FIRST_CHECK), setInterval(check, CHECK_EVERY)];
    timers.forEach((t) => t.unref && t.unref());
  }

  function setAuto(on) {
    updater.autoInstallOnAppQuit = on;
    saveAuto(on);
    set({ auto: on });
    schedule();
    if (!on) return;
    if (state.status === 'available') download();
    else check();
  }

  return { state: () => ({ ...state }), start: schedule, check, download, restart, setAuto };
}

module.exports = { createUpdates };
