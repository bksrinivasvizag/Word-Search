const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const TextMatch = require('../src/textmatch');
const { FolderIndex, findDate, dateFromName, detectLanguage } = require('../src/indexer');
const { readPicture } = require('../src/ocr');
const { readHtml, readText, hasPrintedLines } = require('../src/readers');
const { createUpdates } = require('../src/updates');

const count = (text, query, mode) => TextMatch.countMatches(TextMatch.normalize(text), TextMatch.buildRegex(query, mode));

test('Telugu match modes', () => {
  const text = 'బాబా మీకు చెప్తున్నారు. బాబాను గుర్తు చేసుకోండి. బాబాతో మాట్లాడండి.';
  assert.strictEqual(count(text, 'బాబా', 'exact'), 1);
  assert.strictEqual(count(text, 'బాబా', 'starts'), 3);
  assert.strictEqual(count(text, 'బాబా', 'contains'), 3);
  assert.strictEqual(count(text, 'బాను', 'contains'), 1);
  assert.strictEqual(count(text, 'బాను', 'starts'), 0);
});

test('a vowel sign is part of the word, not a word break', () => {
  // "బాబ" must not match the whole word "బాబా" in exact mode: ా is a mark, part of the word.
  assert.strictEqual(count('బాబా', 'బాబ', 'exact'), 0);
  assert.strictEqual(count('బాబా', 'బాబ', 'starts'), 1);
});

test('invisible joiners and composed/decomposed vowel signs still match', () => {
  assert.strictEqual(count('బా\u200cబా వచ్చారు', 'బాబా', 'exact'), 1);
  assert.strictEqual(count('మంచి వ\u0c46\u0c56పు', 'వైపు', 'exact'), 1);
  assert.strictEqual(count('మంచి వైపు', 'వ\u0c46\u0c56పు', 'exact'), 1);
});

test('Hindi and English', () => {
  assert.strictEqual(count('बाबा को याद करो, बाबा ने कहा', 'बाबा', 'exact'), 2);
  assert.strictEqual(count('Baba said; remember baba. Baba\'s love.', 'baba', 'exact'), 3);
  assert.strictEqual(count('peaceful peace', 'peace', 'exact'), 1);
  assert.strictEqual(count('peaceful peace', 'peace', 'starts'), 2);
});

test('phrases and regex characters in the query', () => {
  assert.strictEqual(count('ప్రతి  రోజు\nకొంత', 'ప్రతి రోజు', 'exact'), 1);
  assert.strictEqual(count('a (b) c', '(b)', 'contains'), 1);
  assert.strictEqual(TextMatch.buildRegex('   ', 'exact'), null);
});

test('the viewer map points back to the original text', () => {
  const original = 'x బా\u200cబా y';
  const { text, map } = TextMatch.normalizeWithMap(original);
  assert.strictEqual(text, TextMatch.normalize(original));
  const regex = TextMatch.buildRegex('బాబా', 'exact');
  let range;
  TextMatch.forEachMatch(text, regex, (s, e) => {
    range = [map[s], map[e - 1] + 1];
  });
  assert.strictEqual(original.slice(range[0], range[1]), 'బా\u200cబా');
});

test('RTF written by Word: \\uN escapes, skipped fallbacks, font table and joiners', () => {
  const { parseRtf } = require('../src/readers');
  const rtf = Buffer.from(
    '{\\rtf1\\ansi\\ansicpg1252\\uc1{\\fonttbl{\\f0 Nirmala UI;}}{\\*\\rsidtbl \\rsid1}' +
      '\\u3116\\\'3f\\u3134\\\'3f\\zwnj \\u3116\\\'3f\\u3134\\\'3f {\\b x}\\par caf\\\'e9\\par}',
    'latin1'
  );
  const paras = parseRtf(rtf);
  assert.strictEqual(paras.length, 2);
  assert.strictEqual(paras[0].map((r) => r.text).join(''), 'బా\u200cబా x');
  assert.ok(paras[0].some((r) => r.b && r.text === 'x'));
  assert.strictEqual(paras[1][0].text, 'café');
});

