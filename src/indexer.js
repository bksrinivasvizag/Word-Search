// Reads every .docx under a folder once, keeps its text in memory for searching, and caches the
// extracted text on disk (gzip) so later starts only re-read files that are new or changed.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const mammoth = require('mammoth');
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

async function walk(dir, out) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, out);
    else if (e.isFile() && !e.name.startsWith('~$')) {
      const ext = path.extname(e.name).toLowerCase();
      if (ext === '.docx' || ext === '.doc') out.push(full);
    }
  }
}

class FolderIndex {
  constructor(root, cacheDir) {
    this.root = root;
    this.cacheDir = cacheDir;
    this.docs = new Map(); // relative path -> doc
    this.oldDocFiles = []; // .doc files that need converting to .docx
    this.failed = []; // files that could not be read
    this.busy = null;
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

  async _refresh(onProgress) {
    const all = [];
    await walk(this.root, all);
    const docx = all.filter((f) => f.toLowerCase().endsWith('.docx'));
    this.oldDocFiles = all.filter((f) => f.toLowerCase().endsWith('.doc')).map((f) => path.relative(this.root, f));

    const seen = new Set();
    const todo = [];
    for (const full of docx) {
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
      while (next < todo.length) {
        const { full, rel, st } = todo[next++];
        try {
          const { value } = await mammoth.extractRawText({ path: full });
          this.docs.set(rel, this.makeDoc(rel, st.mtimeMs, st.size, value));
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
    const years = new Set();
    for (const d of this.docs.values()) {
      langs[d.lang] = (langs[d.lang] || 0) + 1;
      if (d.date) years.add(d.date.slice(0, 4));
    }
    return {
      root: this.root,
      files: this.docs.size,
      langs,
      years: [...years].sort().reverse(),
      oldDocFiles: this.oldDocFiles.length,
      failed: this.failed.length,
    };
  }

  search(query, { mode = 'starts', lang = 'all', year = 'all', sort = 'date' } = {}) {
    const regex = TextMatch.buildRegex(query, mode);
    if (!regex) return { files: 0, matches: 0, results: [] };
    const results = [];
    let matches = 0;
    for (const d of this.docs.values()) {
      if (lang !== 'all' && d.lang !== lang) continue;
      if (year !== 'all' && (!d.date || !d.date.startsWith(year))) continue;
      const count = TextMatch.countMatches(d.norm, regex);
      if (!count) continue;
      matches += count;
      results.push({
        rel: d.rel,
        name: d.name,
        date: d.date,
        lang: d.lang,
        count,
        snippet: TextMatch.snippets(d.norm, regex, 1)[0],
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
      if (o.rel !== rel && o.date === d.date && o.lang !== d.lang) out.push({ rel: o.rel, lang: o.lang, name: o.name });
    }
    return out;
  }
}

module.exports = { FolderIndex, findDate, detectLanguage };
