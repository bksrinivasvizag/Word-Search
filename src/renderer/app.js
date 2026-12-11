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
  results: [],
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
  if (state.query || dateChosen()) runSearch();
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
  const cleared = !query && !!state.query;
  state.query = query;
  const seq = ++state.searchSeq;
  showDateFilter();
  if (cleared) closeDoc(); // the word was cleared: the file it opened goes too
  if (!query && !dateChosen()) {
    state.results = [];
    renderResults();
    return;
  }
  const opts = { mode: state.mode, lang: $('lang').value, year: $('year').value, day: $('day').value, month: $('month').value, sort: $('sort').value };
  const res = await track('search', query ? 'Searching…' : 'Listing files…', () => murli.search(query, opts));
  if (seq !== state.searchSeq) return;
  state.results = res.results;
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
  if (state.query) {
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
  if (state.query) head.append(el('span', 'r-count', String(r.count)));
  head.append(el('span', 'r-lang', meta));
  li.append(head);
  if (r.date) li.append(el('div', 'r-name', r.rel));
  if (r.snippet) {
    const snip = el('div', 'r-snip');
    snip.append(r.snippet.before, el('mark', null, r.snippet.match), r.snippet.after);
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
  state.marks = highlight(body, state.query, state.mode, d.ext === 'pdf');
  $('wordBtn').textContent = d.ext === 'pdf' ? 'Open PDF' : 'Open in Word';
  state.cur = 0;
  showCurrent(true);
}

// Wraps every match in <mark>. A match may cross formatting (part of a word in bold),
// so it can span several text nodes; marks[i] lists all pieces of match i.
function highlight(container, query, mode, loose = false) {
  const regex = TextMatch.buildRegex(query, mode, loose);
  if (!regex) return [];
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
  const ranges = [];
  TextMatch.forEachMatch(norm, regex, (s, e) => {
    const last = map[e - 1];
    ranges.push([map[s], last + (combined.codePointAt(last) > 0xffff ? 2 : 1)]);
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
  $('matchPos').textContent = state.query ? (n ? `${state.cur + 1} of ${n}` : 'No matches') : '';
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
  const size = Math.min(32, Math.max(13, (parseInt(localStorage.getItem('docSize'), 10) || 18) + delta));
  localStorage.setItem('docSize', size);
  document.documentElement.style.setProperty('--doc-size', `${size}px`);
}

async function openInWord() {
  if (!state.doc) return;
  const pdf = state.doc.ext === 'pdf';
  const res = await track('word', pdf ? 'Opening the PDF…' : 'Opening in Word…', () => murli.openInWord(state.doc.rel, state.query));
  if (res.error) progress.error('word', `Couldn't open the file: ${res.error}`);
  else if (res.highlighted) progress.flash('Opened in Word with the word highlighted');
  else if (state.query) progress.flash(`Opened. Press ${state.platform === 'darwin' ? '⌘F' : 'Ctrl+F'} and paste to find the word.`);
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
  $('query').value = text;
  $('query').focus();
  runSearch();
}

murli.onSearchText(searchFor);
murli.onAppError((message) => progress.error('app', `Something went wrong: ${message}`));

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
  if (!e.target.closest('.types-wrap')) toggleTypes(false);
  if (!e.target.closest('.folder-wrap')) toggleFolders(false);
  if (!e.target.closest('#problemPanel, #footer')) toggleProblems(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    toggleTypes(false);
    toggleFolders(false);
    toggleProblems(false);
  }
});
$('emptyFolderBtn').addEventListener('click', pickFolder);
$('refreshBtn').addEventListener('click', () => {
  if (!state.root) return pickFolder();
  murli.refresh().catch((e) => progress.error('index', `Couldn't read the folder: ${e.message || e}`));
});
$('query').addEventListener('input', searchSoon);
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
