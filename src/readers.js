// Reads the text of each supported document type, for the search index (readText) and for the
// document block (readHtml). Both come from the same paragraphs, so the list's match count and the
// viewer's highlights agree. The real format is detected from the file's first bytes, so an RTF
// saved with a .doc name, or a .docx renamed to .doc, is still read correctly.
const fs = require('fs');
const path = require('path');
const mammoth = require('mammoth');
const JSZip = require('jszip');
const WordExtractor = require('word-extractor');

const TYPES = [
  { ext: 'docx', label: 'Word (.docx)' },
  { ext: 'doc', label: 'Word 97–2003 (.doc)' },
  { ext: 'rtf', label: 'Rich Text (.rtf)' },
  { ext: 'odt', label: 'OpenDocument (.odt)' },
  { ext: 'txt', label: 'Plain text (.txt)' },
  { ext: 'pdf', label: 'PDF (.pdf)' },
];
const ALL_TYPES = TYPES.map((t) => t.ext);

const extOf = (file) => path.extname(file).slice(1).toLowerCase();

function sniff(buf, ext) {
  if (buf.slice(0, 5).toString('latin1') === '{\\rtf') return 'rtf';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return ext === 'odt' ? 'odt' : 'docx'; // ZIP
  if (buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return 'doc'; // OLE
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  return ext;
}

const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// paragraphs: array of runs { text, b, i }
function paragraphsToText(paragraphs) {
  return paragraphs.map((p) => p.map((r) => r.text).join('')).join('\n');
}

function paragraphsToHtml(paragraphs) {
  return paragraphs
    .map((p) => {
      const inner = p
        .map((r) => {
          let h = escHtml(r.text).replace(/\t/g, '&emsp;');
          if (r.i) h = `<em>${h}</em>`;
          if (r.b) h = `<strong>${h}</strong>`;
          return h;
        })
        .join('');
      return inner.trim() ? `<p>${inner}</p>` : '';
    })
    .join('');
}

const linesToParagraphs = (text) => text.split(/\r\n|\r|\n/).map((line) => [{ text: line }]);

/* ---------- RTF ---------- */
// Word writes Telugu and Hindi in RTF as \uN escapes (each followed by a '?' fallback the reader
// must skip). Bytes written as \'hh are decoded with the document's code page.
const RTF_SKIP = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'headerl', 'headerr', 'headerf',
  'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'listtable', 'listoverridetable', 'rsidtbl',
  'generator', 'xmlnstbl', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'fldinst',
  'listtext', 'pntext', 'pntxtb', 'pntxta', 'revtbl', 'filetbl', 'pgdsctbl', 'mmathPr', 'annotation',
  'atnid', 'atnauthor', 'xe', 'tc', 'bkmkstart', 'bkmkend', 'shppict', 'nonshppict', 'sp', 'shpinst',
]);
const RTF_CHARS = {
  par: '\n', line: '\n', sect: '\n', page: '\n', row: '\n', tab: '\t', cell: '\t',
  zwnj: '\u200c', zwj: '\u200d', emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’',
  ldblquote: '“', rdblquote: '”', emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005',
};

