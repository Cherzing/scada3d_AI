import { chromium } from 'playwright';
import fs from 'node:fs';

const candidates = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const exe = candidates.find((p) => fs.existsSync(p));
const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(2500);

const fps = async (label) => {
  const r = await page.evaluate(async () => {
    const t0 = performance.now();
    let n = 0;
    await new Promise((res) => {
      const loop = () => {
        n++;
        if (performance.now() - t0 > 5000) return res();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    });
    return { frames: n, secs: (performance.now() - t0) / 1000, stats: window.__twinDebug.stats(), profile: window.__twinDebug.profile() };
  });
  console.log(label, 'fps=', (r.frames / r.secs).toFixed(1), 'calls=', r.stats.calls, 'tris=', (r.stats.triangles / 1e6).toFixed(2) + 'M', 'instances=', r.profile.instances);
  return r;
};

await page.evaluate(() => window.__twinDebug.setCamera([173, 62, 196], [16, 8, 18], 44));
await page.waitForTimeout(1200);
await fps('overview');

await page.evaluate(() => window.__twinDebug.setCamera([46, 40, 158], [-64, 10, 66], 40));
await page.waitForTimeout(1200);
await fps('current-asrs-preset');

await page.evaluate(() => window.__twinDebug.setCamera([80, 30, 165], [80, 8, 78], 42));
await page.waitForTimeout(1200);
await fps('asrs-close');

await page.evaluate(() => window.__twinDebug.setCamera([210, 60, 105], [80, 8, 78], 42));
await page.waitForTimeout(1200);
await fps('asrs-east-side');

await browser.close();
