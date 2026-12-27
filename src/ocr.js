// Reads the Telugu, Hindi or English text in a picture (OCR), on this computer: Tesseract runs in a
// worker thread and its language files come with the app, so no picture is sent anywhere.
const path = require('path');

// The app's language codes -> Tesseract's.
const LANGS = { te: 'tel', hi: 'hin', en: 'eng' };
const LETTERS = { te: /[ఀ-౿]/g, hi: /[ऀ-ॿ]/g, en: /[a-z]/gi };

// Read in its own language a picture gets a confidence of 70 to 95, in another one 10 to 45.
const SURE = 60;
const START_TIMEOUT = 30000;

const dataFolder = (code) => path.join(path.dirname(require.resolve(`@tesseract.js-data/${code}/package.json`)), '4.0.0_best_int');

async function readAs(lang, picture, onProgress) {
  const { createWorker, OEM } = require('tesseract.js'); // loaded at the first picture, not at every start
  const code = LANGS[lang];
  const starting = createWorker(code, OEM.LSTM_ONLY, {
    langPath: dataFolder(code),
    cacheMethod: 'none', // the language file is already on the disk: don't write another copy
    logger: (m) => m.status === 'recognizing text' && onProgress(m.progress),
    errorHandler: () => {}, // the calls below reject too; without this the package throws outside them
  });
  let timer;
  const tooLong = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("the text reader didn't start")), START_TIMEOUT);
  });
  const worker = await Promise.race([starting, tooLong]).finally(() => clearTimeout(timer));
  try {
    const { data } = await worker.recognize(picture, { rotateAuto: true }); // straightens a tilted photo
    const text = data.text.trim();
    const letters = (text.match(LETTERS[lang]) || []).length;
    return { lang, text, confidence: letters ? data.confidence : 0 };
  } finally {
    await worker.terminate();
  }
}

// picture: the bytes of a PNG, JPEG or BMP. likely: language codes, the likeliest first; the others are
// tried only when the first doesn't fit. Returns { text, lang, confidence (0 to 100), sure }.
async function readPicture(picture, { likely = [], onProgress = () => {} } = {}) {
  const order = [...new Set([...likely, 'hi', 'te', 'en'])].filter((l) => LANGS[l]);
  const [first, ...others] = order;
  const readings = [await readAs(first, picture, onProgress)];
  if (readings[0].confidence < SURE) {
    const done = others.map(() => 0);
    readings.push(
      ...(await Promise.all(
        others.map((lang, i) =>
          readAs(lang, picture, (p) => {
            done[i] = p;
            onProgress(done.reduce((a, b) => a + b, 0) / done.length);
          })
        )
      ))
    );
  }
  const best = readings.reduce((a, b) => (b.confidence > a.confidence ? b : a));
  if (!best.confidence) return { text: '', lang: null, confidence: 0, sure: false };
  return { ...best, sure: best.confidence >= SURE };
}

module.exports = { readPicture };
