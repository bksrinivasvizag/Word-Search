/* global TextMatch, murli */
'use strict';

const $ = (id) => document.getElementById(id);
const LANG_NAMES = { te: 'Telugu', hi: 'Hindi', en: 'English', other: 'Other' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PAGE = 300;
const nf = new Intl.NumberFormat('en-IN');

const state = {
  root: null,
  stats: null,
  platform: '',
  mode: 'starts',
  query: '',
  passage: '', // the text read from a picture, while searching by picture
  results: [],
  close: true, // by picture: false when no file really has the text
  shown: 0,
  selRel: null,
  doc: null, // { rel, name, date, lang, html, sameDate }
  marks: [], // marks[i] = <mark> elements of match i
  cur: 0,
  searchSeq: 0,
};

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${+d} ${MONTHS[+m - 1]} ${y}`;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/* ---------- The one progress bar ---------- */
// Every operation shows here: reading the folder, searching, opening a file, opening in Word.
const progress = (() => {
  const bar = $('progress');
  const fill = bar.querySelector('.bar');
  const label = $('progressLabel');
  const running = new Map(); // task -> label
  let fadeTimer = null;

  function paint() {
    clearTimeout(fadeTimer);
    bar.classList.remove('error');
    label.classList.remove('error', 'fade');
    if (running.size === 0) {
      bar.classList.remove('active', 'indeterminate');
      label.classList.add('fade');
      return;
    }
    const [task, info] = [...running.entries()].pop();
    bar.classList.add('active');
    if (info.total > 0) {
      bar.classList.remove('indeterminate');
      fill.style.width = `${Math.round((info.done / info.total) * 100)}%`;
    } else {
      bar.classList.add('indeterminate');
      fill.style.width = '';
    }
    label.textContent = info.text;
    bar.setAttribute('aria-valuetext', info.text);
    bar.dataset.task = task;
  }

  function flash(text, isError) {
    label.textContent = text;
    label.classList.remove('fade');
    label.classList.toggle('error', !!isError);
    if (isError) {
      bar.classList.add('active', 'error');
      bar.classList.remove('indeterminate');
    }
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      label.classList.add('fade');
      if (running.size === 0) bar.classList.remove('active', 'error');
    }, isError ? 6000 : 2500);
  }

  return {
    start(task, text, done = 0, total = 0) {
      running.set(task, { text, done, total });
      paint();
    },
    // Moves the bar of a task that is running; a late report of a finished one is ignored.
    update(task, done, total) {
      if (running.has(task)) this.start(task, running.get(task).text, done, total);
    },
    end(task, doneText) {
      running.delete(task);
      paint();
      if (running.size === 0 && doneText) flash(doneText);
    },
    error(task, text) {
      running.delete(task);
      paint();
      flash(text, true);
    },
    flash,
  };
})();

async function track(task, text, fn, doneText) {
  progress.start(task, text);
  try {
    const out = await fn();
    progress.end(task, typeof doneText === 'function' ? doneText(out) : doneText);
    return out;
  } catch (e) {
    progress.error(task, `${text.replace(/…$/, '')} failed: ${e.message || e}`);
    throw e;
  }
}

murli.onProgress(({ task, done, total }) => {
  if (task === 'picture') return progress.update('picture', done, total);
  if (task !== 'index') return;
  if (total === 0 && done === 0) progress.start('index', 'Checking the folder…');
  else if (done < total) progress.start('index', `Reading files · ${nf.format(done)} of ${nf.format(total)}`, done, total);
  else progress.end('index');
});

/* ---------- Folder and index ---------- */
function showStats(stats) {
  state.stats = stats;
  const footer = $('footer');
  footer.textContent = '';
  if (!stats) return;
  footer.append(`${nf.format(stats.files)} files indexed`);
  const listButton = (cls, text) => {
    const b = el('button', `link ${cls}`, text);
    b.title = 'Show these files';
    b.setAttribute('aria-haspopup', 'true');
    b.addEventListener('click', () => toggleProblems());
    return b;
  };
  if (stats.noText) footer.append(listButton('muted', stats.noText === 1 ? '1 file has no text (pictures only)' : `${nf.format(stats.noText)} files have no text (pictures only)`));
  if (stats.failed) footer.append(listButton('warn', stats.failed === 1 ? "1 file couldn't be read" : `${nf.format(stats.failed)} files couldn't be read`));
  if (!stats.noText && !stats.failed) toggleProblems(false);

  const year = $('year');
  const keep = year.value;
  year.textContent = '';
  year.append(new Option('All years', 'all'));
  for (const y of stats.years) year.append(new Option(y, y));
  year.value = [...year.options].some((o) => o.value === keep) ? keep : 'all';
  renderTypes();
}

/* ---------- Files that couldn't be read, or have no text (the footer's counts) ---------- */
// Click a count to list the files; click a file to open the original, or ⌂ to show it in its folder.
const PROBLEM_ROWS = 300;

