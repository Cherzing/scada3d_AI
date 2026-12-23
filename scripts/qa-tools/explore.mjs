import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] || 'http://127.0.0.1:5173/?post=off&ao=off';
const outDir = path.resolve(process.argv[3] || '../.preview/views');
fs.mkdirSync(outDir, { recursive: true });
const width = 1600, height = 1000;
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push('[console.error] ' + m.text()); });
page.on('pageerror', (e) => logs.push('[pageerror] ' + (e.stack || e.message)));
await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 180000 });
await page.waitForTimeout(3500);

const views = [
  ['overview', '运行总览'],
  ['asrs', '立体库区'],
  ['picking', '2F 拣选'],
  ['inbound', '3F 码垛'],
  ['agv', '1F 接驳'],
  ['top', '俯视'],
];
for (const [id, label] of views) {
  const btn = page.locator('.dock-item', { hasText: label }).first();
  if (await btn.count()) {
    await btn.click({ force: true });
    await page.waitForTimeout(2600);
    await page.screenshot({ path: path.join(outDir, `${id}.png`) });
    console.log('view', id, 'saved');
  } else {
    console.log('view not found', id, label);
  }
}
console.log('fps:', await page.locator('.bottom-stats').innerText().catch(() => ''));
if (logs.length) console.log('ERRORS:\n' + logs.slice(0, 20).join('\n'));
await browser.close();
