import { chromium } from 'playwright';
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const url = process.argv[2] || 'http://127.0.0.1:8787/?post=off&ao=off';
const browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 180000 });
await page.waitForFunction(() => window.__twinnStore?.getState().wsStatus === 'live', null, { timeout: 30000 });
await page.waitForTimeout(2500);
const result = await page.evaluate(async () => {
  const countFrames = (ms) => new Promise((resolve) => {
    let frames = 0; const t0 = performance.now();
    const tick = () => { frames++; if (performance.now() - t0 < ms) requestAnimationFrame(tick); else resolve({ frames, seconds: (performance.now() - t0) / 1000 }); };
    requestAnimationFrame(tick);
  });
  const before = window.__twinDebug.profile?.() ?? {};
  const r = await countFrames(4000);
  const after = window.__twinDebug.profile?.() ?? {};
  return { r, before, after, hud: document.querySelector('.bottom-stats')?.textContent?.replace(/\s+/g, ' ').trim(), camera: window.__twinDebug.getCamera() };
});
console.log(JSON.stringify(result, null, 2));
await browser.close();