async function toggleProblems(open) {
  const panel = $('problemPanel');
  const show = open ?? panel.classList.contains('hidden');
  if (!show) return panel.classList.add('hidden');
  const { failed, noText } = await murli.problemFiles();
  panel.textContent = '';
  const group = (title, rels, note) => {
    if (!rels.length) return;
    panel.append(el('div', 'heading', `${title} · ${nf.format(rels.length)}`));
    if (note) panel.append(el('div', 'note', note));
    for (const rel of rels.slice(0, PROBLEM_ROWS)) {
      const row = el('div', 'recent');
      const open = el('button', 'open');
      open.title = `Open ${rel}`;
      const name = document.createElement('bdi');
      name.textContent = rel;
      open.append(name);
      open.addEventListener('click', async () => {
        const res = await murli.openOriginal(rel).catch((e) => ({ error: e.message || e }));
        if (res.error) progress.error('open', `Couldn't open the file: ${res.error}`);
      });
      const folder = el('button', 'forget', state.platform === 'darwin' ? 'Show in Finder' : 'Show in folder');
      folder.title = 'Show in its folder';
      folder.setAttribute('aria-label', `Show ${rel} in its folder`);
      folder.addEventListener('click', () => murli.showInFolder(rel));
      row.append(open, folder);
      panel.append(row);
    }
    if (rels.length > PROBLEM_ROWS) panel.append(el('div', 'note', `and ${nf.format(rels.length - PROBLEM_ROWS)} more`));
  };
  group("Couldn't be read", failed, 'Damaged, password-protected, or not really this file type.');
  group('No text (pictures only)', noText, 'Scans or pages made of pictures: there is no text to search.');
  panel.classList.remove('hidden');
}

/* ---------- File types ---------- */
// Which document types are searched: .docx, .doc, .rtf, .odt, .txt, .pdf. Changing them re-reads the folder.
let typeInfo = { all: [], chosen: [] };

function typesSummary() {
  const { all, chosen } = typeInfo;
  if (!all.length || chosen.length === all.length) return 'All file types';
  return chosen.map((t) => `.${t}`).join(', ');
}

function renderTypes() {
  $('typesBtn').textContent = typesSummary();
  const panel = $('typesPanel');
  panel.textContent = '';
  const counts = (state.stats && state.stats.types) || {};
  for (const t of typeInfo.all) {
    const label = el('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = t.ext;
    box.checked = typeInfo.chosen.includes(t.ext);
    box.addEventListener('change', () => changeTypes(box));
    label.append(box, el('span', null, t.label));
    if (box.checked && state.root) label.append(el('span', 'count', nf.format(counts[t.ext] || 0)));
    panel.append(label);
  }
}

async function changeTypes(box) {
  const chosen = [...$('typesPanel').querySelectorAll('input:checked')].map((b) => b.value);
  if (!chosen.length) {
    box.checked = true;
    return progress.flash('Keep at least one file type');
  }
  typeInfo.chosen = chosen;
  renderTypes();
  try {
    await murli.setTypes(chosen);
  } catch (e) {
    progress.error('index', `Couldn't read the folder: ${e.message || e}`);
  }
}

function toggleTypes(open) {
  const panel = $('typesPanel');
  const show = open ?? panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !show);
  $('typesBtn').setAttribute('aria-expanded', String(show));
}

/* ---------- Version and updates ---------- */
// The version button in the header: the option to update automatically, and what is happening now.
let updateState = { canUpdate: false, version: '' };

