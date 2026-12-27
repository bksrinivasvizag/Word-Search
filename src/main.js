const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, globalShortcut, Menu, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { FolderIndex } = require('./indexer');
const { TYPES, ALL_TYPES, extOf, readHtml, hasPrintedLines } = require('./readers');
const { readPicture } = require('./ocr');
const { createUpdates } = require('./updates');

// MURLI_AUTOTEST runs the app against a folder, searches, opens the first result,
// saves a screenshot and quits. With "picture" (a file) it searches by picture instead of a word.
// Used to check the app without clicking through it.
const AUTOTEST = process.env.MURLI_AUTOTEST ? JSON.parse(process.env.MURLI_AUTOTEST) : null;
if (AUTOTEST) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'word-search-test-')));
else carryOverFromOldName();

// The app was called "Murli Search" before 0.3.0. Bring its last folder, theme, file types,
// window layout and file cache over once, so the rename loses nothing.
function carryOverFromOldName() {
  try {
    const now = app.getPath('userData');
    const before = path.join(app.getPath('appData'), 'Murli Search');
    if (now === before || fs.existsSync(path.join(now, 'settings.json')) || !fs.existsSync(path.join(before, 'settings.json'))) return;
    fs.mkdirSync(now, { recursive: true });
    for (const item of ['settings.json', 'cache', 'Local Storage']) {
      const from = path.join(before, item);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(now, item), { recursive: true });
    }
  } catch {
    // Nothing to carry over, or it can't be read: the app starts fresh.
  }
}

const HOTKEY = 'CommandOrControl+Shift+F';

let win = null;
let index = null;
let watcher = null;
let watchTimer = null;

const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(next, null, 2));
}

// Folders opened before, newest first: the header's folder button lists them.
const MAX_RECENT = 10;

function recentFolders() {
  const { folder, recentFolders: saved } = readSettings();
  const list = Array.isArray(saved) ? saved.filter((f) => typeof f === 'string' && f) : [];
  if (folder && !list.includes(folder)) list.unshift(folder);
  return list.slice(0, MAX_RECENT);
}

function rememberFolder(root) {
  const list = [root, ...recentFolders().filter((f) => f !== root)].slice(0, MAX_RECENT);
  writeSettings({ folder: root, recentFolders: list });
}

// The file types to search; all document types unless the user unticked some.
function chosenTypes() {
  const saved = readSettings().types;
  const valid = Array.isArray(saved) ? saved.filter((t) => ALL_TYPES.includes(t)) : [];
  return valid.length ? valid : ALL_TYPES;
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Every long step reports to the one progress bar in the window.
function progress(task, done, total) {
  send('progress', { task, done, total });
}

async function reindex() {
  if (!index) return null;
  const current = index;
  const stats = await current.refresh(({ done, total }) => {
    if (index === current) progress('index', done, total);
  });
  if (index !== current) return null; // another folder was opened meanwhile
  progress('index', 1, 1);
  send('index-ready', stats);
  return stats;
}

const POLL_MINUTES = 10;
let pollTimer = null;

function stopWatching() {
  if (watcher) {
    watcher.removeAllListeners();
    try {
      watcher.close();
    } catch {
      // already closed
    }
  }
  watcher = null;
  clearInterval(pollTimer);
  pollTimer = null;
}

// Where live watching isn't possible (network shares such as \\NAS\..., or when Windows stops
// the watch), check the folder for new or changed files every few minutes instead.
function pollFolder() {
  stopWatching();
  pollTimer = setInterval(() => reindex().catch(() => {}), POLL_MINUTES * 60 * 1000);
}

function watchFolder(root) {
  stopWatching();
  const isNetwork = root.startsWith('\\\\') || root.startsWith('//');
  if (isNetwork) return pollFolder();
  try {
    // Recursive watching works on local drives on Windows and macOS: new or changed files are picked up at once.
    watcher = fs.watch(root, { recursive: true }, (_event, file) => {
      if (!file || !index || !index.types.has(extOf(file)) || path.basename(file).startsWith('~$')) return;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => reindex().catch(() => {}), 2500);
    });
    watcher.on('error', pollFolder);
  } catch {
    pollFolder();
  }
}