function parseRtf(buf) {
  const src = buf.toString('latin1');
  let codepage = 'windows-1252';
  const cpMatch = src.slice(0, 400).match(/\\ansicpg(\d+)/);
  if (cpMatch) codepage = `windows-${cpMatch[1]}`;
  let decoder;
  try {
    decoder = new TextDecoder(codepage);
  } catch {
    decoder = new TextDecoder('windows-1252');
  }

  const paragraphs = [];
  let runs = [];
  let state = { skip: false, uc: 1, b: false, i: false };
  const stack = [];
  let pendingSkip = 0; // fallback characters still to drop after a \uN
  let bytes = [];

  const flushBytes = () => {
    if (!bytes.length) return;
    emit(decoder.decode(Uint8Array.from(bytes)));
    bytes = [];
  };
  function emit(text) {
    if (state.skip || !text) return;
    for (const part of text.split(/(\n)/)) {
      if (part === '\n') {
        paragraphs.push(runs);
        runs = [];
      } else if (part) {
        const last = runs[runs.length - 1];
        if (last && last.b === state.b && last.i === state.i) last.text += part;
        else runs.push({ text: part, b: state.b, i: state.i });
      }
    }
  }

  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '{') {
      flushBytes();
      stack.push(state);
      state = { ...state };
      i++;
    } else if (c === '}') {
      flushBytes();
      state = stack.pop() || state;
      pendingSkip = 0;
      i++;
    } else if (c === '\\') {
      const next = src[i + 1];
      if (next === "'") {
        const byte = parseInt(src.substr(i + 2, 2), 16);
        i += 4;
        if (pendingSkip > 0) {
          pendingSkip--;
          continue;
        }
        if (!Number.isNaN(byte)) bytes.push(byte);
        continue;
      }
      flushBytes();
      if (next === '\\' || next === '{' || next === '}') {
        i += 2;
        if (pendingSkip > 0) pendingSkip--;
        else emit(next);
        continue;
      }
      if (next === '~') { i += 2; emit('\u00a0'); continue; }
      if (next === '_') { i += 2; emit('‑'); continue; }
      if (next === '-') { i += 2; continue; }
      if (next === '*') { i += 2; state.skip = true; continue; }
      if (next === '\r' || next === '\n') { i += 2; emit('\n'); continue; }
      const m = /^([a-zA-Z]{1,32})(-?\d{1,10})? ?/.exec(src.slice(i + 1, i + 46));
      if (!m) {
        i += 2;
        continue;
      }
      i += 1 + m[0].length;
      const word = m[1];
      const param = m[2] !== undefined ? parseInt(m[2], 10) : null;
      if (pendingSkip > 0 && word !== 'u') {
        pendingSkip--;
        continue;
      }
      if (word === 'bin' && param > 0) {
        i += param;
      } else if (word === 'u' && param !== null) {
        emit(String.fromCharCode(param < 0 ? param + 65536 : param));
        pendingSkip = state.uc;
      } else if (word === 'uc' && param !== null) {
        state.uc = param;
      } else if (RTF_SKIP.has(word)) {
        state.skip = true;
      } else if (word === 'b') {
        state.b = param !== 0;
      } else if (word === 'i') {
        state.i = param !== 0;
      } else if (word === 'plain') {
        state.b = false;
        state.i = false;
      } else if (RTF_CHARS[word]) {
        emit(RTF_CHARS[word]);
      }
    } else if (c === '\r' || c === '\n') {
      i++;
    } else {
      flushBytes();
      i++;
      if (pendingSkip > 0) pendingSkip--;
      else emit(c);
    }
  }
  flushBytes();
  if (runs.length) paragraphs.push(runs);
  return paragraphs;
}

/* ---------- OpenDocument (.odt) ---------- */
const ODT_SKIP = new Set(['text:note', 'text:tracked-changes', 'office:annotation', 'text:sequence-decls', 'draw:frame']);
const decodeXml = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
  });

