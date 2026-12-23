import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const url = args[0] || 'http://127.0.0.1:5173/?post=off&ao=off';
const out = args[1] || '../.preview/shot.png';
const width = Number(args[2] || 1600);
const height = Number(args[3] || 1000);
const waitMs = Number(args[4] || 5500);

const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({
  executablePath: edge,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'],
});
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (msg) => {
  if (['error', 'warning'].includes(msg.type())) logs.push(`[${msg.type()}] ${msg.text()}`);
});
page.on('pageerror', (err) => logs.push(`[pageerror] ${err.stack || err.message}`));
page.on('requestfailed', (req) => logs.push(`[requestfailed] ${req.url()} ${req.failure()?.errorText}`));

const t0 = Date.now();
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 150000 });
  await page.waitForTimeout(waitMs);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  await page.screenshot({ path: path.resolve(out) });
  console.log('shot saved', path.resolve(out), 'elapsed', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  const info = await page.evaluate(() => ({
    boot: !!document.querySelector('.boot-screen'),
    fps: document.querySelector('.bottom-stats')?.textContent?.trim(),
    alarms: document.querySelectorAll('.alarm-row').length,
    cards: document.querySelectorAll('.alarm-pin').length,
    title: document.title,
  }));
  const gl = await page.evaluate(() => {
    try {
      const c = document.createElement('canvas');
      const g = c.getContext('webgl2') || c.getContext('webgl');
      const ext = g?.getExtension('WEBGL_debug_renderer_info');
      return ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    } catch { return 'unknown'; }
  });
  console.log('GL', gl);
  console.log(JSON.stringify(info));
} catch (e) {
  console.error('SHOT ERROR', e.message);
  try {
    await page.screenshot({ path: path.resolve(out.replace(/\.png$/, '-error.png')) });
  } catch {}
} finally {
  if (logs.length) {
    console.log('--- console ---');
    console.log(logs.slice(0, 40).join('\n'));
  }
  await browser.close();
}
