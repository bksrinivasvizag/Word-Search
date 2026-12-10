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

  // Short preview around the first match(es), recomposed (NFC) for display.
  function snippets(normText, regex, max = 1, radius = 70) {
    const out = [];
    forEachMatch(normText, regex, (s, e) => {
      let a = Math.max(0, s - radius);
      let b = Math.min(normText.length, e + radius);
      // Do not start or end in the middle of a word.
      while (a > 0 && a < s && !/\s/.test(normText[a - 1])) a++;
      while (b < normText.length && b > e && !/\s/.test(normText[b])) b--;
      const clean = (t) => t.replace(/\s+/g, ' ').normalize('NFC');
      out.push({
        before: (a > 0 ? '…' : '') + clean(normText.slice(a, s)).trimStart(),
        match: clean(normText.slice(s, e)),
        after: clean(normText.slice(e, b)).trimEnd() + (b < normText.length ? '…' : ''),
      });
      return out.length < max;
    });
    return out;
  }

  return { MODES, normalize, normalizeWithMap, buildRegex, forEachMatch, countMatches, snippets };
});
