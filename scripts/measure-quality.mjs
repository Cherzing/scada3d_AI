import { chromium } from 'playwright';
import fs from 'node:fs';
const exe = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));

async function run(url, label, cam) {
  const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
  await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  await page.evaluate((c) => window.__twinDebug.setCamera(c[0], c[1], c[2]), cam);
  await page.waitForTimeout(1500);
  const r = await page.evaluate(async () => {
    const t0 = performance.now();
    let n = 0;
    await new Promise((res) => {
      const loop = () => { n++; if (performance.now() - t0 > 5000) return res(); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    const rd = window.__twinDebug.getRenderer();
    return { frames: n, secs: (performance.now() - t0) / 1000, stats: window.__twinDebug.stats(), dpr: rd.getPixelRatio(), shadows: rd.shadowMap.enabled };
  });
  console.log(label.padEnd(30), 'fps=', (r.frames / r.secs).toFixed(1).padStart(5), 'draw=', String(r.stats.calls).padStart(4), 'tris=', (r.stats.triangles / 1e6).toFixed(2) + 'M', 'dpr=', r.dpr.toFixed(2), 'shadows=', r.shadows);
  await browser.close();
}

const camOverview = [[173, 62, 196], [16, 8, 18], 44];
const camAsrs = [[80, 55, 235], [80, 9, 78], 42];
await run('http://127.0.0.1:8787/', '默认 overview', camOverview);
await run('http://127.0.0.1:8787/?shadows=off', 'shadows=off overview', camOverview);
await run('http://127.0.0.1:8787/?quality=low', 'quality=low overview', camOverview);
await run('http://127.0.0.1:8787/', '默认 ASRS 正面', camAsrs);
await run('http://127.0.0.1:8787/?shadows=off', 'shadows=off ASRS', camAsrs);
