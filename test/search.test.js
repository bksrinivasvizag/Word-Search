const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const TextMatch = require('../src/textmatch');
const { FolderIndex, findDate, detectLanguage } = require('../src/indexer');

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
  assert.strictEqual(count('బా‌బా వచ్చారు', 'బాబా', 'exact'), 1);
  assert.strictEqual(count('మంచి వైపు', 'వైపు', 'exact'), 1);
  assert.strictEqual(count('మంచి వైపు', 'వైపు', 'exact'), 1);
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
  const original = 'x బా‌బా y';
  const { text, map } = TextMatch.normalizeWithMap(original);
  assert.strictEqual(text, TextMatch.normalize(original));
  const regex = TextMatch.buildRegex('బాబా', 'exact');
  let range;
  TextMatch.forEachMatch(text, regex, (s, e) => {
    range = [map[s], map[e - 1] + 1];
  });
  assert.strictEqual(original.slice(range[0], range[1]), 'బా‌బా');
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

test('indexing a folder of Word files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-samples-'));
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'murli-cache-'));
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'make-samples.js'), dir]);

  const index = new FolderIndex(dir, cache);
  const stats = await index.refresh();
  assert.strictEqual(stats.files, 6); // lock file skipped
  assert.strictEqual(stats.oldDocFiles, 1);
  assert.deepStrictEqual(stats.langs, { te: 4, hi: 1, en: 1 });

  const res = index.search('బాబా', { mode: 'starts' });
  assert.strictEqual(res.files, 4);
  const first = res.results[0];
  assert.strictEqual(first.date, '2025-03-15'); // newest first
  // బాబా, బాబాను, బా|బా (split by bold), బాబాతో, బా‌బా (joiner), బాబాను
  assert.strictEqual(first.count, 6);
  assert.strictEqual(index.sameDate(first.rel).length, 2);

  assert.strictEqual(index.search('బాబా', { mode: 'starts', lang: 'te', year: '2024' }).files, 2);
  assert.strictEqual(index.search('बाबा', { mode: 'exact' }).matches, 2);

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