test('dates and languages', () => {
  assert.strictEqual(findDate('Sakar_2025-03-15.docx'), '2025-03-15');
  assert.strictEqual(findDate('murli 15.03.2025.docx'), '2025-03-15');
  assert.strictEqual(findDate('15-03-25 morning.docx'), '2025-03-15');
  assert.strictEqual(findDate('notes.docx'), null);
  assert.strictEqual(detectLanguage('మధురమైన పిల్లలూ'), 'te');
  assert.strictEqual(detectLanguage('मीठे बच्चे'), 'hi');
  assert.strictEqual(detectLanguage('Sweet children'), 'en');
});

test('dates in murli file names', () => {
  const cases = {
    'Old/2018/01 Jan 2018/18-01-18.docx': '2018-01-18',
    'AV PDF/1970/01. AV-Telugu-18.01.1970.pdf': '1970-01-18',
    'H - 1970/am700118.docx': '1970-01-18', // two-digit years from 60 are 19xx
    'Old/1998-1999/hindi/18-01-99-Hin.pdf': '1999-01-18',
    '2026/01 Jan 2026/AM260118.rtf': '2026-01-18',
    'Old/2022/05 May 22/SM22059.rtf': '2022-05-09', // five digits: year, month, one-digit day
    'Season/AM20241231.rtf': '2024-12-31',
    'AV 2016-17/Main Points/AV MP 18012017 (HIN).pdf': '2017-01-18',
    'AV 2012-13/AV130118 (TEL).pdf': '2013-01-18',
    'AV 2010-11/AV 110118 telugu.pdf': '2011-01-18',
    'Hindi PDF/2013/Jan 13/18 Jan 13.pdf': '2013-01-18',
    'Hindi PDF/2011/june 11/30june11.pdf': '2011-06-30',
    'Hindi PDF/2020/Aug 2020/01-Aug-20.pdf': '2020-08-01',
    'AV 2007-08/Tel/AM TEl 18 JAN 08.pdf': '2008-01-18',
    'AV 2006-07/hin/(6) AM 18-1-07.pdf': '2007-01-18',
    'AV PDF Books/2017-18/05 18-01-18.pdf': '2018-01-18', // "05 18-01" is not a date, "18-01-18" is
    'Hindi PDF/2017/05 May/09 May .pdf': '2017-05-09', // year from the folder
    'Old/2015-16/18 Jan Hin.docx': '2016-01-18', // January of the 2015-16 season
    'Old/2015-16/18 Oct Hin.docx': '2015-10-18',
    'Notice/2016/Jan/18 Jan - 24 Jan  Hindi Murli Notice Board.pdf': null, // a week, not one day
    'Hindi PDF/2010/22-28 nov 10.pdf': null,
    'Avyakt/1969/69A.pdf': null,
    'notes.docx': null,
  };
  for (const [rel, date] of Object.entries(cases)) assert.strictEqual(dateFromName(rel.split('/').join(path.sep)), date, rel);
});