function renderUpdates(state = updateState) {
  updateState = state;
  const { canUpdate, version, auto, status, next, percent } = state;
  const ready = status === 'ready';
  $('versionBtn').textContent = ready ? 'Update ready' : `v${version}`;
  $('versionBtn').classList.toggle('ready', ready);

  const panel = $('versionPanel');
  const focused = panel.contains(document.activeElement) && document.activeElement.dataset.key;
  panel.textContent = '';
  const line = el('div', 'line');
  line.append('Word Search ', el('b', null, version));
  const button = (text, action, primary) => {
    const b = el('button', primary ? 'primary' : null, text);
    b.dataset.key = action;
    b.addEventListener('click', () => murli.updateAction(action));
    return b;
  };
  const note = (text, warn) => el('div', `note${warn ? ' warn' : ''}`, text);
  panel.append(line);
  if (!canUpdate) {
    panel.append(note('New versions are on the releases page.'), button('Open the releases page', 'releases'));
  } else {
    const check = button('Check for updates', 'check');
    if (status === 'checking') panel.append(note('Checking for updates…'));
    else if (status === 'latest') panel.append(note('This is the newest version.'), check);
    else if (status === 'available') panel.append(note(`Version ${next} is available.`), button('Download and install', 'download', true));
    else if (status === 'downloading') panel.append(note(`Downloading version ${next} · ${percent}%`));
    else if (ready) panel.append(note(`Version ${next} is downloaded. It is installed when you close Word Search.`), button('Restart now', 'restart', true));
    else if (status === 'error') panel.append(note("Couldn't get the update. Check the internet connection and try again.", true), check);
    else panel.append(check);
    const label = el('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = auto;
    box.dataset.key = 'auto';
    box.addEventListener('change', () => murli.updateAction('auto', box.checked));
    label.append(box, el('span', null, 'Update automatically'));
    panel.append(label);
  }
  if (focused) panel.querySelector(`[data-key="${focused}"]`)?.focus();
}

function toggleVersion(open) {
  const show = open ?? $('versionPanel').classList.contains('hidden');
  $('versionPanel').classList.toggle('hidden', !show);
  $('versionBtn').setAttribute('aria-expanded', String(show));
}

murli.onUpdateState(renderUpdates);
$('versionBtn').addEventListener('click', () => toggleVersion());

/* ---------- Recent folders (the folder button's drop-down) ---------- */
async function renderFolders() {
  const panel = $('folderPanel');
  panel.textContent = '';
  let list = [];
  try {
    list = await murli.recentFolders();
  } catch {
    // no list: only "Choose another folder"
  }
  if (list.length) panel.append(el('div', 'heading', 'Recent folders'));
  for (const root of list) {
    const row = el('div', 'recent' + (root === state.root ? ' current' : ''));
    const open = el('button', 'open');
    open.setAttribute('role', 'menuitem');
    open.title = root;
    const name = document.createElement('bdi');
    name.textContent = root;
    open.append(name);
    open.addEventListener('click', () => useFolder(root));
    const forget = el('button', 'forget', '\u00d7');
    forget.title = 'Remove from this list';
    forget.setAttribute('aria-label', `Remove ${root} from this list`);
    forget.addEventListener('click', async (e) => {
      e.stopPropagation();
      await murli.forgetFolder(root);
      renderFolders();
    });
    row.append(open, forget);
    panel.append(row);
  }
  const choose = el('button', 'choose', 'Choose another folder\u2026');
  choose.setAttribute('role', 'menuitem');
  choose.addEventListener('click', () => {
    toggleFolders(false);
    pickFolder();
  });
  panel.append(choose);
}

async function toggleFolders(open) {
  const panel = $('folderPanel');
  const show = open ?? panel.classList.contains('hidden');
  if (show) await renderFolders();
  panel.classList.toggle('hidden', !show);
  $('folderBtn').setAttribute('aria-expanded', String(show));
  if (show) {
    const first = panel.querySelector('button');
    if (first) first.focus();
  }
}

async function useFolder(root) {
  toggleFolders(false);
  if (root === state.root) return;
  try {
    await murli.useFolder(root);
  } catch (e) {
    progress.error('index', String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  }
}

function showFolder(root) {
  state.root = root;
  $('folderBtn').textContent = root || 'Choose folder';
  $('folderBtn').classList.toggle('has-root', !!root);
  $('folderBtn').title = root ? `${root}\nClick for recent folders` : 'Choose folder';
  $('empty').querySelector('.empty-title').textContent = root ? 'Search a word to see the files that contain it' : 'Choose a folder of documents';
  $('empty').querySelector('.muted').textContent = root
    ? 'Click a file in the list to open it here with every match highlighted.'
    : 'Every document in it and its subfolders is read once. After that, searches are instant.';
  $('emptyFolderBtn').classList.toggle('hidden', !!root);
}

murli.onFolder(({ root }) => showFolder(root));
murli.onIndexReady((stats) => {
  showStats(stats);
  if (state.query || state.passage || dateChosen()) runSearch();
  progress.flash(`${nf.format(stats.files)} files ready`);
});

async function pickFolder() {
  try {
    await murli.pickFolder();
  } catch (e) {
    progress.error('index', `Couldn't open the folder: ${e.message || e}`);
  }
}

/* ---------- Date: one day and month in every year ---------- */
// "18 January" lists or searches the 18 January files of all years; the year box narrows it to one year.
function fillDateBoxes() {
  for (let d = 1; d <= 31; d++) $('day').append(new Option(String(d), String(d)));
  MONTH_NAMES.forEach((name, i) => $('month').append(new Option(name, String(i + 1))));
}

const dateChosen = () => $('day').value !== 'all' || $('month').value !== 'all';

function dateText() {
  const day = $('day').value;
  const month = $('month').value;
  const year = $('year').value;
  const dm = [day === 'all' ? 'every day of' : day, month === 'all' ? 'every month' : MONTH_NAMES[+month - 1]].join(' ');
  return year === 'all' ? `${dm}, all years` : `${dm} ${year}`;
}

function showDateFilter() {
  $('dateFilter').classList.toggle('on', dateChosen());
  $('clearDate').classList.toggle('hidden', !dateChosen());
}

function setDate(day, month) {
  $('day').value = day;
  $('month').value = month;
  runSearch();
}

/* ---------- Search ---------- */
let searchTimer = null;

function searchSoon() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 220);
}

async function runSearch() {
  clearTimeout(searchTimer);
  const query = $('query').value.trim();
  const passage = pictureOpen() ? $('pictureText').value.trim() : '';
  const cleared = !query && !passage && !!(state.query || state.passage);
  state.query = query;
  state.passage = passage;
  const seq = ++state.searchSeq;
  showDateFilter();
  if (cleared) closeDoc(); // the word was cleared: the file it opened goes too
  if (!query && !passage && (pictureOpen() || !dateChosen())) {
    state.results = [];
    renderResults();
    return;
  }
  const filters = { lang: $('lang').value, year: $('year').value, day: $('day').value, month: $('month').value };
  const res = passage
    ? await track('search', 'Searching…', () => murli.searchPassage(passage, filters))
    : await track('search', query ? 'Searching…' : 'Listing files…', () => murli.search(query, { ...filters, mode: state.mode, sort: $('sort').value }));
  if (seq !== state.searchSeq) return;
  state.results = res.results;
  state.close = res.close;
  state.totalMatches = res.matches;
  renderResults();
  // A file that isn't in the new list (another word, or another filter) is closed.
  if (state.doc && !state.results.some((r) => r.rel === state.doc.rel)) closeDoc();
  if (state.doc) renderDoc();
}

const fileCount = (n) => (n === 1 ? '1 file' : `${nf.format(n)} files`);

function renderResults() {
  const list = $('results');
  list.textContent = '';
  state.shown = 0;
  const summary = $('summary');
  summary.textContent = '';
  $('sort').classList.toggle('hidden', !!state.passage); // by picture, the closest file is always first
  if (state.passage) {
    const n = state.results.length;
    if (n && state.close) summary.append(el('b', null, fileCount(n)), ' · the closest first');
    else summary.append(el('b', null, 'No file has this text'), n ? ' · the nearest ones:' : '');
  } else if (state.query) {
    summary.append(el('b', null, fileCount(state.results.length)), ` · ${nf.format(state.totalMatches || 0)} matches`);
  } else if (dateChosen()) {
    summary.append(el('b', null, fileCount(state.results.length)), ` · ${dateText()}`);
  }
  appendResults();
}

