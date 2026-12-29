// Reads every document of the chosen types (.docx, .doc, .rtf, .odt, .txt) under a folder once, keeps its text in memory for searching, and caches the
// extracted text on disk (gzip) so later starts only re-read files that are new or changed.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { ALL_TYPES, extOf, readText } = require('./readers');
const TextMatch = require('./textmatch');

// 2: the cached text keeps invisible joiners (ZWNJ), so the list shows words as the file has them.
// A version 1 cache is still used at once, and its files are read again in the background.
const CACHE_VERSION = 2;
const READ_CONCURRENCY = 4;

// Worked out when a file is first listed, and kept while its text is.
const printedLines = (d) => (d.printed ??= TextMatch.hasPrintedLines(d.norm));

function detectLanguage(text) {
  const sample = text.slice(0, 6000);
  let te = 0, hi = 0, en = 0;
  for (const ch of sample) {
    const c = ch.codePointAt(0);
    if (c >= 0x0c00 && c <= 0x0c7f) te++;
    else if (c >= 0x0900 && c <= 0x097f) hi++;
    else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) en++;
  }
  const max = Math.max(te, hi, en);
  if (max === 0) return 'other';
  if (max === te) return 'te';
  if (max === hi) return 'hi';
  return 'en';
}

function validDate(y, m, d) {
  if (y < 1930 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Two-digit years: 69 is 1969 (the Avyakt murlis start in 1969), 25 is 2025.
const fullYear = (y) => (y.length === 4 ? +y : +y + (+y >= 60 ? 1900 : 2000));

const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])';
const monthNo = (name) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(name.slice(0, 3).toLowerCase()) + 1;

