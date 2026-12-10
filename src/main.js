const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, globalShortcut, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const mammoth = require('mammoth');
const { FolderIndex } = require('./indexer');

// MURLI_AUTOTEST runs the app against a folder, searches, opens the first result,
// saves a screenshot and quits. Used to check the app without clicking through it.
const AUTOTEST = process.env.MURLI_AUTOTEST ? JSON.parse(process.env.MURLI_AUTOTEST) : null;
if (AUTOTEST) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'murli-search-test-')));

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

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// Every long step reports to the one progress bar in the window.
function progress(task, done, total) {
  send('progress', { task, done, total });
}

async function reindex() {
  if (!index) return null;
  const stats = await index.refresh(({ done, total }) => progress('index', done, total));
  progress('index', 1, 1);
  send('index-ready', stats);
  return stats;
}

function watchFolder(root) {
  if (watcher) watcher.close();
  watcher = null;
  try {
    // Recursive watching works on Windows and macOS. New or changed files are picked up automatically.
    watcher = fs.watch(root, { recursive: true }, (_event, file) => {
      if (!file || !/\.docx?$/i.test(file) || path.basename(file).startsWith('~$')) return;
      clearTimeout(watchTimer);
      watchTimer = setTimeout(() => reindex().catch(() => {}), 2500);
    });
  } catch {
    // Watching is a convenience; the Refresh action still works without it.
  }
}

async function openFolder(root) {
  index = new FolderIndex(root, path.join(app.getPath('userData'), 'cache'));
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

function registerIpc() {
  ipcMain.handle('get-state', () => ({
    root: index ? index.root : null,
    stats: index ? index.stats() : null,
    hotkey: HOTKEY.replace('CommandOrControl', process.platform === 'darwin' ? 'Cmd' : 'Ctrl'),
    platform: process.platform,
  }));

  ipcMain.handle('pick-folder', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths[0]) return null;
    writeSettings({ folder: res.filePaths[0] });
    return openFolder(res.filePaths[0]);
  });

  ipcMain.handle('refresh', () => reindex());

  ipcMain.handle('search', (_e, query, opts) => (index ? index.search(query, opts) : { files: 0, matches: 0, results: [] }));

  ipcMain.handle('open-doc', async (_e, rel) => {
    const full = resolveDoc(rel);
    const { value } = await mammoth.convertToHtml({ path: full });
    const doc = index.get(rel);
    return { rel, name: path.basename(rel), date: doc && doc.date, lang: doc && doc.lang, html: value, sameDate: index.sameDate(rel) };
  });

  ipcMain.handle('open-in-word', async (_e, rel, query) => {
    const full = resolveDoc(rel);
    if (process.platform === 'win32' && (await openInWordWindows(full, query))) return { highlighted: true };
    // macOS, or Word missing: open with the default app and put the word on the clipboard for ⌘F / Ctrl+F.
    if (query) clipboard.writeText(query);
    const err = await shell.openPath(full);
    return { highlighted: false, error: err || null };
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
    title: 'Murli Search',
    backgroundColor: '#ffffff',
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
  await openFolder(folder);
  const result = await win.webContents.executeJavaScript(`window.__autotest(${JSON.stringify(query)}, ${JSON.stringify(mode)})`);
  console.log(`AUTOTEST ${JSON.stringify(result)}`);
  const dom = await win.webContents.executeJavaScript(
    `({ textMatch: typeof TextMatch, doc: document.getElementById('docName').textContent, marks: document.querySelectorAll('#doc mark').length, current: [...document.querySelectorAll('#doc mark.cur')].map((m) => m.textContent).join('|'), rows: document.querySelectorAll('#results li').length })`
  );
  console.log(`AUTOTEST-DOM ${JSON.stringify(dom)}`);
  await new Promise((r) => setTimeout(r, 300));
  const image = await win.webContents.capturePage();
  fs.writeFileSync(out, image.toPNG());
  app.exit(0);
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(
    process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null
  );
  registerIpc();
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

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
