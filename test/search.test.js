const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const TextMatch = require('../src/textmatch');
const { FolderIndex, findDate, dateFromName, detectLanguage } = require('../src/indexer');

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
