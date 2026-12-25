import { chromium } from 'playwright';
import fs from 'node:fs';

const exe = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));

const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(2000);

await page.evaluate(() => {
  const s = window.__twinDebug.getScene();
  window.__grp = { hall: s.getObjectByName('hall'), racks: s.getObjectByName('racks'), loads: s.getObjectByName('loads'), conveyors: s.getObjectByName('conveyors'), equipment: s.getObjectByName('equipment'), props: s.getObjectByName('props') };
});

const fps = async (label) => {
  const r = await page.evaluate(async () => {
    const t0 = performance.now();
    let n = 0;
    await new Promise((res) => {
      const loop = () => { n++; if (performance.now() - t0 > 4000) return res(); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    return { frames: n, secs: (performance.now() - t0) / 1000, stats: window.__twinDebug.stats() };
  });
  console.log(label.padEnd(34), 'fps=', (r.frames / r.secs).toFixed(1).padStart(5), 'draw=', String(r.stats.calls).padStart(4), 'tris=', (r.stats.triangles / 1e6).toFixed(2) + 'M');
};

const setVis = async (hidden) => {
  await page.evaluate((hidden) => { for (const k of Object.keys(window.__grp)) window.__grp[k].visible = !hidden.includes(k); }, hidden);
  await page.waitForTimeout(800);
};
const cam = async (p, t, fov) => {
  await page.evaluate(([p, t, fov]) => window.__twinDebug.setCamera(p, t, fov), [p, t, fov]);
  await page.waitForTimeout(1200);
};

const cases = [
  ['全场景 / overview', [], [173, 62, 196], [16, 8, 18], 44],
  ['全场景 / ASRS 正面', [], [80, 55, 235], [80, 9, 78], 42],
  ['全场景 / ASRS 近景', [], [95, 18, 165], [80, 8, 78], 42],
  ['ASRS only / 正面', ['hall', 'conveyors', 'props'], [80, 55, 235], [80, 9, 78], 42],
  ['ASRS only / 近景', ['hall', 'conveyors', 'props'], [95, 18, 165], [80, 8, 78], 42],
  ['ASRS only 空库 / 正面', ['hall', 'conveyors', 'props', 'loads'], [80, 55, 235], [80, 9, 78], 42],
  ['ASRS only 空库 / 近景', ['hall', 'conveyors', 'props', 'loads'], [95, 18, 165], [80, 8, 78], 42],
];
for (const [label, hidden, p, t, fov] of cases) {
  await setVis(hidden);
  await cam(p, t, fov);
  await fps(label);
}
await browser.close();
