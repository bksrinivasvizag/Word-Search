// Matching rules shared by the search index (main process) and the document viewer (renderer),
// so a file's match count in the results list equals the number of highlights in the viewer.
//
// Telugu and Devanagari text from Word often carries invisible joiners (ZWJ/ZWNJ) and can store
// the same vowel sign in composed or decomposed form. Both the text and the query are reduced to
// the same form before matching: canonical decomposition (NFD) with invisible characters removed.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TextMatch = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const IGNORABLE_RE = /[\u00ad\u200b-\u200d\u2060\ufeff]/g;
  const IGNORABLE = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);

  // A "word character" in any script: letters, vowel signs / virama (marks) and digits.
  const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}]';
  const WORD_CHAR_RE = new RegExp(WORD_CHAR, 'u');

  const MODES = ['exact', 'starts', 'contains'];

  function normalize(text) {
    return String(text || '').normalize('NFD').replace(IGNORABLE_RE, '');
  }

  // Same result as normalize(), plus map[i] = index in `text` of the character that produced out[i].
  // Used by the viewer to turn a match in the normalized text back into a range of the page's text.
  function normalizeWithMap(text) {
    const parts = [];
    const map = [];
    for (let i = 0; i < text.length; ) {
      const cp = text.codePointAt(i);
      const len = cp > 0xffff ? 2 : 1;
      if (!IGNORABLE.has(cp)) {
        const piece = String.fromCodePoint(cp).normalize('NFD');
        parts.push(piece);
        for (let k = 0; k < piece.length; k++) map.push(i);
      }
      i += len;
    }
    return { text: parts.join(''), map };
  }

  // Same normalized text as normalize(), plus where the invisible characters were taken out, so the
  // file's own letters can be put back for display. A ZWNJ after a virama (బాప్\u200cదాదా) keeps two
  // letters from joining; without it the font draws a conjunct (బాప్దాదా). Search ignores it, the
  // list should still show the word as the file has it.
  // joins.at[i] = index in the normalized text of the character that came after the removed one,
  // joins.chars[i] = the removed character. joins is null when the text has none.
  function normalizeKeepingJoins(text) {
    const nfd = String(text || '').normalize('NFD');
    const at = [];
    let chars = '';
    let norm = '';
    let last = 0;
    IGNORABLE_RE.lastIndex = 0;
    let m;
    while ((m = IGNORABLE_RE.exec(nfd)) !== null) {
      norm += nfd.slice(last, m.index);
      at.push(norm.length);
      chars += m[0];
      last = m.index + 1;
    }
    if (!at.length) return { norm: nfd, joins: null };
    norm += nfd.slice(last);
    return { norm, joins: { at: Int32Array.from(at), chars } };
  }

  // normText.slice(from, to) with the removed characters put back. A removed character sits between
  // two letters; it goes with the letter before it (the virama it belongs to), so it is put back in
  // the slice that holds that letter.
  function withJoins(normText, joins, from, to) {
    if (!joins) return normText.slice(from, to);
    const { at, chars } = joins;
    let lo = 0, hi = at.length; // first i with at[i] > from
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[mid] > from) hi = mid;
      else lo = mid + 1;
    }
    let out = '';
    let pos = from;
    for (let i = lo; i < at.length && at[i] <= to; i++) {
      out += normText.slice(pos, at[i]) + chars[i];
      pos = at[i];
    }
    return out + normText.slice(pos, to);
  }

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }

  // Devanagari, Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada, Malayalam, Sinhala.
  const INDIC_RE = /[ऀ-෿]/;

  function looseWord(w) {
    const chars = Array.from(w);
    return chars
      .map((c, i) => {
        const gap = i > 0 && (INDIC_RE.test(c) || INDIC_RE.test(chars[i - 1])) ? '[ \\u00a0]?' : '';
        return gap + escapeRegex(c);
      })
      .join('');
  }

  // exact    : the whole word only            (బాబా finds బాబా, not బాబాకు)
  // starts   : the word and every form of it  (బాబా finds బాబా, బాబాకు, బాబాను; the whole form is highlighted)
  // contains : the letters anywhere, even inside other words
  // Several words in the query match as a phrase, with any spacing between them.
  //
  // loose (for text read from PDFs): a PDF stores letters by their place on the page, not as words.
  // Reading Telugu or Hindi back, a space sometimes appears inside a word where the letters are
  // shaped together (అప్పు డు for అప్పుడు). With loose, one such space is allowed between two
  // letters when either is in an Indian script. English is unchanged: "into" never matches "in to".
  function buildRegex(query, mode, loose = false) {
    const q = normalize(query).trim();
    if (!q) return null;
    const word = loose ? looseWord : escapeRegex;
    const body = q.split(/\s+/).map(word).join('\\s+');
    const before = `(?<!${WORD_CHAR})`;
    let source;
    if (mode === 'exact') source = `${before}${body}(?!${WORD_CHAR})`;
    else if (mode === 'contains') source = body;
    else source = `${before}${body}${WORD_CHAR}*`;
    return new RegExp(source, 'giu');
  }

  function forEachMatch(normText, regex, fn) {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(normText)) !== null) {
      if (m[0].length === 0) {
        regex.lastIndex++;
        continue;
      }
      if (fn(m.index, m.index + m[0].length) === false) break;
    }
  }

  function countMatches(normText, regex) {
    let n = 0;
    forEachMatch(normText, regex, () => {
      n++;
    });
    return n;
  }

  /* ---------- Paragraphs, for the previews in the list ---------- */
  // Many murli files were made from printed pages: every printed line is a paragraph of its own. Files
  // with real paragraphs have some far longer than a line.
  const LONGEST_LINE = 140; // letters; the lines of an A4 page have 90 to 125
  function hasPrintedLines(text) {
    let lines = 0;
    let long = 0;
    for (let from = 0; from < text.length; ) {
      let to = text.indexOf('\n', from);
      if (to < 0) to = text.length;
      const n = text.slice(from, to).trim().length;
      if (n > LONGEST_LINE) return false;
      if (n) lines++;
      if (n > 60) long++;
      from = to + 1;
    }
    return lines >= 10 && long >= lines * 0.4;
  }

  // In such a file, where does a real paragraph end? Where the first word of the next line would still
  // have fitted on the line, where the next line starts with a label (वरदान:-, 2), ओम् शान्ति।), and
  // after the title of the blessing, which ends in भव.
  const LABEL_RE = /^(?:[\p{L}\p{M}]{2,15}(?: [\p{L}\p{M}]{1,10}){0,4}\s?:\s?[-–—]|\(?\p{Nd}{1,2}\s?[).]\s|ओम् शान्ति\s?[।|])/u;
  const BLESSING_RE = /(?<![\p{L}\p{M}])भव[^\p{L}\p{N}]*$/u;

  // About how wide a line is printed, in letters: vowel signs above and below take no room.
  function printedWidth(line) {
    let w = 0;
    for (const c of line.replace(/\s+/g, ' ')) {
      if (c === ' ' || /\p{Mc}/u.test(c)) w += 0.45;
      else if (c === '\u094d') w -= 0.35; // the letter before it is drawn as a half letter
      else if (/[\p{L}\p{N}]/u.test(c)) w += 1;
      else if (!/\p{M}/u.test(c)) w += 0.4;
    }
    return w;
  }

  const lineBefore = (text, at) => {
    while (at > 0 && /\s/.test(text[at - 1])) at--;
    const from = text.lastIndexOf('\n', at - 1) + 1;
    return { from, text: at > 0 ? text.slice(from, at).trim() : '' };
  };
  const lineAfter = (text, at) => {
    while (at < text.length && /\s/.test(text[at])) at++;
    let to = text.indexOf('\n', at);
    if (to < 0) to = text.length;
    return { to, text: text.slice(at, to).trim() };
  };

  function endsParagraph(text, at) {
    const line = lineBefore(text, at);
    const next = lineAfter(text, at);
    if (LABEL_RE.test(next.text)) return true;
    const before = lineBefore(text, line.from).text;
    if (BLESSING_RE.test(line.text) && (LABEL_RE.test(line.text) || LABEL_RE.test(before))) return true;
    // Indented parts have shorter lines, so the room is that of the lines around this one.
    const room = Math.max(...[before, line.text, next.text, lineAfter(text, next.to).text].map(printedWidth));
    return printedWidth(line.text) + 0.45 + printedWidth(next.text.split(/\s/)[0]) < room * 0.88;
  }

  // Preview of the match normText.slice(s, e) with some text around it, recomposed (NFC) for display.
  // With joins (from normalizeKeepingJoins), the invisible characters are put back so words look as
  // in the file. Paragraphs are kept apart by a line break, all other spacing is one space.
  // printed: the file has printed lines (hasPrintedLines).
  function preview(normText, s, e, radius, joins = null, printed = false) {
    let a = Math.max(0, s - radius);
    let b = Math.min(normText.length, e + radius);
    // Do not start or end in the middle of a word.
    while (a > 0 && a < s && !/\s/.test(normText[a - 1])) a++;
    while (b < normText.length && b > e && !/\s/.test(normText[b])) b--;
    const breaks = [];
    for (let at = normText.indexOf('\n', a); at >= 0 && at < b; at = normText.indexOf('\n', at + 1)) {
      if (breaks.length && !normText.slice(breaks[breaks.length - 1], at).trim()) continue; // blank lines
      if (!printed || endsParagraph(normText, at)) breaks.push(at);
    }
    const clean = (x, y) => {
      const cuts = [x, ...breaks.filter((at) => at >= x && at < y), y];
      const parts = cuts.slice(1).map((to, i) => withJoins(normText, joins, cuts[i], to).replace(/\s+/g, ' '));
      return parts.join('\n').replace(/ ?\n ?/g, '\n').normalize('NFC');
    };
    return {
      before: (a > 0 ? '…' : '') + clean(a, s).trimStart(),
      match: clean(s, e),
      after: clean(e, b).trimEnd() + (b < normText.length ? '…' : ''),
    };
  }

  // Previews of the first match(es).
  function snippets(normText, regex, max = 1, radius = 70, joins = null, printed = false) {
    const out = [];
    forEachMatch(normText, regex, (s, e) => {
      out.push(preview(normText, s, e, radius, joins, printed));
      return out.length < max;
    });
    return out;
  }

  /* ---------- Passages: text read from a picture ---------- */
  // Reading a picture (OCR) gets a letter wrong here and there, and the file may break its lines or
  // space its words differently, so the whole text as a phrase would find nothing. Instead, both sides
  // are reduced to their letters only, the passage is cut into short overlapping pieces (up to 8
  // letters), and a file is scored by how much of the passage's pieces it has close together.

  // FOLD[char code] = the letter it counts as, or 0 for characters that don't count: spaces,
  // punctuation, and the small dots OCR most often misses in Devanagari (nukta, anusvara, chandrabindu,
  // visarga). Capital letters count as small, Telugu and Devanagari digits as 0-9.
  let FOLD = null;
  function foldTable() {
    if (FOLD) return FOLD;
    FOLD = new Uint16Array(65536);
    const skip = new Set([0x0901, 0x0902, 0x0903, 0x093c, 0x0c00, 0x0c01, 0x0c03]);
    for (let c = 1; c < 65536; c++) {
      if ((c >= 0xd800 && c <= 0xdfff) || (c >= 0x0300 && c <= 0x036f) || skip.has(c)) continue;
      const ch = String.fromCharCode(c);
      if (!WORD_CHAR_RE.test(ch)) continue;
      const low = ch.toLowerCase();
      FOLD[c] = low.length === 1 ? low.charCodeAt(0) : c;
    }
    for (const zero of [0x0966, 0x0c66]) for (let d = 0; d < 10; d++) FOLD[zero + d] = 0x30 + d;
    return FOLD;
  }

  const HASH = 0x01000193;
  const MIN_PASSAGE = 4; // letters

  // Returns { letters, find } or null when the text has fewer than 4 letters.
  // find(normText) returns the place where most of the passage is, { score, start, end }, or null.
  // score is the share of the passage's letters found there, 0 to 1.
  function buildPassage(text) {
    const fold = foldTable();
    const q = normalize(text);
    const letters = [];
    for (let i = 0; i < q.length; i++) {
      const c = fold[q.charCodeAt(i)];
      if (c) letters.push(c);
    }
    const n = letters.length;
    if (n < MIN_PASSAGE) return null;
    const size = Math.max(MIN_PASSAGE, Math.min(8, Math.floor(n / 6))); // letters in a piece

    // A rolling hash: each step adds the next letter and takes out the one that leaves the piece.
    let leave = 1;
    for (let i = 0; i < size; i++) leave = Math.imul(leave, HASH);
    const pieces = new Map(); // hash -> piece number
    const places = []; // places[piece] = where it is in the passage (a piece may repeat)
    const maybe = new Uint8Array(65536); // quick test that skips almost all of a file's text
    let hash = 0;
    for (let i = 0; i < n; i++) {
      hash = (Math.imul(hash, HASH) + letters[i] - (i >= size ? Math.imul(letters[i - size], leave) : 0)) | 0;
      if (i < size - 1) continue;
      let piece = pieces.get(hash);
      if (piece === undefined) {
        piece = places.length;
        pieces.set(hash, piece);
        places.push([]);
        maybe[(hash ^ (hash >>> 16)) & 0xffff] = 1;
      }
      places[piece].push(i - size + 1);
    }

    const span = Math.ceil(n * 1.5) + 60; // the passage may be a little longer in the file (a page header …)
    const farApart = size + 40;

    function find(normText) {
      const ring = new Uint16Array(size); // the last letters, and where they are in normText
      const ringAt = new Int32Array(size);
      const hits = []; // { piece, at: letter number in the file, start, end: in normText }
      let h = 0;
      let count = 0;
      for (let i = 0, len = normText.length; i < len; i++) {
        const c = fold[normText.charCodeAt(i)];
        if (!c) continue;
        const r = count % size;
        h = (Math.imul(h, HASH) + c - Math.imul(ring[r], leave)) | 0;
        ring[r] = c;
        ringAt[r] = i;
        count++;
        if (count < size || !maybe[(h ^ (h >>> 16)) & 0xffff]) continue;
        const piece = pieces.get(h);
        if (piece !== undefined) hits.push({ piece, at: count - size, start: ringAt[count % size], end: i + 1 });
      }
      if (!hits.length) return null;

      // The stretch of the file, about as long as the passage, with the most different pieces.
      const seen = new Uint32Array(places.length);
      let distinct = 0, most = 0, from = 0, to = 0, a = 0;
      for (let b = 0; b < hits.length; b++) {
        if (seen[hits[b].piece]++ === 0) distinct++;
        while (hits[b].at - hits[a].at > span) if (--seen[hits[a++].piece] === 0) distinct--;
        if (distinct > most) [most, from, to] = [distinct, a, b];
      }

      // Leave out words at the edges that only happen to be in the passage too: first those that are
      // there more often than in the passage, then small groups far from the rest.
      const times = new Map();
      for (let i = from; i <= to; i++) times.set(hits[i].piece, (times.get(hits[i].piece) || 0) + 1);
      const spare = ({ piece }) => {
        const extra = times.get(piece) > places[piece].length;
        if (extra) times.set(piece, times.get(piece) - 1);
        return extra;
      };
      while (from < to && spare(hits[from])) from++;
      while (to > from && spare(hits[to])) to--;
      const groups = [];
      for (let i = from; i <= to; i++) {
        if (i === from || hits[i].at - hits[i - 1].at > farApart) groups.push([]);
        groups[groups.length - 1].push(hits[i]);
      }
      const biggest = Math.max(...groups.map((g) => g.length));
      const kept = groups.filter((g) => g.length >= biggest * 0.1).flat();

      const found = new Uint8Array(n);
      for (const { piece } of kept) for (const p of places[piece]) found.fill(1, p, p + size);
      const isWord = (i) => i >= 0 && i < normText.length && WORD_CHAR_RE.test(normText[i]);
      let start = kept[0].start;
      let end = kept[kept.length - 1].end;
      while (isWord(start - 1)) start--;
      while (isWord(end)) end++;
      return { score: found.reduce((x, y) => x + y, 0) / n, start, end };
    }

    return { letters: n, find };
  }

  // Preview for the list: how the passage starts in the file.
  function passageSnippet(normText, { start, end }, joins = null, printed = false, longest = 180) {
    let e = end;
    if (end - start > longest) {
      e = start + longest;
      while (e > start + 1 && !/\s/.test(normText[e])) e--;
    }
    return preview(normText, start, e, 30, joins, printed);
  }

  return { MODES, normalize, normalizeWithMap, normalizeKeepingJoins, withJoins, buildRegex, forEachMatch, countMatches, hasPrintedLines, snippets, buildPassage, passageSnippet };
});
