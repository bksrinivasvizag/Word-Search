// Turns src/assets/logo.svg into the app's icon files. Run with Electron (it draws the SVG):
//   npx electron scripts/make-icons.js
// Writes build/icon.png (1024 px, for macOS), build/icon.ico (Windows, 16–256 px)
// and src/assets/icon.png (256 px, the window's own icon).
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const svg = fs.readFileSync(path.join(root, 'src', 'assets', 'logo.svg'), 'utf8');
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

let win = null;

// Draws the SVG at exactly `size` pixels in one offscreen window and returns a PNG.
async function render(size) {
  if (!win) {
    win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  }
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg.replace(
    /width="100" height="100"/,
    `width="${size}" height="${size}"`
  )}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 200));
  let image = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  if (image.getSize().width !== size) image = image.resize({ width: size, height: size, quality: 'best' });
  return image.toPNG();
}

// An .ico file holding PNG images (supported since Windows Vista).
function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, png } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.png)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), await render(1024));
  fs.writeFileSync(path.join(root, 'src', 'assets', 'icon.png'), await render(256));
  const pngs = [];
  for (const size of ICO_SIZES) pngs.push({ size, png: await render(size) });
  fs.writeFileSync(path.join(root, 'build', 'icon.ico'), ico(pngs));
  win.destroy();
  console.log('Icons written: build/icon.png, build/icon.ico, src/assets/icon.png');
  app.quit();
});