function appendResults() {
  const list = $('results');
  list.querySelector('.more')?.remove();
  const end = Math.min(state.results.length, state.shown + PAGE);
  for (let i = state.shown; i < end; i++) list.append(resultItem(state.results[i]));
  state.shown = end;
  if (state.shown < state.results.length) {
    const more = el('li', 'more', `Show more (${nf.format(state.results.length - state.shown)} left)`);
    more.tabIndex = 0;
    more.addEventListener('click', appendResults);
    list.append(more);
  }
}

function resultItem(r) {
  const li = el('li');
  li.tabIndex = 0;
  li.dataset.rel = r.rel;
  if (r.rel === state.selRel) li.classList.add('sel');

  const head = el('div', 'r-head');
  const mixed = state.stats && Object.keys(state.stats.types || {}).length > 1;
  const meta = [LANG_NAMES[r.lang], mixed ? r.ext.toUpperCase() : ''].filter(Boolean).join(' · ');
  head.append(el('span', 'r-date', r.date ? fmtDate(r.date) : r.name));
  if (state.passage) {
    const share = el('span', 'r-count', `${Math.floor(r.score * 100)}%`);
    share.title = "How much of the image's text is in this file";
    head.append(share);
  } else if (state.query) head.append(el('span', 'r-count', String(r.count)));
  head.append(el('span', 'r-lang', meta));
  li.append(head);
  if (r.date) li.append(el('div', 'r-name', r.rel));
  if (r.snippet) {
    const snip = el('div', 'r-snip');
    // Each paragraph on its own, as in the file.
    let para = snip.appendChild(el('div'));
    for (const [text, marked] of [[r.snippet.before], [r.snippet.match, true], [r.snippet.after]]) {
      text.split('\n').forEach((part, i) => {
        if (i) para = snip.appendChild(el('div'));
        if (part) para.append(marked ? el('mark', null, part) : part);
      });
    }
    li.append(snip);
  }
  li.addEventListener('click', () => openDoc(r.rel));
  li.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    murli.resultMenu(r.rel).catch((err) => progress.error('open', `Couldn't open the file: ${err.message || err}`));
  });
  li.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') openDoc(r.rel);
    if (e.key === 'ArrowDown') li.nextElementSibling?.focus();
    if (e.key === 'ArrowUp') li.previousElementSibling?.focus();
  });
  return li;
}

/* ---------- Document block ---------- */
async function openDoc(rel) {
  imageView.toggle(false);
  state.selRel = rel;
  for (const li of $('results').children) li.classList.toggle('sel', li.dataset.rel === rel);
  const doc = await track('open', 'Opening file…', () => murli.openDoc(rel));
  if (state.selRel !== rel) return;
  state.doc = doc;
  renderDoc();
}

function closeDoc() {
  state.doc = null;
  state.selRel = null;
  state.marks = [];
  for (const li of $('results').children) li.classList.remove('sel');
  $('docBar').classList.add('hidden');
  $('docActions').classList.add('hidden');
  $('doc').textContent = '';
  printedLines.show(false);
  $('empty').classList.remove('hidden');
  selBtn.classList.add('hidden');
}

function renderDoc() {
  const d = state.doc;
  $('empty').classList.add('hidden');
  $('docBar').classList.remove('hidden');
  $('docActions').classList.remove('hidden');
  $('docName').textContent = d.name;
  $('docDate').textContent = [fmtDate(d.date), LANG_NAMES[d.lang]].filter(Boolean).join(' · ');

  const same = $('sameDate');
  same.textContent = '';
  for (const s of d.sameDate) {
    const b = el('button', null, `${LANG_NAMES[s.lang] || s.lang}, same date`);
    b.title = s.rel;
    b.addEventListener('click', () => openDoc(s.rel));
    same.append(b);
  }

  // "18 Jan, every year": the files of this day and month in all years.
  const every = $('everyYearBtn');
  const [, m, day] = (d.date || '').split('-');
  const applied = d.date && $('day').value === String(+day) && $('month').value === String(+m) && $('year').value === 'all';
  every.classList.toggle('hidden', !d.date || applied);
  if (d.date) every.textContent = `${+day} ${MONTHS[+m - 1]}, every year`;

  const body = $('doc');
  body.innerHTML = d.html; // produced by mammoth from the user's own .docx; text is escaped
  body.classList.toggle('passage', !!state.passage);
  state.marks = highlight(body, state.passage ? passageRanges(state.passage) : wordRanges(state.query, state.mode, d.ext === 'pdf'));
  $('wordBtn').textContent = d.ext === 'pdf' ? 'Open PDF' : 'Open in Word';
  printedLines.show(d.printedLines);
  state.cur = 0;
  showCurrent(true);
}