async function openFolder(root) {
  if (index) index.stop();
  index = new FolderIndex(root, path.join(app.getPath('userData'), 'cache'), chosenTypes());
  send('folder', { root });
  progress('index', 0, 0);
  await index.loadCache();
  send('index-ready', index.stats()); // searchable right away from the cache
  watchFolder(root);
  return reindex();
}

function resolveDoc(rel) {
  if (!index || typeof rel !== 'string') throw new Error('No folder open');
  const full = path.resolve(index.root, rel);
  if (!full.startsWith(path.resolve(index.root))) throw new Error('Outside the folder');
  return full;
}

// Windows: open the file read-only in Word, highlight every occurrence (Word's temporary
// "Highlight All", not saved) and jump to the first one.
function openInWordWindows(full, query) {
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  const script = `
$ErrorActionPreference = 'Stop'
$path = ${q(full)}
$word = ${q(query || '')}
try { $app = [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application') } catch { $app = New-Object -ComObject Word.Application }
$app.Visible = $true
$doc = $app.Documents.Open($path, $false, $true)
$doc.Activate()
if ($word.Length -gt 0) {
  [void]$doc.Content.Find.HitHighlight($word)
  $sel = $app.Selection
  [void]$sel.HomeKey(6)
  $sel.Find.ClearFormatting()
  [void]$sel.Find.Execute($word)
}
$app.Activate()
`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 60000 }, (err) =>
      resolve(!err)
    );
  });
}

// The app can update itself only where it was installed by its Windows installer. A Mac app must be signed
// with an Apple Developer ID for that, so there the version button only leads to the releases page.
const RELEASES = 'https://github.com/bksrinivasvizag/Word-Search/releases/latest';
const canUpdate = process.platform === 'win32' && app.isPackaged && (!AUTOTEST || !!AUTOTEST.updates);
let updates = null;

function startUpdates() {
  if (!canUpdate) return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.logger = null;
  updates = createUpdates({
    updater: autoUpdater,
    version: app.getVersion(),
    auto: readSettings().autoUpdate !== false,
    saveAuto: (autoUpdate) => writeSettings({ autoUpdate }),
    onChange: (state) => send('update-state', { canUpdate, ...state }),
  });
  updates.start();
}