test('the list shows a word with its joiners, as the file has it', async () => {
  // బాప్‌దాదా is typed with a ZWNJ after the virama, so ప్ and ద don't join. Search ignores it.
  const word = 'బాప్‌దాదా';
  const text = 'పిల్లలను చూసి ' + word + ' సంతోషిస్తున్నారు. ' + word + ' వచ్చారు.';
  const { norm, joins } = TextMatch.normalizeKeepingJoins(text);
  assert.strictEqual(norm, TextMatch.normalize(text));
  assert.strictEqual(TextMatch.withJoins(norm, joins, 0, norm.length), text.normalize('NFD'));
  assert.strictEqual(TextMatch.normalizeKeepingJoins('no joiners').joins, null);
  for (const [query, mode] of [['బాప్దాదా', 'exact'], [word, 'exact'], ['దాదా', 'contains'], ['సంతోష', 'starts']]) {
    const re = TextMatch.buildRegex(query, mode);
    const s = TextMatch.snippets(norm, re, 1, 70, joins)[0];
    assert.strictEqual(s.before + s.match + s.after, text.normalize('NFC'), query);
  }
  const [s] = TextMatch.snippets(norm, TextMatch.buildRegex('బాప్దాదా', 'exact'), 1, 70, joins);
  assert.strictEqual(s.match, word);

  // Through the index and its cache; a cache from before (version 1, no joiners) is read again.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-joins-'));
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-joins-cache-'));
  fs.writeFileSync(path.join(dir, '31-12-15.txt'), text);
  const index = new FolderIndex(dir, cache);
  await index.refresh();
  const look = (ix) => ix.search('బాప్దాదా', { mode: 'exact' }).results[0].snippet.match;
  assert.strictEqual(look(index), word);
  const again = new FolderIndex(dir, cache);
  await again.loadCache();
  assert.strictEqual(look(again), word);
  const zlib = require('zlib');
  const st = fs.statSync(path.join(dir, '31-12-15.txt'));
  const v1 = { version: 1, root: dir, files: [{ rel: '31-12-15.txt', mtime: st.mtimeMs, size: st.size, text: TextMatch.normalize(text).normalize('NFC') }] };
  fs.writeFileSync(index.cachePath(), zlib.gzipSync(JSON.stringify(v1)));
  const old = new FolderIndex(dir, cache);
  await old.loadCache();
  assert.strictEqual(look(old), 'బాప్దాదా'); // usable at once, without the joiner
  const progress = [];
  await old.refresh((p) => progress.push(p.total));
  assert.strictEqual(progress[0], 1); // read again
  assert.strictEqual(look(old), word);
  assert.strictEqual(JSON.parse(zlib.gunzipSync(fs.readFileSync(index.cachePath()))).version, 2);
});

test('one date in every year', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-dates-'));
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-cache-'));
  const files = {
    '18-01-18.txt': 'Baba said: remember me',
    'am700118.txt': 'Avyakt Baba, 1970',
    'AV130118 (TEL).txt': 'no word here',
    '19-01-18.txt': 'Baba on the 19th',
    '18-02-18.txt': 'Baba in February',
    'notes.txt': 'Baba without a date',
  };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  const index = new FolderIndex(dir, cache);
  await index.refresh();

  // A word in the 18 January files of every year.
  const jan18 = index.search('Baba', { mode: 'exact', day: '18', month: '1' });
  assert.deepStrictEqual(jan18.results.map((r) => r.date), ['2018-01-18', '1970-01-18']);
  // No word: every 18 January file is listed, with or without the word.
  const all = index.search('', { day: '18', month: '1' });
  assert.deepStrictEqual(all.results.map((r) => r.name), ['18-01-18.txt', 'AV130118 (TEL).txt', 'am700118.txt']);
  assert.strictEqual(all.matches, 0);
  // Day alone, month alone, and with a year.
  assert.strictEqual(index.search('', { day: '18' }).files, 4);
  assert.strictEqual(index.search('Baba', { month: '2' }).files, 1);
  assert.strictEqual(index.search('Baba', { day: '18', month: '1', year: '1970' }).files, 1);
  // Oldest first, with files that have no date at the end.
  assert.deepStrictEqual(index.search('Baba', { mode: 'exact', sort: 'oldest' }).results.map((r) => r.date), ['1970-01-18', '2018-01-18', '2018-01-19', '2018-02-18', null]);
  // No word and no date: nothing.
  assert.strictEqual(index.search('', {}).files, 0);
  // The footer's list: files that couldn't be read and files with no text.
  fs.writeFileSync(path.join(dir, 'broken.docx'), 'PK\u0003\u0004 not a docx');
  fs.writeFileSync(path.join(dir, 'empty.txt'), '');
  await index.refresh();
  assert.deepStrictEqual(index.problems(), { failed: ['broken.docx'], noText: ['empty.txt'] });
});

