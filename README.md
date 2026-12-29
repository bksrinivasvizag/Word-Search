# Word Search

A desktop app for Windows and macOS. You choose a folder of murli documents (Telugu, Hindi, English, all Unicode) and type or paste a word. The left block lists every file that contains it, with the date, the number of matches and a preview line. Clicking a file opens it in the right block, with every match highlighted.

## Download Word Search 0.9.1

| Computer | Download |
|---|---|
| **Windows** | [Word-Search-Setup-0.9.1.exe](https://github.com/bksrinivasvizag/Word-Search/releases/download/v0.9.1/Word-Search-Setup-0.9.1.exe) |
| **Mac with Apple chip** (M1 and newer) | [Word-Search-0.7.0-arm64.dmg](https://github.com/bksrinivasvizag/Word-Search/releases/download/v0.7.0/Word-Search-0.7.0-arm64.dmg) (0.7.0: no image search or automatic updates yet) |

- **Windows:** run the Setup file. If "Windows protected your PC" appears, click *More info → Run anyway* (the installer isn't code-signed).
- **Mac:** open the .dmg and drag Word Search to Applications. The first time, macOS may say it can't check the app: open *System Settings → Privacy & Security* and click *Open Anyway* (once). If it says the app is damaged, run `xattr -cr "/Applications/Word Search.app"` in Terminal.

All versions: [Releases](https://github.com/bksrinivasvizag/Word-Search/releases).

## Updates

On Windows, Word Search updates itself from 0.9.0 on. If you have an older version, install the newest one by hand once; later versions come by themselves.

- It looks for a new version on this project's releases page shortly after it starts and every 4 hours, and downloads it in the background. The new version is installed when you close the app. Your folder and settings are kept.
- The **version button** at the top right (`v0.9.0`) shows what is happening. When it says **Update ready**, *Restart now* installs the new version at once.
- To switch this off, untick **Update automatically** there. Then nothing is checked or downloaded until you press *Check for updates*.
- On a Mac, the version button opens the releases page. (A Mac app can update itself only when it is signed with a paid Apple Developer ID.)

## Run from the source

```powershell
npm install
npm start
```

The first time, choose your murli folder. (Until 0.3.0 the app was called Murli Search; its saved folder and settings carry over.) Every document in it and its subfolders is read once, with progress shown in the bar at the top of the window. The text is cached, so later starts are instant, and only new or changed files are read again. The folder dialog opens at the folder you used last, and clicking the folder name in the header lists your last 10 folders: click one to switch to it (each keeps its own cache, so switching back is instant), or × to remove it from the list.

- **File types** (next to the folder at the top): tick which types to search: Word `.docx`, Word 97–2003 `.doc`, Rich Text `.rtf`, OpenDocument `.odt`, plain text `.txt`, PDF `.pdf`. All are ticked at first. Each type shows how many files the folder has. The real format is read from the file itself, so an RTF saved with a `.doc` name still works.
- **PDF files:** the text inside the PDF is searched, and **Open PDF** opens it in your PDF viewer (the word is copied: press Ctrl+F and paste). A PDF that holds only pictures of text (a scan, or a page made for a TV screen) has no text to search; the bottom line counts such files. In Telugu and Hindi PDFs a space sometimes appears inside a word where letters are joined (అప్పు డు); the search allows for it, so అప్పుడు still finds it.
- Recycle bins and NAS system folders (`#recycle`, `@eaDir`, `#snapshot`, `$RECYCLE.BIN`) are skipped.
- **New files:** on a local drive, new or changed files are picked up at once. On a network share (such as `\\NAS\Murlis`), the folder is checked every 10 minutes, and **↻** checks it right away.

To try the app without your own files, run `npm run samples`. It writes a few made-up Telugu, Hindi and English files (`.docx`, `.rtf`, `.odt`, `.txt`) to `samples/`; choose that folder in the app.

## Searching

| Match | Finds for బాబా |
|---|---|
| Exact word | బాబా only |
| Starts with (default) | బాబా, బాబాను, బాబాతో, బాబాకు … |
| Contains | the letters anywhere, even inside other words |

- Several words match as a phrase.
- The preview in the list keeps paragraphs apart, as they are in the file.
- English matching ignores capital and small letters.
- Hidden joiner characters (ZWJ/ZWNJ) and composed or decomposed vowel signs don't stop a match.
- A word split across formatting in Word (part bold, part normal) is still found and highlighted.
- Filters: language (detected from the script) and year (read from the file name, or the first lines of the murli). Sort by newest first, oldest first or most matches. Emptying the search box also closes the open document.
- **Date** (day and month): searches only the files of that date in every year. Choose 18 and January to search the 18 January murlis of all years; leave the word empty to list them all. Day alone (the 18th of every month), month alone (every January), or with a year also work. **×** goes back to any date.
- The date is read from the file name in the usual murli styles: `18-01-18`, `18.01.1970`, `18 Jan 13`, `30june11`, `AM260118`, `SM22059`, `AV MP 18012017`. A name with only a day and a month (`09 May.pdf`) takes the year from its folder. A week or a span (`18 Jan - 24 Jan Notice Board`) has no single date. Without a date in the name, the first lines of the murli are used.

## Searching by image

Have a screenshot or a photo of a few lines, and want to know which file they are from?

- **Open image** chooses an image file (PNG, JPG, WebP, BMP, GIF, AVIF). **Paste image** (or Ctrl+V) takes a screenshot or an image you copied. An image can also be dropped on the window.
- The Telugu, Hindi or English text in the image is read (OCR) and shown in a box. The language is found by itself. Correct or shorten the text there if needed: the list follows.
- **The magnifier** beside the text shows the image large in the right block, next to the text, to check that it was read correctly. **−**, **+** or Ctrl + mouse wheel change the size, dragging moves the image, Esc closes it.
- The list shows the files that contain the text, the closest first, with how much of the text each one has (99%). Clicking a file opens it with the passage highlighted. A few misread letters, or other line breaks in the file, don't matter.
- If no file really has the text, the list says so and shows only the nearest ones.
- The language, year and date filters work here too. Typing a word goes back to the normal search.
- The image is read on your own computer, without internet; it isn't sent anywhere.
- Printed text works best. Handwriting isn't read, and a blurred or very tilted photo gives more mistakes.

## In the document block

- **‹ ›** (or F3 / Shift+F3) moves between matches. **A− / A+** changes the text size.
- A file made from printed pages, with every printed line as its own paragraph, is shown line by line as in Word: no line is broken in two, and the text gets the size that fits the block. A− / A+ change that size separately from other files.
- **Open in Word**: on Windows, opens the file read-only in Word with every occurrence highlighted, using Word's temporary highlight, which isn't saved. On macOS, opens the file and copies the word, so ⌘F and paste finds it.
- **Same date** buttons open the murli of the same date in the other languages, when the folder has one.
- **18 Jan, every year** sets the date to this murli's day and month, so the list shows the same date in all years.
- **Copy paragraph** copies the paragraph with the current match (or the selected text), followed by its date and file name.
- Select a word in the document to search for it.
- **Right-click a result** in the list to open the original file, show it in its folder, or copy its path.
- From any program: copy a word (Ctrl+C), then press **Ctrl+Shift+F** (⌘⇧F on Mac) to search it here.

## Notes

- A file that can't be read (damaged, or password-protected) is counted in the footer and skipped. Click the count in the footer to list those files (and the files with no text); click one to open the original file.
- Files in old non-Unicode fonts (Kruti Dev, Anu …) are read, but a Unicode search won't match them.

## Development

```powershell
npm test
```

- `src/textmatch.js`: matching rules shared by the search and the viewer, so the list's count always equals the highlights.
- `src/readers.js`: reads .docx, .doc, .rtf, .odt, .txt and .pdf (pdf.js).
- `src/indexer.js`: reads the folder, caches text, searches.
- `src/ocr.js`: reads the text in an image (Tesseract, with its Telugu, Hindi and English data from npm).
- `src/updates.js`: automatic updates (electron-updater, from the GitHub releases).
- `src/main.js`, `src/preload.js`: the Electron app.
- `src/renderer/`: the window.

The logo is `src/assets/logo.svg`; after changing it, `npm run icons` remakes the icon files in `build/` and `src/assets/icon.png`.

Making a release: set the version in `package.json`, commit, tag it (`git tag -a v0.5.0`) and push with the tag. Build `npm run dist:win` on Windows and `npm run dist:mac` on a Mac with Apple chip (`npm test` first on each), then make the release with the Windows files: `gh release create v0.5.0 dist/Word-Search-Setup-0.5.0.exe dist/Word-Search-Setup-0.5.0.exe.blockmap dist/latest.yml`, and add the Mac file: `gh release upload v0.5.0 dist/Word-Search-0.5.0-arm64.dmg`. **`latest.yml` must be in every release**, from the same build as the Setup file: installed apps find the new version through it. Without a code-signing certificate, Windows shows a SmartScreen warning, and the Mac app is signed ad-hoc (no Apple Developer ID), so macOS asks once to allow it. (`.github/workflows/build.yml` can do the same on GitHub's computers when run by hand from the Actions tab.)
