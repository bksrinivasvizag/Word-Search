# Murli Search

A desktop app for Windows and macOS. You choose a folder of murli documents (Telugu, Hindi, English, all Unicode) and type or paste a word. The left block lists every file that contains it, with the date, the number of matches and a preview line. Clicking a file opens it in the right block, with every match highlighted.

## Run it

```powershell
npm install
npm start
```

The first time, choose your murli folder. Every document in it and its subfolders is read once, with progress shown in the bar at the top of the window. The text is cached, so later starts are instant, and only new or changed files are read again. The folder dialog opens at the folder you used last.

- **File types** (next to the folder at the top): tick which types to search: Word `.docx`, Word 97–2003 `.doc`, Rich Text `.rtf`, OpenDocument `.odt`, plain text `.txt`. All are ticked at first. Each type shows how many files the folder has. The real format is read from the file itself, so an RTF saved with a `.doc` name still works.
- **New files:** on a local drive, new or changed files are picked up at once. On a network share (such as `\\NAS\Murlis`), the folder is checked every 10 minutes, and **↻** checks it right away.

To try the app without your own files, run `npm run samples`. It writes a few made-up Telugu, Hindi and English files (`.docx`, `.rtf`, `.odt`, `.txt`) to `samples/`; choose that folder in the app.

## Searching

| Match | Finds for బాబా |
|---|---|
| Exact word | బాబా only |
| Starts with (default) | బాబా, బాబాను, బాబాతో, బాబాకు … |
| Contains | the letters anywhere, even inside other words |

- Several words match as a phrase.
- English matching ignores capital and small letters.
- Hidden joiner characters (ZWJ/ZWNJ) and composed or decomposed vowel signs don't stop a match.
- A word split across formatting in Word (part bold, part normal) is still found and highlighted.
- Filters: language (detected from the script) and year (read from the file name, or the first lines of the murli). Sort by newest first or by most matches.

## In the document block

- **‹ ›** (or F3 / Shift+F3) moves between matches. **A− / A+** changes the text size.
- **Open in Word**: on Windows, opens the file read-only in Word with every occurrence highlighted, using Word's temporary highlight, which isn't saved. On macOS, opens the file and copies the word, so ⌘F and paste finds it.
- **Same date** buttons open the murli of the same date in the other languages, when the folder has one.
- **Copy paragraph** copies the paragraph with the current match (or the selected text), followed by its date and file name.
- Select a word in the document to search for it.
- From any program: copy a word (Ctrl+C), then press **Ctrl+Shift+F** (⌘⇧F on Mac) to search it here.

## Notes

- A file that can't be read (damaged, or password-protected) is counted in the footer and skipped.
- Files in old non-Unicode fonts (Kruti Dev, Anu …) are read, but a Unicode search won't match them.

## Development

```powershell
npm test
```

- `src/textmatch.js`: matching rules shared by the search and the viewer, so the list's count always equals the highlights.
- `src/readers.js`: reads .docx, .doc, .rtf, .odt and .txt.
- `src/indexer.js`: reads the folder, caches text, searches.
- `src/main.js`, `src/preload.js`: the Electron app.
- `src/renderer/`: the window.

Installers: `npm run dist:win` (on Windows) and `npm run dist:mac` (on a Mac). Without a code-signing certificate, Windows shows a SmartScreen warning. macOS needs an Apple Developer ID and notarization to open without a warning.