// Files made from printed pages, one paragraph per printed line (hasPrintedLines in readers.js). No line
// is broken in two: the text gets the size at which the widest line fits the block, up to the usual
// size. A- and A+ change it from there, separately from other files; larger text can be scrolled sideways.
const printedLines = (() => {
  const box = $('doc');
  const SMALLEST = 12;
  let widest = 0; // the widest line, in letter heights (em); 0 while the file is an ordinary one
  let zoomed = parseFloat(localStorage.getItem('linesZoom')) || 1;

  function fit() {
    if (!widest) return;
    const pad = parseFloat(getComputedStyle(box).paddingLeft) * 2;
    const room = Math.floor((box.clientWidth - pad) / widest * 10) / 10;
    const usual = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--doc-size'));
    box.style.fontSize = `${Math.max(SMALLEST, Math.min(usual, room) * zoomed)}px`;
  }

  function show(on) {
    widest = 0;
    box.classList.toggle('lines', !!on);
    box.style.fontSize = '';
    box.style.removeProperty('--line-width');
    if (!on) return;
    const size = parseFloat(getComputedStyle(box).fontSize);
    const rows = [...box.querySelectorAll(':scope > p')].map((p) => {
      const indent = Number((p.className.match(/\bin(\d+)\b/) || [])[1]) || 0;
      return { p, indent, width: p.getBoundingClientRect().width / size };
    });
    if (!rows.length) return;
    // A line that reaches the right edge goes on in the next one; a shorter one ends its paragraph.
    const sorted = rows.map((r) => r.width + r.indent).sort((a, b) => a - b);
    const usual = sorted[Math.floor(sorted.length * 0.75)];
    for (const { p, indent, width } of rows) {
      const tabs = (p.textContent.match(/\t/g) || []).length;
      if (indent) p.style.paddingLeft = `${indent}em`;
      if (tabs >= 2) p.classList.add('spread'); // date, title … spread over the line with tabs
      else if (width + indent >= usual * 0.9 && !p.classList.contains('center')) p.classList.add('full');
      else p.classList.add('end');
    }
    widest = sorted[sorted.length - 1] * 1.005;
    box.style.setProperty('--line-width', `${widest}em`);
    fit();
  }

  function zoom(delta) {
    if (!widest) return false;
    zoomed = Math.min(2.5, Math.max(0.6, Math.round((zoomed + Math.sign(delta) * 0.1) * 10) / 10));
    localStorage.setItem('linesZoom', zoomed);
    fit();
    return true;
  }

  new ResizeObserver(fit).observe(box);
  return { show, zoom };
})();

// What to highlight: functions from normalized text to [start, end] ranges, or null for nothing.
function wordRanges(query, mode, loose) {
  const regex = TextMatch.buildRegex(query, mode, loose);
  if (!regex) return null;
  return (norm) => {
    const out = [];
    TextMatch.forEachMatch(norm, regex, (s, e) => {
      out.push([s, e]);
    });
    return out;
  };
}

function passageRanges(text) {
  const passage = TextMatch.buildPassage(text);
  if (!passage) return null;
  return (norm) => {
    const at = passage.find(norm);
    return at && at.score >= 0.35 ? [[at.start, at.end]] : [];
  };
}

// Wraps every match in <mark>. A match may cross formatting (part of a word in bold),
// so it can span several text nodes; marks[i] lists all pieces of match i.
function highlight(container, findRanges) {
  if (!findRanges) return [];
  const nodes = [];
  let combined = '';
  let prevBlock = null;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.nodeValue) continue;
    const block = node.parentElement.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,pre,div');
    if (nodes.length && block !== prevBlock) combined += '\n'; // keep paragraphs apart
    nodes.push({ node, start: combined.length });
    combined += node.nodeValue;
    prevBlock = block;
  }

  const { text: norm, map } = TextMatch.normalizeWithMap(combined);
  const ranges = findRanges(norm).map(([s, e]) => {
    const last = map[e - 1];
    return [map[s], last + (combined.codePointAt(last) > 0xffff ? 2 : 1)];
  });

  const marks = ranges.map(() => []);
  let first = 0;
  for (const { node, start } of nodes) {
    const end = start + node.nodeValue.length;
    while (first < ranges.length && ranges[first][1] <= start) first++;
    const pieces = [];
    for (let k = first; k < ranges.length && ranges[k][0] < end; k++) {
      pieces.push([Math.max(ranges[k][0], start) - start, Math.min(ranges[k][1], end) - start, k]);
    }
    // Split from the end so earlier offsets stay valid.
    for (let p = pieces.length - 1; p >= 0; p--) {
      const [a, b, k] = pieces[p];
      node.splitText(b);
      const mid = node.splitText(a);
      const mark = document.createElement('mark');
      mid.parentNode.replaceChild(mark, mid);
      mark.append(mid);
      marks[k].push(mark);
    }
  }
  return marks;
}

function showCurrent(scroll) {
  const n = state.marks.length;
  $('matchPos').textContent = state.query || state.passage ? (n ? `${state.cur + 1} of ${n}` : 'No matches') : '';
  document.querySelectorAll('mark.cur').forEach((m) => m.classList.remove('cur'));
  if (!n) {
    $('doc').scrollTop = 0;
    return;
  }
  const pieces = state.marks[state.cur];
  pieces.forEach((m) => m.classList.add('cur'));
  if (scroll) pieces[0].scrollIntoView({ block: 'center', behavior: 'instant' });
}

function step(delta) {
  const n = state.marks.length;
  if (!n) return;
  state.cur = (state.cur + delta + n) % n;
  showCurrent(true);
}

function zoom(delta) {
  if (delta && printedLines.zoom(delta)) return;
  const size = Math.min(32, Math.max(13, (parseInt(localStorage.getItem('docSize'), 10) || 18) + delta));
  localStorage.setItem('docSize', size);
  document.documentElement.style.setProperty('--doc-size', `${size}px`);
}

