import { chromium } from 'playwright';
import fs from 'node:fs';
const exe = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
const outDir = '.tmp/diag';
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.goto('http://127.0.0.1:8787/', { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForTimeout(1500);
await page.evaluate(() => {
  window.__twinDebug.setUiVisible(false);
  const s = window.__twinDebug.getScene();
  window.__grp = {
    hall: s.getObjectByName('hall'), racks: s.getObjectByName('racks'), loads: s.getObjectByName('loads'),
    conveyors: s.getObjectByName('conveyors'), equipment: s.getObjectByName('equipment'), props: s.getObjectByName('props'),
  };
});

const show = async (keys) => {
  await page.evaluate((keys) => {
    for (const k of Object.keys(window.__grp)) window.__grp[k].visible = keys.includes(k);
  }, keys);
  await page.waitForTimeout(900);
};
const shot = async (name, p, t, fov) => {
  await page.evaluate(([p, t, fov]) => window.__twinDebug.setCamera(p, t, fov), [p, t, fov]);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${outDir}/${name}.png` });
  console.log('saved', name);
};

// 1) 只看建筑：从东侧看，观察 2F/3F 楼板是否横穿货架区、墙柱是否顶出屋面
await show(['hall']);
await shot('hall-only-east', [230, 45, 120], [70, 10, 78], 42);
await shot('hall-only-top', [80, 120, 79], [80, 0, 78.5], 40);
await shot('hall-only-north', [80, 34, 235], [80, 10, 80], 44);

// 2) 只看货架+设备：ASRS 真实内容
await show(['racks', 'loads', 'conveyors', 'equipment']);
await shot('asrs-only-iso', [205, 65, 195], [80, 10, 78], 42);
await shot('asrs-only-front', [80, 55, 235], [80, 9, 78], 42);

// 3) 货架 + 设备（无托盘）→ 设备可读性
await show(['racks', 'conveyors', 'equipment']);
await shot('asrs-no-loads', [205, 65, 195], [80, 10, 78], 42);

// 4) 现状对比：全场景同机位
await show(['hall', 'racks', 'loads', 'conveyors', 'equipment', 'props']);
await shot('all-groups-iso', [205, 65, 195], [80, 10, 78], 42);

await browser.close();