test('indexing a folder of Word files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-samples-'));
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-cache-'));
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'make-samples.js'), dir]);

  const index = new FolderIndex(dir, cache);
  const stats = await index.refresh();
  assert.strictEqual(stats.files, 10); // lock file skipped
  assert.deepStrictEqual(stats.langs, { te: 6, hi: 2, en: 2 });
  assert.deepStrictEqual(stats.types, { docx: 6, rtf: 1, doc: 1, txt: 1, odt: 1 });

  const res = index.search('బాబా', { mode: 'starts' });
  assert.strictEqual(res.files, 6);
  const first = res.results[0];
  assert.strictEqual(first.date, '2025-03-15'); // newest first
  // బాబా, బాబాను, బా|బా (split by bold), బాబాతో, బా\u200cబా (joiner), బాబాను
  assert.strictEqual(first.count, 6);
  assert.strictEqual(index.sameDate(first.rel).length, 2);

  assert.strictEqual(index.search('బాబా', { mode: 'starts', lang: 'te', year: '2024' }).files, 2);
  assert.strictEqual(index.search('बाबा', { mode: 'exact' }).matches, 3);
  // RTF (bold run), RTF saved as .doc, UTF-8 .txt and .odt with XML escapes are all read.
  assert.strictEqual(index.search('బాబా', { mode: 'exact', year: '2025' }).results.find((r) => r.ext === 'rtf').count, 1);
  assert.strictEqual(index.search('బాబాకు', { mode: 'exact' }).results[0].ext, 'doc');
  assert.strictEqual(index.search('peaceful <always>', { mode: 'contains' }).results[0].ext, 'odt');

  // Only the chosen file types are searched.
  index.setTypes(['docx']);
  const docxOnly = await index.refresh();
  assert.strictEqual(docxOnly.files, 6);
  assert.deepStrictEqual(docxOnly.types, { docx: 6 });
  index.setTypes(['docx', 'doc', 'rtf', 'odt', 'txt']);
  await index.refresh();

  // A second start reads nothing again: everything comes from the cache.
  const again = new FolderIndex(dir, cache);
  await again.loadCache();
  let reread = 0;
  await again.refresh(({ total }) => {
    reread = total;
  });
  assert.strictEqual(reread, 0);
  assert.strictEqual(again.search('బాబా', { mode: 'starts' }).matches, res.matches);
});