function registerIpc() {
  ipcMain.handle('get-updates', () => (updates ? { canUpdate, ...updates.state() } : { canUpdate: false, version: app.getVersion() }));
  ipcMain.handle('update-action', (_e, action, value) => {
    if (action === 'releases') return shell.openExternal(RELEASES);
    if (!updates) return null;
    if (action === 'auto') updates.setAuto(!!value);
    else if (action === 'check') updates.check(true);
    else if (action === 'download') updates.download(true);
    else if (action === 'restart') updates.restart();
    return null;
  });

  ipcMain.handle('get-types', () => ({ all: TYPES, chosen: chosenTypes() }));

  ipcMain.handle('set-types', async (_e, types) => {
    const valid = (Array.isArray(types) ? types : []).filter((t) => ALL_TYPES.includes(t));
    if (!valid.length) return null;
    writeSettings({ types: valid });
    if (!index) return null;
    index.setTypes(valid);
    return reindex();
  });

  // Light or dark theme. Setting it on nativeTheme also switches the title bar and the folder dialog.
  ipcMain.handle('set-theme', (_e, theme) => {
    if (theme !== 'light' && theme !== 'dark') return null;
    nativeTheme.themeSource = theme;
    writeSettings({ theme });
    if (win) win.setBackgroundColor(theme === 'dark' ? '#121211' : '#efeeeb');
    return theme;
  });

  ipcMain.handle('get-state', () => ({
    root: index ? index.root : null,
    stats: index ? index.stats() : null,
    hotkey: HOTKEY.replace('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl'),
    platform: process.platform,
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
  }));

  ipcMain.handle('pick-folder', async () => {
    // Start the dialog in the folder used last time (it may be a network share), not in Downloads.
    const last = (index && index.root) || readSettings().folder;
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose the folder to search',
      properties: ['openDirectory'],
      ...(last ? { defaultPath: last } : {}),
    });
    if (res.canceled || !res.filePaths[0]) return null;
    rememberFolder(res.filePaths[0]);
    return openFolder(res.filePaths[0]);
  });

  ipcMain.handle('recent-folders', () => recentFolders());

  // Opens a folder from the recent list (only those: the page can't open just any path).
  ipcMain.handle('use-folder', async (_e, root) => {
    if (!recentFolders().includes(root)) throw new Error('Not in the recent folders');
    try {
      if (!(await fs.promises.stat(root)).isDirectory()) throw new Error();
    } catch {
      throw new Error(`Can't reach ${root}`);
    }
    rememberFolder(root);
    return openFolder(root);
  });

  ipcMain.handle('forget-folder', (_e, root) => {
    writeSettings({ recentFolders: recentFolders().filter((f) => f !== root) });
    return recentFolders();
  });

  ipcMain.handle('refresh', () => reindex());

  ipcMain.handle('search', (_e, query, opts) => (index ? index.search(query, opts) : { files: 0, matches: 0, results: [] }));

  // The "Paste image" button: the same as Ctrl+V in the window.
  ipcMain.handle('paste', (e) => {
    e.sender.focus();
    e.sender.paste();
    return true;
  });

  // Search by picture: first the text in the picture, then the files that contain that text.
  ipcMain.handle('read-picture', (_e, png) => {
    // Most of the folder's files are in one language, so a picture of one of them probably is too.
    const langs = index ? index.stats().langs : {};
    const likely = Object.keys(langs).sort((a, b) => langs[b] - langs[a]);
    return readPicture(Buffer.from(png), { likely, onProgress: (p) => progress('picture', Math.round(p * 100), 100) });
  });

  ipcMain.handle('search-passage', (_e, text, filters) => (index ? index.searchPassage(text, filters) : { files: 0, matches: 0, results: [], close: false }));

  ipcMain.handle('open-doc', async (_e, rel) => {
    const full = resolveDoc(rel);
    const value = (await readHtml(full)) || '<p><em>This file has no text to show: it holds only pictures of text (for example a scan).</em></p>';
    const doc = index.get(rel);
    return { rel, name: path.basename(rel), ext: extOf(rel), date: doc && doc.date, lang: doc && doc.lang, html: value, printedLines: hasPrintedLines(value), sameDate: index.sameDate(rel) };
  });

  ipcMain.handle('open-in-word', async (_e, rel, query) => {
    const full = resolveDoc(rel);
    // A PDF opens in the PDF viewer: Word would convert it first, slowly and with a prompt.
    if (process.platform === 'win32' && extOf(full) !== 'pdf' && (await openInWordWindows(full, query))) return { highlighted: true };
    // macOS, or Word missing: open with the default app and put the word on the clipboard for ⌘F / Ctrl+F.
    if (query) clipboard.writeText(query);
    const err = await shell.openPath(full);
    return { highlighted: false, error: err || null };
  });

  ipcMain.handle('problem-files', () => (index ? index.problems() : { failed: [], noText: [] }));

  // The original file, in its own program (Word, the PDF viewer …), or selected in Explorer / Finder.
  // Only files of the open folder: ones in the index, or ones that couldn't be read.
  const knownFile = (rel) => {
    const full = resolveDoc(rel);
    if (!index.get(rel) && !index.failed.includes(rel)) throw new Error('Not a file of this folder');
    return full;
  };
  const openOriginal = async (rel) => ({ error: (await shell.openPath(knownFile(rel))) || null });
  const showInFolder = (rel) => shell.showItemInFolder(knownFile(rel));
  ipcMain.handle('open-original', (_e, rel) => openOriginal(rel));
  ipcMain.handle('show-in-folder', (_e, rel) => {
    showInFolder(rel);
    return true;
  });

  ipcMain.handle('result-menu', (e, rel) => {
    const full = knownFile(rel);
    const fail = (err) => send('app-error', `Couldn't open the file: ${err}`);
    Menu.buildFromTemplate([
      { label: 'Open the original file', click: () => openOriginal(rel).then((r) => r.error && fail(r.error)) },
      { label: process.platform === 'darwin' ? 'Show in Finder' : 'Show in folder', click: () => showInFolder(rel) },
      { type: 'separator' },
      { label: 'Copy the file path', click: () => clipboard.writeText(full) },
    ]).popup({ window: BrowserWindow.fromWebContents(e.sender) });
    return true;
  });

  ipcMain.handle('copy-text', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 560,
    title: 'Word Search',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121211' : '#efeeeb',
    show: !AUTOTEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: !!AUTOTEST, // the test window is never shown, but must paint for the screenshot
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

async function runAutotest() {
  const { folder, query, mode = 'starts', out } = AUTOTEST;
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  win.setSize(1280, 820);
  for (const f of [...(AUTOTEST.recent || [])].reverse()) rememberFolder(f);
  rememberFolder(folder);
  await openFolder(folder);
  const picture = AUTOTEST.picture && `data:image/${path.extname(AUTOTEST.picture).slice(1).replace('jpg', 'jpeg')};base64,${fs.readFileSync(AUTOTEST.picture).toString('base64')}`;
  const result = picture
    ? await win.webContents.executeJavaScript(`window.__autotestPicture(${JSON.stringify(picture)})`)
    : await win.webContents.executeJavaScript(`window.__autotest(${JSON.stringify(query)}, ${JSON.stringify(mode)}, ${JSON.stringify({ day: AUTOTEST.day, month: AUTOTEST.month })})`);
  console.log(`AUTOTEST ${JSON.stringify(result)}`);
  const dom = await win.webContents.executeJavaScript(
    `({ textMatch: typeof TextMatch, doc: document.getElementById('docName').textContent, marks: document.querySelectorAll('#doc mark').length, current: [...document.querySelectorAll('#doc mark.cur')].map((m) => m.textContent).join('|'), rows: document.querySelectorAll('#results li').length })`
  );
  console.log(`AUTOTEST-DOM ${JSON.stringify(dom)}`);
  if (AUTOTEST.js) console.log(`AUTOTEST-JS ${JSON.stringify(await win.webContents.executeJavaScript(AUTOTEST.js))}`); // e.g. open a menu before the screenshot
  await new Promise((r) => setTimeout(r, 300));
  const image = await win.webContents.capturePage();
  fs.writeFileSync(out, image.toPNG());
  app.exit(0);
}

app.whenReady().then(async () => {
  const { theme } = readSettings();
  if (theme === 'light' || theme === 'dark') nativeTheme.themeSource = theme; // otherwise follow Windows / macOS
  Menu.setApplicationMenu(
    process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null
  );
  registerIpc();
  startUpdates();
  createWindow();

  if (AUTOTEST) return runAutotest().catch((e) => {
    console.error(e);
    app.exit(1);
  });

  // Copy a word in any program (Ctrl+C), then press the hotkey to search it here.
  globalShortcut.register(HOTKEY, () => {
    const text = clipboard.readText().trim().split(/\r?\n/)[0].slice(0, 80);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (text) send('search-text', text);
  });

  win.webContents.once('did-finish-load', () => {
    const { folder } = readSettings();
    if (folder && fs.existsSync(folder)) openFolder(folder).catch(() => {});
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  stopWatching();
});

// An unexpected error shows in the window's progress bar instead of a pop-up, and the app keeps running.
process.on('uncaughtException', (err) => {
  console.error(err);
  send('app-error', String((err && err.message) || err));
});
app.on('window-all-closed', () => app.quit());