// What Word or a PDF viewer should look for. Their search takes one short phrase, so for a passage it
// is the start of its longest unbroken piece, in the file's own words.
function textToFind() {
  if (!state.passage) return state.query;
  const pieces = (state.marks[0] || []).map((m) => m.textContent.trim());
  const longest = pieces.reduce((a, b) => (b.length > a.length ? b : a), '');
  return longest.length > 100 ? longest.slice(0, 100).replace(/\s+\S*$/, '') : longest;
}

async function openInWord() {
  if (!state.doc) return;
  const pdf = state.doc.ext === 'pdf';
  const find = textToFind();
  const res = await track('word', pdf ? 'Opening the PDF…' : 'Opening in Word…', () => murli.openInWord(state.doc.rel, find));
  if (res.error) progress.error('word', `Couldn't open the file: ${res.error}`);
  else if (res.highlighted) progress.flash(find ? `Opened in Word with the ${state.passage ? 'text' : 'word'} highlighted` : 'Opened in Word');
  else if (find) progress.flash(`Opened. Press ${state.platform === 'darwin' ? '⌘F' : 'Ctrl+F'} and paste to find the word.`);
}

async function copyParagraph() {
  if (!state.doc) return;
  const selected = window.getSelection().toString().trim();
  const mark = state.marks[state.cur]?.[0];
  const block = mark?.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote');
  const text = selected || block?.textContent.trim();
  if (!text) return progress.flash('Select some text or search a word first');
  const source = [fmtDate(state.doc.date), state.doc.name].filter(Boolean).join(' · ');
  await murli.copyText(`${text}\n— ${source}`);
  progress.flash('Paragraph copied with its date');
}

/* ---------- Search a word selected in the document ---------- */
const selBtn = $('selSearch');
let selText = '';

$('doc').addEventListener('mouseup', () => {
  setTimeout(() => {
    const sel = window.getSelection();
    const text = sel.toString().trim();
    if (!text || text.length > 60 || /\n/.test(text) || !sel.rangeCount) return selBtn.classList.add('hidden');
    selText = text;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    selBtn.textContent = `Search “${text}”`;
    selBtn.classList.remove('hidden');
    const w = selBtn.offsetWidth;
    selBtn.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
    selBtn.style.top = `${r.top > 50 ? r.top - 36 : r.bottom + 8}px`;
  }, 0);
});
document.addEventListener('mousedown', (e) => {
  if (e.target !== selBtn) selBtn.classList.add('hidden');
});
$('doc').addEventListener('scroll', () => selBtn.classList.add('hidden'));
selBtn.addEventListener('click', () => {
  selBtn.classList.add('hidden');
  searchFor(selText);
});

function searchFor(text) {
  showPicture(null);
  $('query').value = text;
  $('query').focus();
  runSearch();
}

murli.onSearchText(searchFor);
murli.onAppError((message) => progress.error('app', `Something went wrong: ${message}`));

/* ---------- Search by image ---------- */
// A picture of some text (a screenshot, a photo of a page) is opened, pasted or dropped. Its text is
// read on this computer (src/ocr.js) into a box where it can be corrected, and the list shows the files
// that contain it. Typing a word goes back to the normal search.
const MAX_SIDE = 4000; // larger photos are made smaller: they are slower to read, not clearer
let pictureSeq = 0;

const pictureOpen = () => !$('pictureCard').classList.contains('hidden');

function showPicture(picture) {
  pictureSeq++; // a picture still being read is no longer wanted
  progress.end('picture');
  $('pictureCard').classList.toggle('hidden', !picture);
  document.querySelector('.modes').classList.toggle('hidden', !!picture); // exact, starts, contains: for words
  $('pictureText').value = '';
  $('pictureInfo').textContent = '';
  $('pictureInfo').classList.remove('warn');
  if (picture) $('pictureThumb').src = picture.thumb;
  else $('pictureThumb').removeAttribute('src');
  imageView.set(picture ? picture.full : null);
}

// The magnifier: the image large in the right block, beside the text read from it, so the two can be
// compared and the text corrected. It covers the open document until it is closed or a file is opened.
const imageView = (() => {
  const box = $('imageScroll');
  let canvas = null; // the image as it was read: upright
  let scale = 1;
  let fitted = true; // as wide as the block, also when the block changes size

  const isOpen = () => !$('imageView').classList.contains('hidden');

  // (x, y): the point of the block that stays where it is; its middle if not given.
  function resize(to, x = box.clientWidth / 2, y = box.clientHeight / 2) {
    if (!canvas) return;
    const next = Math.min(8, Math.max(0.1, to));
    const grow = next / scale;
    const [left, top] = [(box.scrollLeft + x) * grow - x, (box.scrollTop + y) * grow - y];
    scale = next;
    canvas.style.width = `${canvas.width * scale}px`;
    box.scrollTo(left, top);
    $('imageSize').textContent = `${Math.round(scale * 100)}%`;
  }

  function fit() {
    fitted = true;
    const pad = parseFloat(getComputedStyle(box).paddingLeft) * 2 + 2; // and the image's border
    if (canvas && box.clientWidth > pad) resize((box.clientWidth - pad) / canvas.width);
  }

  function zoom(by, x, y) {
    fitted = false;
    resize(scale * by, x, y);
  }

  function toggle(open = !isOpen()) {
    const show = open && !!canvas;
    if (show === isOpen()) return;
    $('imageView').classList.toggle('hidden', !show);
    $('pictureCard').classList.toggle('comparing', show);
    $('pictureZoom').setAttribute('aria-pressed', String(show));
    if (!show) return;
    fit();
    box.scrollTo(0, 0);
    $('pictureText').focus(); // ready to correct
  }

  function set(image) {
    toggle(false);
    canvas = image;
    box.replaceChildren(...(image ? [image] : []));
  }

  new ResizeObserver(() => {
    if (isOpen() && fitted) fit();
  }).observe(box);
  box.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return; // the plain wheel scrolls
      e.preventDefault();
      const r = box.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
    },
    { passive: false }
  );
  box.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target !== canvas) return; // not on a scroll bar
    e.preventDefault();
    const move = (ev) => box.scrollBy(-ev.movementX, -ev.movementY);
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  $('imageSmaller').addEventListener('click', () => zoom(1 / 1.25));
  $('imageLarger').addEventListener('click', () => zoom(1.25));
  $('imageFit').addEventListener('click', fit);
  $('imageClose').addEventListener('click', () => toggle(false));
  $('pictureZoom').addEventListener('click', () => toggle());
  $('pictureThumb').addEventListener('click', () => toggle());
  return { set, toggle };
})();

