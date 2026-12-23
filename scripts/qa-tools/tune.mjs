import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] || 'http://127.0.0.1:8787/?post=off&ao=off';
const outDir = path.resolve(process.argv[3] || '../.preview/cameras');
fs.mkdirSync(outDir, { recursive: true });
const modes = (process.argv[4] || 'overview').split(',');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 940 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 180000 });
await page.waitForTimeout(2500);
await page.evaluate(() => {
  window.__twinDebug?.setUiVisible(false);
  document.querySelectorAll('.toast-stack').forEach((el) => (el.style.display = 'none'));
});

const cams = {
  overview: [
    ['O5', [-42, 27, 96], [15, 8.8, 24], 42],
    ['O6', [-38, 24, 84], [14, 9.0, 30], 44],
    ['O7', [-44, 28, 92], [18, 9.0, 24], 40],
  ],
  picking: [
    ['P4-chosen', [-28, 15.5, 64], [-13, 6.6, 27], 43],
    ['PK1', [-6, 10.5, 66], [-25, 6.4, 44], 44],
    ['PK2', [-10, 11, 56], [-27, 6.4, 38], 40],
    ['PK3', [-20, 12, 76], [-24, 6.4, 46], 40],
    ['PK4', [-33, 12, 62], [-12, 6.4, 40], 42],
  ],
  inbound: [
    ['I5-underroof', [148, 17.2, 88], [180, 14.5, 57], 36],
    ['I6-underroof', [142, 17.0, 82], [180, 14.4, 57], 36],
    ['I7-inside', [152, 16.8, 74], [180, 14.3, 56], 35],
  ],
  agv: [
    ['G4-chosen', [-31, 10.5, 70], [2, 2.2, 46], 42],
  ],
};

for (const mode of modes) {
  const floor = mode === 'picking' ? '2F' : mode === 'inbound' ? '3F' : mode === 'agv' ? '1F' : 'all';
  await page.evaluate((f) => window.__twinnStore?.setState({ floorFilter: f }), floor);
  await page.waitForTimeout(700);
  for (const [name, pos, target, fov] of cams[mode] || []) {
    await page.evaluate(([p, t, f]) => window.__twinDebug?.setCamera(p, t, f), [pos, target, fov]);
    await page.waitForTimeout(1400);
    const file = path.join(outDir, `${mode}-${name}.png`);
    await page.screenshot({ path: file });
    console.log('saved', file);
  }
}
console.log('stats', await page.evaluate(() => window.__twinDebug?.stats()));
if (errs.length) console.log('ERRORS', errs.slice(0, 5));
await browser.close();
