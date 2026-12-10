// Reads every document of the chosen types (.docx, .doc, .rtf, .odt, .txt) under a folder once, keeps its text in memory for searching, and caches the
// extracted text on disk (gzip) so later starts only re-read files that are new or changed.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { ALL_TYPES, extOf, readText } = require('./readers');
const TextMatch = require('./textmatch');

const CACHE_VERSION = 1;
const READ_CONCURRENCY = 4;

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

// Finds a date in a file name or the first lines of a murli: 2025-03-15, 15-03-2025, 15.03.25 ...
function findDate(s) {
  if (!s) return null;
  let m = s.match(/(?<!\d)(\d{4})[-_. ](\d{1,2})[-_. ](\d{1,2})(?!\d)/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/(?<!\d)(\d{1,2})[-_. /](\d{1,2})[-_. /](\d{4})(?!\d)/);
  if (m) return validDate(+m[3], +m[2], +m[1]);
  m = s.match(/(?<!\d)(\d{1,2})[-_. /](\d{1,2})[-_. /](\d{2})(?!\d)/);
  if (m) return validDate(2000 + +m[3], +m[2], +m[1]);
  return null;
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
    return {
      rel,
      name,
      ext: extOf(rel),
      mtime,
      size,
      norm: TextMatch.normalize(text),
      lang: detectLanguage(text),
      date: findDate(name) || findDate(rel) || findDate(text.slice(0, 400)),
    };
  }

  async loadCache() {
    try {
      const raw = zlib.gunzipSync(await fsp.readFile(this.cachePath())).toString('utf8');
      const data = JSON.parse(raw);
      if (data.version !== CACHE_VERSION) return;
      for (const f of data.files) this.docs.set(f.rel, this.makeDoc(f.rel, f.mtime, f.size, f.text));
    } catch {
      // No cache yet, or unreadable: the folder is read from scratch.
    }
  }

  async saveCache() {
    const files = [];
    for (const d of this.docs.values()) {
      // The normalized text is all that search needs; NFC keeps the cache small.
      files.push({ rel: d.rel, mtime: d.mtime, size: d.size, text: d.norm.normalize('NFC') });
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
      if (!cached || cached.mtime !== st.mtimeMs || cached.size !== st.size) todo.push({ full, rel, st });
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

  search(query, { mode = 'starts', lang = 'all', year = 'all', sort = 'date' } = {}) {
    const regex = TextMatch.buildRegex(query, mode);
    if (!regex) return { files: 0, matches: 0, results: [] };
    const pdfRegex = TextMatch.buildRegex(query, mode, true); // see buildRegex: spaces inside PDF words
    const results = [];
    let matches = 0;
    for (const d of this.docs.values()) {
      if (lang !== 'all' && d.lang !== lang) continue;
      if (year !== 'all' && (!d.date || !d.date.startsWith(year))) continue;
      const re = d.ext === 'pdf' ? pdfRegex : regex;
      const count = TextMatch.countMatches(d.norm, re);
      if (!count) continue;
      matches += count;
      results.push({
        rel: d.rel,
        name: d.name,
        ext: d.ext,
        date: d.date,
        lang: d.lang,
        count,
        snippet: TextMatch.snippets(d.norm, re, 1)[0],
      });
    }
    const byDate = (a, b) => (b.date || '').localeCompare(a.date || '') || a.name.localeCompare(b.name);
    results.sort(sort === 'count' ? (a, b) => b.count - a.count || byDate(a, b) : byDate);
    return { files: results.length, matches, results };
  }

  get(rel) {
    return this.docs.get(rel);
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

module.exports = { FolderIndex, findDate, detectLanguage };