// A small PDF written by hand: each line is placed with Td, like a PDF from a word processor.
// lines: array of [text, gapBelowPrevious]; no lines gives a page with no text (like a scan).
function makePdf(lines) {
  const esc = (s) => s.replace(/[\\()]/g, '\\$&');
  let content = 'BT /F1 12 Tf 72 720 Td 14 TL\n';
  lines.forEach(([text, gap], i) => {
    if (i) content += `0 -${gap} Td\n`;
    content += `(${esc(text)}) Tj\n`;
  });
  content += 'ET';
  if (!lines.length) content = '0 0 1 rg 72 600 200 100 re f';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(pdf, 'latin1');
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

test('PDF files', async () => {
  const { readText, readHtml } = require('../src/readers');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-pdf-'));
  fs.mkdirSync(path.join(dir, 'English'));
  fs.mkdirSync(path.join(dir, 'Telugu'));
  fs.mkdirSync(path.join(dir, '#recycle'));
  fs.mkdirSync(path.join(dir, '@eaDir'));
  fs.writeFileSync(
    path.join(dir, 'English', 'Murli_2025-04-01.pdf'),
    makePdf([
      ['Essence: Sweet children, remember Baba and your sins will be cut away. This line is long', 0],
      ['enough to reach the right margin of the page.', 14],
      ['Question: Who is the Ocean of Knowledge? Baba.', 14],
      ['Om shanti. Remember the Father.', 30],
    ])
  );
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'telugu-word.pdf'), path.join(dir, 'Telugu', 'Sakar_2025-03-15.pdf'));
  fs.writeFileSync(path.join(dir, 'Telugu', 'Notice_2025-03-16.pdf'), makePdf([])); // pictures only
  fs.writeFileSync(path.join(dir, '#recycle', 'Murli_2025-04-02.pdf'), makePdf([['Baba in the recycle bin', 0]]));
  fs.writeFileSync(path.join(dir, '@eaDir', 'Murli_2025-04-03.pdf'), makePdf([['Baba in a thumbnail folder', 0]]));

  // English: lines joined into paragraphs (a long line continues, a short one ends the paragraph).
  const html = await readHtml(path.join(dir, 'English', 'Murli_2025-04-01.pdf'));
  assert.equal(html.split('<p>').length - 1, 3, html);
  assert.match(html, /<p>Essence: .*long enough to reach/);
  assert.match(await readText(path.join(dir, 'English', 'Murli_2025-04-01.pdf')), /Om shanti\. Remember the Father\./);

  // Telugu saved as PDF by Word: the text is there, with a stray space inside some words.
  const te = await readText(path.join(dir, 'Telugu', 'Sakar_2025-03-15.pdf'));
  assert.match(te, /బాబా మీకు ప్రతిరోజూ/);
  assert.match(te, /అప్పు డు/);

  const index = new FolderIndex(dir, fs.mkdtempSync(path.join(os.tmpdir(), 'murli-pdf-cache-')));
  await index.loadCache();
  const stats = await index.refresh();
  assert.equal(stats.files, 3, 'the #recycle and @eaDir folders are skipped');
  assert.equal(stats.types.pdf, 3);
  assert.equal(stats.noText, 1);
  assert.equal(stats.langs.te, 1);

  // The stray spaces don't hide a Telugu word, in the index and in the viewer's matching.
  const r = index.search('అప్పుడు', { mode: 'exact' });
  assert.equal(r.files, 1);
  assert.equal(r.results[0].rel, path.join('Telugu', 'Sakar_2025-03-15.pdf'));
  assert.equal(index.search('వినిపిస్తున్నారు', { mode: 'exact' }).matches, 1);
  assert.equal(index.search('స్మృతి', { mode: 'starts' }).matches, 1);
  assert.equal(index.search('బాబా', { mode: 'starts' }).matches, 6);
  assert.equal(index.search('baba', { mode: 'exact' }).matches, 2);
  assert.equal(TextMatch.countMatches(TextMatch.normalize(te), TextMatch.buildRegex('అప్పుడు', 'exact', true)), 1);
  // Only for Indian scripts: in English, "into" must not match "in to".
  assert.equal(TextMatch.countMatches('go in to the room', TextMatch.buildRegex('into', 'exact', true)), 0);
  assert.equal(TextMatch.countMatches(TextMatch.normalize('అప్పుడు'), TextMatch.buildRegex('అప్పుడు', 'exact', false)), 1);
});