async function parseOdt(buf) {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('content.xml').async('string');
  const start = xml.indexOf('<office:text');
  const body = start >= 0 ? xml.slice(start) : xml;
  const paragraphs = [];
  let current = null;
  let skipDepth = 0;
  const re = /<(\/?)([\w:.-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const [, closing, tag, attrs, selfClosing, text] = m;
    if (text !== undefined) {
      if (current && !skipDepth) current.text += decodeXml(text);
      continue;
    }
    if (ODT_SKIP.has(tag)) {
      if (selfClosing) continue;
      skipDepth += closing ? -1 : 1;
      continue;
    }
    if (skipDepth) continue;
    if (tag === 'text:p' || tag === 'text:h') {
      if (closing) {
        if (current) paragraphs.push([current]);
        current = null;
      } else {
        current = { text: '' };
        if (selfClosing) {
          paragraphs.push([current]);
          current = null;
        }
      }
    } else if (current && tag === 'text:s') {
      const c = /text:c="(\d+)"/.exec(attrs);
      current.text += ' '.repeat(c ? +c[1] : 1);
    } else if (current && tag === 'text:tab') {
      current.text += '\t';
    } else if (current && tag === 'text:line-break') {
      paragraphs.push([current]);
      current = { text: '' };
    }
  }
  return paragraphs;
}

/* ---------- Plain text ---------- */
function decodeText(buf) {
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString('utf8');
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.slice(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.slice(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/* ---------- .doc (Word 97–2003) ---------- */
const wordExtractor = new WordExtractor();

async function readParagraphs(file) {
  const buf = await fs.promises.readFile(file);
  const kind = sniff(buf, extOf(file));
  if (kind === 'rtf') return parseRtf(buf);
  if (kind === 'odt') return parseOdt(buf);
  if (kind === 'doc') {
    const doc = await wordExtractor.extract(buf);
    return linesToParagraphs(doc.getBody());
  }
  if (kind === 'txt') return linesToParagraphs(decodeText(buf));
  if (kind === 'pdf') return parsePdf(buf);
  throw new Error(`Unsupported file type: ${file}`);
}

/* ---------- .pdf ---------- */
// pdf.js (Mozilla) reads the text of each page. A PDF has no paragraphs, only pieces of text at
// places on the page, so lines are rebuilt from the pieces and a wider gap between two lines
// starts a new paragraph. A PDF that holds only pictures of text (a scan) gives no text at all.
let pdfjs = null;
const loadPdfjs = () => (pdfjs ||= import('pdfjs-dist/legacy/build/pdf.mjs'));

// A new paragraph starts after a line that ends well before the right margin (the last line of a
// paragraph), or where the gap to the next line is clearly wider than the page's usual line gap.
// Some PDFs (the English murlis) leave no extra gap between paragraphs, so the first rule matters.
function linesToPdfParagraphs(lines) {
  const kept = lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
  if (!kept.length) return [];
  const gaps = [];
  for (let i = 1; i < kept.length; i++) {
    const g = kept[i - 1].y - kept[i].y;
    if (g >= kept[i].h * 0.5) gaps.push(g);
  }
  const lineGap = gaps.length ? Math.min(...gaps) : Infinity;
  const left = Math.min(...kept.map((l) => l.left));
  const right = Math.max(...kept.map((l) => l.right));
  const shortEnd = right - (right - left) * 0.15;
  const out = [];
  let para = null;
  for (let i = 0; i < kept.length; i++) {
    const l = kept[i];
    const prev = kept[i - 1];
    const gap = prev ? prev.y - l.y : 0;
    const startNew = !para || gap < 0 || gap > lineGap * 1.25 || prev.right < shortEnd;
    if (startNew) {
      para = { text: l.text };
      out.push([para]);
    } else {
      para.text += ' ' + l.text;
    }
  }
  return out;
}

async function parsePdf(buf) {
  const { getDocument } = await loadPdfjs();
  const task = getDocument({
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  const paragraphs = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      const lines = [];
      let line = null;
      for (const it of items) {
        if (typeof it.str !== 'string') continue; // marked-content markers
        if (it.str) {
          const x = it.transform[4];
          if (!line) line = { text: '', y: it.transform[5], h: Math.abs(it.transform[3]) || it.height || 10, left: x, right: x };
          line.text += it.str;
          line.right = Math.max(line.right, x + (it.width || 0));
        }
        if (it.hasEOL && line) {
          lines.push(line);
          line = null;
        }
      }
      if (line) lines.push(line);
      paragraphs.push(...linesToPdfParagraphs(lines));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return paragraphs;
}

const isDocx = async (file) => {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { buffer } = await fh.read(Buffer.alloc(8), 0, 8, 0);
    return sniff(buffer, extOf(file)) === 'docx';
  } finally {
    await fh.close();
  }
};

async function readText(file) {
  if (await isDocx(file)) return (await mammoth.extractRawText({ path: file })).value;
  return paragraphsToText(await readParagraphs(file));
}

async function readHtml(file) {
  if (await isDocx(file)) return docxHtml(file);
  return paragraphsToHtml(await readParagraphs(file));
}

// Many murli files were made from printed pages: every printed line is a paragraph of its own, placed by
// its indent. The viewer shows such a file line by line, as Word does, and never breaks a line in two.
// Files with real paragraphs have some far longer than a line.
const LONGEST_LINE = 140; // letters; the lines of an A4 page have 90 to 125
function hasPrintedLines(html) {
  const lengths = html
    .split('</p>')
    .map((p) => p.replace(/<[^>]*>/g, '').replace(/&\w+;/g, ' ').trim().length)
    .filter(Boolean);
  return lengths.length >= 10 && Math.max(...lengths) <= LONGEST_LINE && lengths.filter((n) => n > 60).length >= lengths.length * 0.4;
}

// mammoth leaves out indents and centring. They are passed on as classes, which the viewer uses for files
// with printed lines: "center", and "in5" for a line that starts 5 letter heights further right than most.
const MAX_INDENT = 40;
const PLACE_STYLES = ['center', ...Array.from({ length: MAX_INDENT }, (_, i) => `in${i + 1}`)].map((c) => `p[style-name='place ${c}'] => p.${c}:fresh`);

const mostCommon = (values) => {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  return [...counts].reduce((a, b) => (b[1] > a[1] ? b : a), [0, 0])[0];
};

async function docxHtml(file) {
  const { getDescendantsOfType } = mammoth.transforms;
  const start = (p) => Number(p.indent && p.indent.start) || 0; // in twentieths of a point
  const transformDocument = (doc) => {
    const base = mostCommon(getDescendantsOfType(doc, 'paragraph').map(start));
    const points = mostCommon(getDescendantsOfType(doc, 'run').map((r) => r.fontSize).filter(Boolean)) || 12;
    return mammoth.transforms.paragraph((p) => {
      if (p.numbering || /heading|title|list|quote|note/i.test(p.styleName || '')) return p; // mammoth has its own rules for these
      const indent = Math.min(MAX_INDENT, Math.round((start(p) - base) / 20 / points));
      const place = p.alignment === 'center' ? 'center' : indent > 0 ? `in${indent}` : null;
      return place ? { ...p, styleId: null, styleName: `place ${place}` } : p;
    })(doc);
  };
  return (await mammoth.convertToHtml({ path: file }, { transformDocument, styleMap: PLACE_STYLES })).value;
}

module.exports = { TYPES, ALL_TYPES, extOf, readText, readHtml, hasPrintedLines, parseRtf };
