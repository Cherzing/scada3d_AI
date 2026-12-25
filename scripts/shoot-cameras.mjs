// 相机标定/验图工具：按 JSON 配置批量出图。
//   node scripts/shoot-cameras.mjs [configFile]
// 配置文件格式：
//   { "outDir": ".tmp/cam", "shots": [
//       { "name": "overview-a", "position": [x,y,z], "target": [x,y,z], "fov": 40,
//         "floor": "all" | "1F" | "2F" | "3F", "ui": true|false, "wait": 1200 } ] }
// 缺省读取 scripts/camera-presets.json。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const cfgPath = process.argv[2] || 'scripts/camera-presets.json';
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const outDir = path.resolve(cfg.outDir || '.tmp/cam');
fs.mkdirSync(outDir, { recursive: true });
const base = process.env.SCENE_URL || 'http://127.0.0.1:8787/';
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;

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
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(2000);

const stats = await page.evaluate(() => ({
  cam: window.__twinDebug.getCamera(),
  profile: window.__twinDebug.profile(),
}));
console.log('scene', JSON.stringify(stats));

for (const shot of cfg.shots) {
  if (only && !only.includes(shot.name)) continue;
  await page.evaluate((s) => {
    window.__twinDebug.setUiVisible(s.ui !== false);
    const f = s.floor || 'all';
    const store = window.__twinnStore?.getState();
    if (store && store.floorFilter !== f) {
      window.__twinnStore.setState({ floorFilter: f });
    }
  }, shot);
  // 楼层过滤由 store 订阅驱动，给它一帧
  await page.waitForTimeout(600);
  await page.evaluate((s) => {
    window.__twinDebug.setCamera(s.position, s.target, s.fov ?? 40);
  }, shot);
  await page.waitForTimeout(shot.wait ?? 1800);
  await page.screenshot({ path: path.join(outDir, shot.name + '.png'), timeout: 120000 });
  const cam = await page.evaluate(() => window.__twinDebug.getCamera());
  console.log('saved', shot.name, 'cam=', JSON.stringify(cam.position.map((v) => +v.toFixed(1))), 'st=', JSON.stringify(cam.target.map((v) => +v.toFixed(1))));
}

console.log('errors:', errs.length);
for (const e of errs.slice(0, 12)) console.log(e);
await browser.close();