test('a file made from printed pages keeps its lines, indents and centring', async () => {
  const JSZip = require('jszip');
  const line = 'यह एक छपी हुई पंक्ति है जो पन्ने के एक किनारे से दूसरे किनारे तक जाती है और फिर अगली पंक्ति में चलती है';
  // [text, indent in twentieths of a point, alignment]
  const rows = [['पाठ का नाम', 0, 'center'], ...Array.from({ length: 12 }, () => [line, 560, 'left']), ['एक छोटी पंक्ति', 1760, 'left']];
  const xml = rows
    .map(([t, left, jc]) => `<w:p><w:pPr><w:ind w:left="${left}"/><w:jc w:val="${jc}"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>${t}</w:t></w:r></w:p>`)
    .join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${xml}</w:body></w:document>`);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'murli-lines-')), 'lines.docx');
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));

  const html = await readHtml(file);
  assert.strictEqual(hasPrintedLines(html), true);
  assert.ok(html.startsWith('<p class="center">पाठ का नाम</p>'), html.slice(0, 60));
  assert.strictEqual(html.split(`<p>${line}</p>`).length - 1, 12); // the usual indent of the file: no class
  assert.ok(html.endsWith('<p class="in5">एक छोटी पंक्ति</p>')); // (1760 - 560) / 20 = 60 points, 5 letters of 12 points
  assert.strictEqual((await readText(file)).split(line).length - 1, 12);

  // Real paragraphs are longer than a printed line, and a short note has no lines to keep.
  const paragraphs = (n, text) => `<p>${text}</p>`.repeat(n);
  assert.strictEqual(hasPrintedLines(paragraphs(12, line) + paragraphs(1, line + line)), false);
  assert.strictEqual(hasPrintedLines(paragraphs(5, line)), false);
  assert.strictEqual(hasPrintedLines(paragraphs(20, 'गीत की पंक्ति')), false);
});

// A stand-in for electron-updater that does nothing by itself: the test sends its events.
function fakeUpdates(auto) {
  const updater = new (require('events').EventEmitter)();
  const calls = [];
  updater.checkForUpdates = async () => calls.push('check');
  updater.downloadUpdate = async () => calls.push('download');
  updater.quitAndInstall = (...args) => calls.push(['install', ...args]);
  const saved = [];
  const updates = createUpdates({ updater, version: '1.0.0', auto, saveAuto: (on) => saved.push(on), onChange: () => {} });
  return { updater, updates, calls, saved, status: () => updates.state().status };
}

test('automatic updates: found, downloaded, and installed when the app closes', () => {
  const { updater, updates, calls, status } = fakeUpdates(true);
  updates.check();
  updates.check(); // already checking
  assert.deepStrictEqual(calls, ['check']);
  updater.emit('update-available', { version: '1.1.0' });
  assert.deepStrictEqual(calls, ['check', 'download']);
  updater.emit('download-progress', { percent: 41.7 });
  assert.deepStrictEqual([status(), updates.state().percent, updates.state().next], ['downloading', 41, '1.1.0']);
  updates.restart(); // not downloaded yet: nothing to install
  updater.emit('update-downloaded', { version: '1.1.0' });
  assert.strictEqual(status(), 'ready');
  assert.strictEqual(updater.autoInstallOnAppQuit, true);
  updater.emit('error', new Error('offline')); // the downloaded version is still there
  assert.strictEqual(status(), 'ready');
  updates.restart();
  assert.deepStrictEqual(calls, ['check', 'download', ['install', true, true]]);
});

test('automatic updates off: nothing is downloaded or installed unless asked', () => {
  const { updater, updates, calls, saved, status } = fakeUpdates(false);
  updates.start();
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(updater.autoInstallOnAppQuit, false);
  updates.check(true);
  updater.emit('update-available', { version: '1.1.0' });
  assert.deepStrictEqual([status(), calls], ['available', ['check']]);
  updates.download(true);
  assert.deepStrictEqual([status(), calls], ['downloading', ['check', 'download']]);
  assert.strictEqual(updater.autoInstallOnAppQuit, true); // this version was asked for
  updater.emit('update-downloaded', { version: '1.1.0' });
  updates.setAuto(false);
  assert.strictEqual(updater.autoInstallOnAppQuit, false);
  assert.deepStrictEqual(saved, [false]);

  // Turning the option on gets a version that was already found.
  const later = fakeUpdates(false);
  later.updates.check(true);
  later.updater.emit('update-available', { version: '1.1.0' });
  later.updates.setAuto(true);
  assert.deepStrictEqual(later.calls, ['check', 'download']);
  later.updates.setAuto(false);
});

test('no internet: shown only when the user asked', () => {
  const { updater, updates, status } = fakeUpdates(true);
  updates.check();
  updater.emit('error', new Error('offline'));
  assert.strictEqual(status(), 'idle');
  updates.check(true);
  updater.emit('error', new Error('offline'));
  assert.strictEqual(status(), 'error');
  updates.check(true);
  updater.emit('update-not-available', { version: '1.0.0' });
  assert.strictEqual(status(), 'latest');
});

const previewOf = (text, query, printed) => {
  const [s] = TextMatch.snippets(TextMatch.normalize(text), TextMatch.buildRegex(query, 'exact'), 1, 70, null, printed);
  return `${s.before}[${s.match}]${s.after}`;
};

test('the preview in the list keeps paragraphs apart', () => {
  // Word files have an empty line between paragraphs in their text, RTF files have none.
  const parts = ['The garden was quiet.', 'Second part:-  the \t children came', 'and watered it.'];
  for (const gap of ['\n\n', '\n', ' \n \n\n ']) {
    assert.strictEqual(previewOf(parts.join(gap), 'children'), 'The garden was quiet.\nSecond part:- the [children] came\nand watered it.');
  }
  assert.strictEqual(previewOf('one two\n\nthree four', 'two three'), 'one [two\nthree] four'); // a phrase over two paragraphs
  assert.strictEqual(previewOf('one\n\ntwo\n\n', 'two'), 'one\n[two]'); // nothing after the last one
});

test('the preview joins printed lines, and keeps real paragraphs apart', () => {
  const line = 'यह एक छपी हुई पंक्ति है जो पन्ने के एक किनारे से दूसरे किनारे तक जाती है और फिर अगली';
  const text = [
    ...Array(9).fill(line),
    'पंक्ति में माली आया।', // a short line ends its paragraph
    line,
    line + ' पौधा', // a full line, but the next one starts with a label
    'वरदान:- बगीचे में रोज़ पानी देने वाले सदा खुश और सबको छाया देने वाले सच्चे माली भव',
    'जो बच्चे बगीचे में रोज़ पानी देते हैं उनके फूल सदा खिले रहते हैं और सबको खुशबू देते हैं',
    'और फिर सब मिलकर गीत गाते हैं।',
  ].join('\n\n');
  assert.strictEqual(TextMatch.hasPrintedLines(text), true);
  assert.match(previewOf(text, 'माली आया', true), /अगली पंक्ति में \[माली आया\]।\nयह एक छपी/);
  assert.match(previewOf(text, 'पौधा', true), /फिर अगली \[पौधा\]\nवरदान:- बगीचे/);
  assert.match(previewOf(text, 'सच्चे माली', true), /\[सच्चे माली\] भव\nजो बच्चे/);
  assert.match(previewOf(text, 'गीत', true), /खुशबू देते हैं और फिर सब मिलकर \[गीत\] गाते हैं।$/);
});

/* ---------- Search by picture ---------- */
// The text in test/fixtures/*-picture.png (made up).
const PICTURES = {
  hi: ['hindi-picture.png', 'सुबह बगीचे में बच्चों ने फूलों को पानी दिया। शिक्षक ने कहा कि हर पौधे की देखभाल प्यार से करो। फिर सबने मिलकर एक मीठा गीत गाया और घर लौट आये।'],
  te: ['telugu-picture.png', 'ఉదయం తోటలో పిల్లలు పూల మొక్కలకు నీళ్లు పోశారు. ప్రతి మొక్కను ప్రేమగా చూసుకోండి అని గురువు చెప్పారు. తర్వాత అందరూ కలిసి ఒక పాట పాడి ఇంటికి వెళ్లారు.'],
  en: ['english-picture.png', 'In the morning the children watered the flowers in the garden. The teacher asked them to look after every plant with love. Then they all sang a song together and went home.'],
};

test('a passage is found in spite of wrong letters, spaces and line breaks', () => {
  const [, text] = PICTURES.hi;
  const file = TextMatch.normalize(`पहला पाठ। बच्चों की कहानी सुनो।\n\n${text.replace(/ /g, (s, i) => (i % 3 ? s : '\n'))}\n\nदूसरा पाठ। घर में सब सुखी थे।`);
  const start = file.indexOf('सुबह');
  const end = file.indexOf('आये') + 'आये'.length;

  const same = TextMatch.buildPassage(text).find(file);
  assert.strictEqual(same.score, 1);
  assert.deepStrictEqual([same.start, same.end], [start, end]);

  // OCR mistakes: a wrong letter, a missing dot, a split word, a quote mark that isn't there.
  const read = `'${text.replace('शिक्षक', 'शिश्षक').replace('बच्चों', 'बच्चो').replace('देखभाल', 'देख भाल')}`;
  assert.notStrictEqual(read.slice(1), text);
  const misread = TextMatch.buildPassage(read).find(file);
  assert.ok(misread.score > 0.95, String(misread.score));
  assert.deepStrictEqual([misread.start, misread.end], [start, end]);

  // Another text is not found, and a few letters are too little to look for.
  const other = TextMatch.buildPassage(text).find(TextMatch.normalize('आज बाज़ार में बहुत भीड़ थी और सब लोग सब्ज़ी खरीद रहे थे।'));
  assert.ok(!other || other.score < 0.35);
  assert.strictEqual(TextMatch.buildPassage(' ।-? अब'), null);
});