// Each rule turns a match into [year, month, day]; the first match that is a real date wins.
const DATE_RULES = [
  [/(?<!\d)(\d{4})[-_. ](\d{1,2})[-_. ](\d{1,2})(?!\d)/g, (m) => [+m[1], +m[2], +m[3]]], // 2025-03-15
  [/(?<!\d)(\d{1,2})[-_. /](\d{1,2})[-_. /](\d{4})(?!\d)/g, (m) => [+m[3], +m[2], +m[1]]], // 15-03-2025, 15.03.2025
  [/(?<!\d)(\d{1,2})[-_. /](\d{1,2})[-_. /](\d{2})(?!\d)/g, (m) => [fullYear(m[3]), +m[2], +m[1]]], // 15-03-25
  // 15 Mar 2025, 15 March 25, 15-Mar-25, 15mar25. A year followed by a month is the end of a range, not a year.
  [new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[-_. ]*${MONTH}\\.?[-_., ]*(\\d{4}|\\d{2})(?!\\d)(?![-_. ]*${MONTH})`, 'gi'), (m) => [fullYear(m[3]), monthNo(m[2]), +m[1]]],
  [new RegExp(`${MONTH}\\.?[-_. ]*(\\d{1,2})(?:st|nd|rd|th)?,?[-_. ]+(\\d{4})(?!\\d)`, 'gi'), (m) => [+m[3], monthNo(m[1]), +m[2]]], // Jan 18, 2008
];

function firstDate(s, rules) {
  for (const [re, parts] of rules) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      const date = validDate(...parts(m));
      if (date) return date;
      re.lastIndex = m.index + 1; // "05 18-01-18": after "05 18-01" fails, try "18-01-18"
    }
  }
  return null;
}

// Finds a date in a file name or the first lines of a murli: 2025-03-15, 15-03-2025, 15.03.25, 15 Mar 25 ...
function findDate(s) {
  return s ? firstDate(s, DATE_RULES) : null;
}

// Rules for file names only: the short codes many murli files are named with.
const NAME_RULES = [
  [/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/g, (m) => [+m[1], +m[2], +m[3]]], // AM20241231
  [/(?<!\d)(\d{2})(\d{2})(\d{4})(?!\d)/g, (m) => [+m[3], +m[2], +m[1]]], // AV MP 18012017
  [/(?<![a-z])[a-z]{2,4}[_ ]?(\d{2})(\d{2})(\d{2})(?!\d)/gi, (m) => [fullYear(m[1]), +m[2], +m[3]]], // AM260118, AV 110118
  [/(?<![a-z])[a-z]{2,4}[_ ]?(\d{2})(\d{2})(\d)(?!\d)/gi, (m) => [fullYear(m[1]), +m[2], +m[3]]], // SM22059 = 9 May 2022
];
// A week or other span ("18 Jan - 24 Jan", "22-28 nov 10") has no single date.
const RANGE_RE = new RegExp(`(?<!\\d)\\d{1,2}[-_. ]*(?:${MONTH}\\.?[-_. ]*(?:-|to)?|-|to)[-_. ]*\\d{1,2}[-_. ]*${MONTH}`, 'i');
const DAY_MONTH_RE = new RegExp(`(?<!\\d)(\\d{1,2})[-_. ]*${MONTH}`, 'i');

// The date of a murli from its file name; rel (the path in the folder) gives the year when the
// name has only a day and a month ("2017/05 May/09 May.pdf").
function dateFromName(rel) {
  const name = path.basename(rel).replace(/\.[^.]+$/, '');
  if (RANGE_RE.test(name)) return null;
  const date = findDate(name) || firstDate(name, NAME_RULES);
  if (date) return date;
  const dm = name.match(DAY_MONTH_RE);
  // The nearest folder's year. In a season folder ("2015-16", "1999-2000") January to June are in the later year.
  const years = [...path.dirname(rel).matchAll(/(?<!\d)(19[3-9]\d|20\d\d)(?:[- ]+(\d{4}|\d{2}))?(?!\d)/g)];
  if (!dm || !years.length) return null;
  const [, first, second] = years[years.length - 1];
  const month = monthNo(dm[2]);
  return validDate(second && month <= 6 ? +first + 1 : +first, month, +dm[1]);
}

// Recycle bins and NAS system folders: their files are deleted copies or thumbnails, not documents.
const SKIP_DIRS = new Set(['#recycle', '@eadir', '#snapshot', '$recycle.bin', 'system volume information']);

async function walk(dir, types, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || SKIP_DIRS.has(e.name.toLowerCase())) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, types, out);
    else if (e.isFile() && !e.name.startsWith('~$') && types.has(extOf(e.name))) out.push(full);
  }
}

// Newest first.
const byDate = (a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name);

class FolderIndex {
  constructor(root, cacheDir, types = ALL_TYPES) {
    this.root = root;
    this.cacheDir = cacheDir;
    this.types = new Set(types);
    this.docs = new Map(); // relative path -> doc
    this.failed = []; // files that could not be read
    this.busy = null;
  }

  // Which file types to search. Files of other types drop out at the next refresh.
  setTypes(types) {
    this.types = new Set(types.filter((t) => ALL_TYPES.includes(t)));
  }

  cachePath() {
    const id = crypto.createHash('sha1').update(path.resolve(this.root).toLowerCase()).digest('hex').slice(0, 16);
    return path.join(this.cacheDir, `index-${id}.json.gz`);
  }

  makeDoc(rel, mtime, size, text) {
    const name = path.basename(rel);
    const { norm, joins } = TextMatch.normalizeKeepingJoins(text);
    return {
      rel,
      name,
      ext: extOf(rel),
      mtime,
      size,
      norm,
      joins,
      lang: detectLanguage(text),
      date: dateFromName(rel) || findDate(text.slice(0, 400)),
    };
  }

  async loadCache() {
    try {
      const raw = zlib.gunzipSync(await fsp.readFile(this.cachePath())).toString('utf8');
      const data = JSON.parse(raw);
      if (data.version !== CACHE_VERSION && data.version !== 1) return;
      for (const f of data.files) {
        const doc = this.makeDoc(f.rel, f.mtime, f.size, f.text);
        if (data.version === 1 || f.stale) doc.stale = true; // text without its joiners: read it again
        this.docs.set(f.rel, doc);
      }
    } catch {
      // No cache yet, or unreadable: the folder is read from scratch.
    }
  }

  async saveCache() {
    const files = [];
    for (const d of this.docs.values()) {
      // The normalized text with its joiners put back; NFC keeps the cache small.
      const text = TextMatch.withJoins(d.norm, d.joins, 0, d.norm.length).normalize('NFC');
      files.push({ rel: d.rel, mtime: d.mtime, size: d.size, text, ...(d.stale && { stale: true }) });
    }
    await fsp.mkdir(this.cacheDir, { recursive: true });
    const gz = zlib.gzipSync(JSON.stringify({ version: CACHE_VERSION, root: this.root, files }));
    const tmp = this.cachePath() + '.tmp';
    await fsp.writeFile(tmp, gz);
    await fsp.rename(tmp, this.cachePath());
  }

  // Re-reads new and changed files, drops deleted ones. onProgress({done, total}).
  refresh(onProgress = () => {}) {
    if (this.busy) return this.busy;
    this.busy = this._refresh(onProgress).finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  // Stops a refresh that is running (when another folder is opened). What was read so far is
  // kept in the cache; the rest is read the next time this folder is opened.
  stop() {
    this.stopped = true;
  }

  async _refresh(onProgress) {
    if (this.stopped) return this.stats();
    const files = [];
    await walk(this.root, this.types, files);

    const seen = new Set();
    const todo = [];
    for (const full of files) {
      const rel = path.relative(this.root, full);
      seen.add(rel);
      let st;
      try {
        st = await fsp.stat(full);
      } catch {
        continue;
      }
      const cached = this.docs.get(rel);
      if (!cached || cached.stale || cached.mtime !== st.mtimeMs || cached.size !== st.size) todo.push({ full, rel, st });
    }
    let changed = false;
    for (const rel of [...this.docs.keys()]) {
      if (!seen.has(rel)) {
        this.docs.delete(rel);
        changed = true;
      }
    }

    const failed = [];
    let done = 0;
    onProgress({ done, total: todo.length });
    let next = 0;
    const worker = async () => {
      while (!this.stopped && next < todo.length) {
        const { full, rel, st } = todo[next++];
        try {
          this.docs.set(rel, this.makeDoc(rel, st.mtimeMs, st.size, await readText(full)));
        } catch {
          failed.push(rel);
          this.docs.delete(rel);
        }
        done++;
        onProgress({ done, total: todo.length });
      }
    };
    await Promise.all(Array.from({ length: READ_CONCURRENCY }, worker));
    this.failed = failed;
    if (todo.length || changed) await this.saveCache();
    return this.stats();
  }

  stats() {
    const langs = {};
    const types = {};
    const years = new Set();
    let noText = 0;
    for (const d of this.docs.values()) {
      if (!d.norm.trim()) noText++; // e.g. a PDF that holds only pictures of text
      langs[d.lang] = (langs[d.lang] || 0) + 1;
      types[d.ext] = (types[d.ext] || 0) + 1;
      if (d.date) years.add(d.date.slice(0, 4));
    }
    return {
      root: this.root,
      files: this.docs.size,
      langs,
      types,
      chosenTypes: [...this.types],
      years: [...years].sort().reverse(),
      failed: this.failed.length,
      noText,
    };
  }

  // The files the filters let through. day and month ('1'..'31', '1'..'12' or 'all') pick a date of
  // every year: day 18 and month 1 are the 18 January files of all years.
  *filtered({ lang = 'all', year = 'all', month = 'all', day = 'all' } = {}) {
    const mm = month === 'all' ? null : String(month).padStart(2, '0');
    const dd = day === 'all' ? null : String(day).padStart(2, '0');
    for (const d of this.docs.values()) {
      if (lang !== 'all' && d.lang !== lang) continue;
      if (year !== 'all' && (!d.date || !d.date.startsWith(year))) continue;
      if ((mm || dd) && !d.date) continue;
      if (mm && d.date.slice(5, 7) !== mm) continue;
      if (dd && d.date.slice(8, 10) !== dd) continue;
      yield d;
    }
  }

  // With no word, the files of the chosen date are listed.
  search(query, { mode = 'starts', sort = 'date', ...filters } = {}) {
    const regex = TextMatch.buildRegex(query, mode);
    const { month = 'all', day = 'all' } = filters;
    const byDateOnly = !regex && (month !== 'all' || day !== 'all');
    if (!regex && !byDateOnly) return { files: 0, matches: 0, results: [] };
    const pdfRegex = regex && TextMatch.buildRegex(query, mode, true); // see buildRegex: spaces inside PDF words
    const results = [];
    let matches = 0;
    for (const d of this.filtered(filters)) {
      const re = d.ext === 'pdf' ? pdfRegex : regex;
      const count = re ? TextMatch.countMatches(d.norm, re) : 0;
      if (re && !count) continue;
      matches += count;
      results.push({
        rel: d.rel,
        name: d.name,
        ext: d.ext,
        date: d.date,
        lang: d.lang,
        count,
        snippet: re ? TextMatch.snippets(d.norm, re, 1, 70, d.joins, printedLines(d))[0] : null,
      });
    }
    // Oldest first; files without a date stay at the end, as in newest first.
    const byOldest = (a, b) => (!a.date - !b.date) || (a.date || '').localeCompare(b.date || '') || a.name.localeCompare(b.name);
    const order = { count: (a, b) => b.count - a.count || byDate(a, b), oldest: byOldest }[sort] || byDate;
    results.sort(order);
    return { files: results.length, matches, results };
  }

  // The files that contain a longer text read from a picture, the closest first. Each result has a
  // score (0 to 1): how much of the text is in the file, see buildPassage. close is false when no file
  // really has it, and the results are only the nearest ones.
  searchPassage(text, filters = {}) {
    const passage = TextMatch.buildPassage(text);
    if (!passage) return { files: 0, matches: 0, results: [], close: false };
    const found = [];
    let best = 0;
    for (const d of this.filtered(filters)) {
      const at = passage.find(d.norm);
      if (!at) continue;
      found.push({ d, at });
      best = Math.max(best, at.score);
    }
    // Many files share most of a few words, but hardly any share half of a paragraph: the shorter the
    // text, the nearer to the best file another one must be to be listed (90% at 20 letters, 50% from 100).
    const share = 0.9 - 0.4 * Math.min(1, Math.max(0, (passage.letters - 20) / 80));
    const cut = Math.max(0.35, best * share);
    const results = found
      .filter(({ at }) => at.score >= cut)
      .map(({ d, at }) => ({
        rel: d.rel,
        name: d.name,
        ext: d.ext,
        date: d.date,
        lang: d.lang,
        count: 1,
        score: at.score,
        snippet: TextMatch.passageSnippet(d.norm, at, d.joins, printedLines(d)),
      }));
    const percent = (r) => Math.floor(r.score * 100);
    results.sort((a, b) => percent(b) - percent(a) || byDate(a, b));
    return { files: results.length, matches: results.length, results, close: best >= 0.5 };
  }

  get(rel) {
    return this.docs.get(rel);
  }

  // The files the footer counts: those that couldn't be read, and those with no text (pictures only).
  problems() {
    const noText = [...this.docs.values()].filter((d) => !d.norm.trim()).map((d) => d.rel);
    const byPath = (a, b) => a.localeCompare(b);
    return { failed: [...this.failed].sort(byPath), noText: noText.sort(byPath) };
  }

  // Files of the same date in other languages, for the "same date" buttons in the viewer.
  sameDate(rel) {
    const d = this.docs.get(rel);
    if (!d || !d.date) return [];
    const out = [];
    for (const o of this.docs.values()) {
      if (o.rel !== rel && o.date === d.date && o.lang !== d.lang) out.push({ rel: o.rel, lang: o.lang, ext: o.ext, name: o.name });
    }
    return out;
  }
}

module.exports = { FolderIndex, findDate, dateFromName, detectLanguage };