// Any picture Chromium can show, turned upright, as PNG for the reader, plus a small one for the card.
async function decodePicture(blob) {
  const bitmap = await createImageBitmap(blob);
  const draw = (scale) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff'; // behind a transparent picture
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  };
  const full = draw(Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height)));
  const png = await new Promise((resolve) => full.toBlob(resolve, 'image/png'));
  const thumb = draw(Math.min(1, 240 / bitmap.width)).toDataURL('image/png');
  bitmap.close();
  return { png: new Uint8Array(await png.arrayBuffer()), thumb, full };
}

async function searchPicture(blob) {
  if (!state.root) return progress.flash('Choose a folder first');
  let picture;
  try {
    picture = await decodePicture(blob);
  } catch {
    return progress.error('picture', "Couldn't open this image. PNG, JPG, WebP, BMP, GIF and AVIF work.");
  }
  $('query').value = '';
  showPicture(picture);
  const seq = pictureSeq;
  runSearch(); // clears the list of the search before
  $('pictureInfo').textContent = 'Reading the image…';
  progress.start('picture', 'Reading the image…');
  let read;
  try {
    read = await murli.readPicture(picture.png);
  } catch (e) {
    if (seq !== pictureSeq) return;
    showPicture(null);
    return progress.error('picture', `Couldn't read the image: ${String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`);
  }
  if (seq !== pictureSeq) return;
  progress.end('picture');
  $('pictureText').value = read.text;
  $('pictureText').setSelectionRange(0, 0); // the magnifier puts the cursor here: start at the first line
  $('pictureInfo').classList.toggle('warn', !read.sure);
  if (!read.text) $('pictureInfo').textContent = 'No Telugu, Hindi or English text found in this image. You can type it below.';
  else if (!read.sure) $('pictureInfo').textContent = 'This image is hard to read. Check the text below.';
  else $('pictureInfo').textContent = `${LANG_NAMES[read.lang]} text from the image. You can correct it below.`;
  await runSearch();
}

const pictureIn = (files) => [...(files || [])].find((f) => f.type.startsWith('image/'));

$('openPictureBtn').addEventListener('click', () => $('pictureFile').click());
$('pictureFile').addEventListener('change', () => {
  const file = $('pictureFile').files[0];
  if (file) searchPicture(file);
  $('pictureFile').value = ''; // so the same picture can be chosen again
});
$('pictureClose').addEventListener('click', () => {
  showPicture(null);
  runSearch();
  $('query').focus();
});
$('pictureText').addEventListener('input', searchSoon);

// The button pastes as Ctrl+V does, so a screenshot, a copied image and an image file copied in
// Explorer all work; but it only takes an image, never text.
let pasteButton = false;
function nothingToPaste() {
  progress.flash('No image to paste. Copy an image or take a screenshot first.');
}

$('pastePictureBtn').addEventListener('click', async () => {
  pasteButton = true;
  await murli.paste();
  setTimeout(() => {
    if (pasteButton) nothingToPaste(); // nothing at all on the clipboard: no paste event came
    pasteButton = false;
  }, 500);
});

document.addEventListener('paste', (e) => {
  const picture = pictureIn(e.clipboardData.files);
  const imageOnly = pasteButton;
  pasteButton = false;
  if (imageOnly && !picture) {
    e.preventDefault();
    return nothingToPaste();
  }
  // Text copied from Word also comes with a picture of it: with Ctrl+V the text is what was meant.
  if (!picture || (!imageOnly && e.clipboardData.getData('text/plain').trim())) return;
  e.preventDefault();
  searchPicture(picture);
});

const dragsFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', (e) => {
  if (!dragsFiles(e)) return;
  e.preventDefault();
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('dropping'); // left the window
});
document.addEventListener('drop', (e) => {
  if (!dragsFiles(e)) return;
  e.preventDefault();
  document.body.classList.remove('dropping');
  const picture = pictureIn(e.dataTransfer.files);
  if (picture) searchPicture(picture);
  else progress.flash('Drop an image (PNG, JPG …) to search the text in it');
});