test('words before a passage that are also in it are not part of it', () => {
  const passage = TextMatch.buildPassage('The sweetest children remember that the world is about to change');
  const file = 'Sweet children, stay here. The sweetest children remember that the world is about to change. Children, go home.';
  const { start, end } = passage.find(file);
  assert.strictEqual(file.slice(start, end), 'The sweetest children remember that the world is about to change');
  // A phrase that the passage itself has twice stays, both times.
  const twice = 'go home sweet children and listen well, go home sweet children and sleep now';
  const at = TextMatch.buildPassage(twice).find(`first, ${twice}, last`);
  assert.deepStrictEqual([at.start, at.end], [7, 7 + twice.length]);
});

test('the files that contain the text of a picture, the closest first', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-passage-'));
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-passage-cache-'));
  const [, text] = PICTURES.en;
  const write = (name, s) => fs.writeFileSync(path.join(dir, name), s);
  write('05-06-23.txt', `Morning class.\n${text}\nThe end.`);
  write('05-06-24.txt', `Morning class.\n${text}\nThe end.`);
  write('07-08-24.txt', `Evening class.\n${text.slice(0, 115)}. Nobody else came that day, and it rained until night.`);
  write('09-09-24.txt', 'The market was full of people. They were buying fruit and rice for the feast.');
  const index = new FolderIndex(dir, cache);
  await index.refresh();

  const found = index.searchPassage(text.replace('watered', 'waterod'));
  assert.strictEqual(found.close, true);
  assert.deepStrictEqual(found.results.map((r) => r.name), ['05-06-24.txt', '05-06-23.txt', '07-08-24.txt']); // equal scores: newest first
  assert.ok(found.results[0].score > 0.98 && found.results[2].score < 0.9);
  assert.ok(found.results[0].snippet.match.startsWith('In the morning the children watered'));
  assert.deepStrictEqual(index.searchPassage(text, { year: '2023' }).results.map((r) => r.name), ['05-06-23.txt']);
  assert.strictEqual(index.searchPassage(text, { lang: 'te' }).files, 0);

  const missing = index.searchPassage('Yesterday two engineers repaired the old bridge across the river without any help');
  assert.strictEqual(missing.close, false);
  assert.strictEqual(index.searchPassage('ab').files, 0);
});

// The languages are read at the same time: each picture has its own worker thread.
test('the text in a picture is read in its own language', { concurrency: true }, async (t) => {
  const picture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));
  await Promise.all([
    ...Object.entries(PICTURES).map(([lang, [name, text]]) =>
      t.test(name, async () => {
        const progress = [];
        // Hindi is tried first; the others are found because Hindi doesn't fit.
        const read = await readPicture(picture(name), { likely: ['hi'], onProgress: (p) => progress.push(p) });
        assert.strictEqual(read.lang, lang);
        assert.ok(read.sure, `confidence ${read.confidence}`);
        const at = TextMatch.buildPassage(read.text).find(TextMatch.normalize(`${text}`));
        assert.ok(at && at.score > 0.9, `${at && at.score}: ${read.text}`);
        assert.ok(progress.length && progress.every((p) => p >= 0 && p <= 1));
      })
    ),
    t.test('not a picture', () => assert.rejects(readPicture(Buffer.from('not a picture')))),
  ]);
});
