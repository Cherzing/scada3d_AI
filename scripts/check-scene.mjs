// Quick visual check: boot the app, take an overview + a top-down shot so the scene can be
// compared against the DWG plan.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('.tmp/current_scene');
fs.mkdirSync(outDir, { recursive: true });
const base = process.env.SCENE_URL || 'http://127.0.0.1:8787/';

const candidates = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const exe = candidates.find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push('[console.error] ' + m.text()); });
page.on('pageerror', (e) => errs.push('[pageerror] ' + (e.stack || e.message)));

await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForTimeout(2500);

const shot = async (name, preset) => {
  if (preset) {
    await page.evaluate((p) => window.__twinnStore?.getState().goPreset(p), preset);
    await page.waitForTimeout(2200);
  }
  await page.screenshot({ path: path.join(outDir, name), timeout: 120000 });
  console.log('saved', name);
};

await shot('check-overview.png', 'overview');
await shot('check-top.png', 'top');
await shot('check-asrs.png', 'asrs');
await shot('check-1f.png', 'agv');

console.log('errors:', errs.length);
for (const e of errs.slice(0, 12)) console.log(e);
await browser.close();