/* ---------- Resizable split ---------- */
(() => {
  const split = $('split');
  const divider = $('divider');
  const apply = (px) => {
    const max = window.innerWidth - 420;
    const w = Math.max(300, Math.min(max, px));
    split.style.gridTemplateColumns = `${w}px 12px minmax(0, 1fr)`;
    return w;
  };
  const saved = parseInt(localStorage.getItem('leftWidth'), 10);
  if (saved) apply(saved);
  divider.addEventListener('mousedown', (e) => {
    e.preventDefault();
    divider.classList.add('dragging');
    const move = (ev) => localStorage.setItem('leftWidth', apply(ev.clientX - 12)); // 12px: the gap left of the panels
    const up = () => {
      divider.classList.remove('dragging');
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
})();

/* ---------- Wiring ---------- */
$('folderBtn').addEventListener('click', () => (state.root ? toggleFolders() : pickFolder()));

/* ---------- Light / dark theme ---------- */
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
function showThemeButton() {
  const dark = darkQuery.matches;
  $('themeBtn').textContent = dark ? '\u2600' : '\u263e'; // sun in dark mode, moon in light mode
  $('themeBtn').title = dark ? 'Switch to light theme' : 'Switch to dark theme';
  $('themeBtn').setAttribute('aria-label', $('themeBtn').title);
}
darkQuery.addEventListener('change', showThemeButton);
$('themeBtn').addEventListener('click', () => murli.setTheme(darkQuery.matches ? 'light' : 'dark'));
showThemeButton();
$('typesBtn').addEventListener('click', () => toggleTypes());
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('.types-wrap') || e.target.closest('.version-wrap')) toggleTypes(false);
  if (!e.target.closest('.version-wrap')) toggleVersion(false);
  if (!e.target.closest('.folder-wrap')) toggleFolders(false);
  if (!e.target.closest('#problemPanel, #footer')) toggleProblems(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    toggleTypes(false);
    toggleVersion(false);
    toggleFolders(false);
    toggleProblems(false);
    imageView.toggle(false);
  }
});
$('emptyFolderBtn').addEventListener('click', pickFolder);
$('refreshBtn').addEventListener('click', () => {
  if (!state.root) return pickFolder();
  murli.refresh().catch((e) => progress.error('index', `Couldn't read the folder: ${e.message || e}`));
});
$('query').addEventListener('input', () => {
  if (pictureOpen() && $('query').value.trim()) showPicture(null); // a word is typed: back to searching words
  searchSoon();
});
$('query').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runSearch();
});
for (const b of document.querySelectorAll('.modes button')) {
  b.setAttribute('aria-checked', String(b.classList.contains('on')));
  b.addEventListener('click', () => setMode(b.dataset.mode));
}
function setMode(mode) {
  state.mode = mode;
  for (const b of document.querySelectorAll('.modes button')) {
    b.classList.toggle('on', b.dataset.mode === mode);
    b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  }
  localStorage.setItem('mode', mode);
  runSearch();
}
for (const id of ['lang', 'year', 'day', 'month', 'sort']) $(id).addEventListener('change', runSearch);
$('sort').addEventListener('change', () => localStorage.setItem('sort', $('sort').value));
$('clearDate').addEventListener('click', () => setDate('all', 'all'));
$('everyYearBtn').addEventListener('click', () => {
  const [, m, d] = state.doc.date.split('-');
  $('year').value = 'all';
  setDate(String(+d), String(+m));
});
$('prevBtn').addEventListener('click', () => step(-1));
$('nextBtn').addEventListener('click', () => step(1));
$('smallerBtn').addEventListener('click', () => zoom(-2));
$('largerBtn').addEventListener('click', () => zoom(2));
$('wordBtn').addEventListener('click', openInWord);
$('copyBtn').addEventListener('click', copyParagraph);

document.addEventListener('keydown', (e) => {
  const inInput = e.target === $('query');
  if (e.key === 'F3' || (!inInput && e.key === 'Enter' && e.target === $('doc'))) {
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    $('query').focus();
    $('query').select();
  }
});

(async () => {
  zoom(0);
  fillDateBoxes();
  if ([...$('sort').options].some((o) => o.value === localStorage.getItem('sort'))) $('sort').value = localStorage.getItem('sort');
  const saved = localStorage.getItem('mode');
  if (saved && TextMatch.MODES.includes(saved)) {
    state.mode = saved;
    for (const b of document.querySelectorAll('.modes button')) b.classList.toggle('on', b.dataset.mode === saved);
  }
  renderUpdates(await murli.getUpdates());
  typeInfo = await murli.getTypes();
  renderTypes();
  const s = await murli.getState();
  state.platform = s.platform;
  $('query').placeholder = `Type or paste a word  ·  ${s.hotkey} searches copied text from any program`;
  showFolder(s.root);
  showStats(s.stats);
  $('query').focus();
})();

// Used by the automated check (MURLI_AUTOTEST): search, open the first result, report.
window.__autotest = async (query, mode, { day = 'all', month = 'all' } = {}) => {
  $('day').value = String(day);
  $('month').value = String(month);
  setMode(mode);
  $('query').value = query;
  await runSearch();
  for (let i = 0; i < 40 && !state.results.length; i++) await new Promise((r) => setTimeout(r, 50));
  if (state.results[0]) await openDoc(state.results[0].rel);
  await new Promise((r) => setTimeout(r, 400));
  return { files: state.results.length, matches: state.totalMatches, highlighted: state.marks.length };
};

// The same check for a picture (a data: URL): read it, open the closest file, report.
window.__autotestPicture = async (url) => {
  const bytes = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
  await searchPicture(new Blob([bytes], { type: url.slice(5, url.indexOf(';')) }));
  if (state.results[0]) await openDoc(state.results[0].rel);
  await new Promise((r) => setTimeout(r, 400));
  return {
    info: $('pictureInfo').textContent,
    text: $('pictureText').value,
    files: state.results.map((r) => [r.rel, Math.floor(r.score * 100)]),
    close: state.close,
    highlighted: state.marks.map((pieces) => pieces.map((m) => m.textContent).join(' ')),
    find: textToFind(),
  };
};
