// Writes a small folder of sample document files (.docx, .rtf, .odt, .txt) (made-up text) to try the app and to run the tests:
//   node scripts/make-samples.js [output folder]     (default: ./samples)
// The files include the cases that trip up Telugu search: a word split across bold and normal
// formatting, an invisible joiner inside a word, and a vowel sign stored in decomposed form.
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const out = path.resolve(process.argv[2] || path.join(__dirname, '..', 'samples'));

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// paragraphs: array of strings, or arrays of runs { t, b } for mixed formatting
function documentXml(paragraphs) {
  const body = paragraphs
    .map((p) => {
      const runs = (typeof p === 'string' ? [{ t: p }] : p)
        .map((r) => `<w:r>${r.b ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${esc(r.t)}</w:t></w:r>`)
        .join('');
      return `<w:p>${runs}</w:p>`;
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${body}<w:sectPr/></w:body></w:document>`
  );
}

async function writeDocx(rel, paragraphs) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  );
  zip.file('word/document.xml', documentXml(paragraphs));
  const file = path.join(out, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

// RTF the way Word writes it: characters beyond ASCII as \uN followed by a '?' fallback.
function writeRtf(rel, paragraphs) {
  const enc = (t) =>
    [...t]
      .map((ch) => {
        const c = ch.charCodeAt(0);
        if (ch === '\\' || ch === '{' || ch === '}') return '\\' + ch;
        if (c < 128) return ch;
        return `\\u${c > 32767 ? c - 65536 : c}?`;
      })
      .join('');
  const body = paragraphs
    .map((p) => (typeof p === 'string' ? [{ t: p }] : p).map((r) => (r.b ? `{\\b ${enc(r.t)}}` : enc(r.t))).join('') + '\\par\n')
    .join('');
  const rtf = `{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0{\\fonttbl{\\f0 Nirmala UI;}}{\\*\\generator sample;}\n${body}}`;
  const file = path.join(out, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rtf, 'latin1');
}

async function writeOdt(rel, paragraphs) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
  zip.file(
    'META-INF/manifest.xml',
    '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">' +
      '<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>' +
      '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>'
  );
  zip.file(
    'content.xml',
    '<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
      'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2"><office:body><office:text>' +
      paragraphs.map((p) => `<text:p>${esc(p)}</text:p>`).join('') +
      '</office:text></office:body></office:document-content>'
  );
  const file = path.join(out, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

const ZWNJ = '\u200c';
const VAI_DECOMPOSED = '\u0c46\u0c56'; // ై written as two code points

const SAMPLES = {
  'Telugu/Sakar_2025-03-15.docx': [
    'ఉదయం మురళి · 15 మార్చి 2025',
    'మధురమైన పిల్లలూ, బాబా మీకు ప్రతిరోజూ కొత్త విషయాలు వినిపిస్తున్నారు. ఈ విషయాలను ధారణ చేసి ఇతరులకు కూడా వినిపించండి.',
    'బాబాను స్మృతి చేస్తూ ప్రతి కర్మ చేయండి. అప్పుడు మీ బుద్ధి శాంతిగా, స్థిరంగా ఉంటుంది.',
    [{ t: 'ఈ రోజు ' }, { t: 'బా', b: true }, { t: 'బా చెప్పిన మాటలు గుర్తుంచుకోండి.' }],
    'ప్రతి రోజు కొంత సమయం బాబాతో మాట్లాడండి, మీ రోజంతా తేలికగా గడుస్తుంది.',
    `బా${ZWNJ}బా ఎల్లప్పుడూ తోడుగా ఉంటారు. శాంతి మీ సహజ స్వభావం.`,
    'ధారణ: ప్రతి గంటకు ఒకసారి ఒక నిమిషం మౌనంగా ఉండి బాబాను గుర్తు చేసుకోండి.',
  ],
  'Telugu/Avyakt_2025-02-02.docx': [
    'అవ్యక్త మురళి · 02-02-2025',
    'ఈ రోజు బాబా పిల్లలందరినీ చూసి సంతోషిస్తున్నారు.',
    'ప్రతి ఒక్కరూ తమ శ్రేష్ఠ స్థితిలో స్థిరంగా ఉండండి. శాంతి మీ శక్తి.',
  ],
  'Telugu/Sakar_2024-12-28.docx': [
    'ఉదయం మురళి · 28 డిసెంబర్ 2024',
    'బాబాతో సంబంధం జోడించి ఉంచుకోండి, అప్పుడు ప్రతి పని సులభం అవుతుంది.',
    `మీ దృష్టి ఎల్లప్పుడూ మంచి వ${VAI_DECOMPOSED}పు ఉండాలి.`,
  ],
  'Telugu/Sakar_2024-11-11.docx': [
    'ఉదయం మురళి · 11-11-2024',
    'బాబా చెప్తున్నారు: ఉదయాన్నే లేచి కొంత సమయం శాంతిగా కూర్చోండి.',
    'ఈ రోజు మొత్తం సంతోషంగా ఉండండి.',
  ],
  'Hindi/Sakar_2025-03-15.docx': [
    'प्रातः मुरली · 15-03-2025',
    'मीठे बच्चे, बाबा तुम्हें रोज़ नई बातें सुनाते हैं। इन बातों को धारण कर दूसरों को भी सुनाओ।',
    'बाबा को याद करते हुए हर कर्म करो, तो बुद्धि शान्त और स्थिर रहेगी।',
    'शान्ति तुम्हारा स्वधर्म है।',
  ],
  'English/Sakar_2025-03-15.docx': [
    'Morning Murli · 15-03-2025',
    'Sweet children, Baba tells you new things every day. Imbibe them and share them with others.',
    "Remember baba while doing every action; then your intellect stays peaceful and stable. Baba's love is constant.",
    'Peace is your original nature.',
  ],
};

(async () => {
  for (const [rel, paragraphs] of Object.entries(SAMPLES)) await writeDocx(rel, paragraphs);
  writeRtf('Telugu/Sakar_2025-01-10.rtf', [
    'ఉదయం మురళి · 10-01-2025',
    [{ t: 'మధురమైన పిల్లలూ, ' }, { t: 'బాబా', b: true }, { t: ' మిమ్మల్ని ప్రేమతో గుర్తు చేసుకుంటున్నారు.' }],
    'శాంతి మరియు సంతోషం మీ ఖజానా.',
  ]);
  // Word often saves RTF under a .doc name; the app reads it by its content, not its name.
  writeRtf('Telugu/Sakar_2025-01-11.doc', ['ఉదయం మురళి · 11-01-2025', 'బాబాకు ధన్యవాదాలు చెప్పండి.']);
  fs.writeFileSync(
    path.join(out, 'Hindi', 'Sakar_2025-01-10.txt'),
    'प्रातः मुरली · 10-01-2025\r\nमीठे बच्चे, बाबा कहते हैं — सदा खुश रहो।\r\nशान्ति ही शक्ति है।\r\n',
    'utf8'
  );
  await writeOdt('English/Sakar_2025-01-10.odt', ['Morning Murli · 10-01-2025', 'Baba says: stay happy & peaceful <always>.']);
  // A Word lock file (must be ignored).
  fs.writeFileSync(path.join(out, 'Telugu', '~$kar_2025-03-15.docx'), 'Word lock file');
  console.log(`Sample files written to ${out}`);
})();
