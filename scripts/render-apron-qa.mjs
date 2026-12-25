/**
 * 1F ASRS-APRON 靠货架 Murata 输送机带 · 交互场景核对截图
 *
 * 前置：本地已跑起场景服务（默认 http://127.0.0.1:8787，例如 `npm run build && npm start`），
 * 浏览器为 Edge（Chromium 内核 + WebGL2）。
 *
 * 用法：node scripts/render-apron-qa.mjs [--url http://127.0.0.1:8787] [--headful]
 *
 * 机位不写死坐标，而是从 src/data/site-layout.json 的 `template="murata"` 单元反推：
 * 取靠中部的一条三单元排，用它的外廓、台面标高、大单元中心算出近景/驱动站/排带/整片机位，
 * 这样布局坐标变动（DWG 重映射）后脚本仍可用。
 *
 * 产出（deliverables/qa/apron/）：
 *   01-murata-closeup.png     单排近景：花纹钢板台面 / 双滚子链 / 端部链轮 / 短腿地脚 / 端部光电
 *   02-drive-station.png      驱动站 3/4 近景：凹槽内卧式蜗轮蜗杆减速机（电机筒+风扇罩+蜗轮箱+接线盒+电缆）+ 黄护垫 + 镀锌压板
 *   03-apron-bank.png         三五排靠货架带与货架柱脚的关系（遮挡/穿模核对）
 *   04-apron-alignment.png    整片带区：各排统一西端面、与所服务货架排 Z 共线
 *   05-overview.png           默认「全景总览」入口 + 完整 HUD，确认带区不破坏总览
 *   report.json               console/page error、Murata 实例化部件计数、渲染 profile、实际机位
 *
 * 说明：拍摄时先隐藏 HUD 与告警 Toast（用注入 <style> 的方式，跨 re-render 有效；
 * 不要 remove() toast 容器节点，那会让 React 卸载时崩白屏），最后一张再恢复。
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const base = argOf('--url', 'http://127.0.0.1:8787').replace(/\/+$/, '');
const headless = !argv.includes('--headful');
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';

const out = path.resolve('deliverables/qa/apron');
fs.mkdirSync(out, { recursive: true });

/* ------------------------- 从布局反推机位 ------------------------- */
const layout = JSON.parse(fs.readFileSync(path.resolve('src/data/site-layout.json'), 'utf8'));
const units = layout.conveyors.filter((c) => c.floor === '1F' && c.template === 'murata');
if (units.length < 3) throw new Error('site-layout.json 里没有 1F murata 单元，先跑 node scripts/build-layout.mjs');

const rows = new Map();
for (const c of units) {
  const key = c.z.toFixed(2);
  if (!rows.has(key)) rows.set(key, []);
  rows.get(key).push(c);
}
const rowList = [...rows.values()]
  .map((arr) => {
    arr.sort((a, b) => a.x - b.x);
    return {
      z: arr[0].z,
      units: arr,
      x0: Math.min(...arr.map((c) => c.x - c.length / 2)),
      x1: Math.max(...arr.map((c) => c.x + c.length / 2)),
      wide: Math.max(...arr.map((c) => c.width)),
    };
  })
  .sort((a, b) => a.z - b.z);

const deckY = units[0].deckHeight ?? 0.72;
// 取靠中部、单元最多的一条排（三单元排优先），近景与驱动站都在它身上取景
const midZ = (rowList[0].z + rowList[rowList.length - 1].z) / 2;
const apronX0 = Math.min(...rowList.map((r) => r.x0)); // 20 条多单元排共同的西端面
const zMin = rowList[0].z;
const row = [...rowList].sort((a, b) => b.units.length - a.units.length || Math.abs(a.z - midZ) - Math.abs(b.z - midZ))[0];
// 该排里最长的单元就是带驱动凹槽的大单元
const driveUnit = [...row.units].sort((a, b) => b.length - a.length)[0];
const zS = Math.sign(row.z - midZ) || 1; // 排带朝中位一侧取景

const cam = {
  // 沿输送方向的低机位 3/4：看清花纹板、双链、链轮、短腿
  closeup: {
    pos: [row.x0 - 1.15, deckY + 0.62, row.z + 1.5 * (row.wide / 1.26)],
    target: [row.x1 - 0.5, deckY + 0.04, row.z],
    fov: 55,
  },
  // 驱动站正上偏西俯视：凹槽里的电机/蜗轮箱/黄护垫/压板
  drive: {
    pos: [driveUnit.x - 0.15, deckY + 0.56, row.z + driveUnit.width * 0.95],
    target: [driveUnit.x, deckY - 0.09, row.z],
    fov: 45,
  },
  // 数排并列：与货架柱脚的空间关系
  bank: {
    pos: [row.x0 - 3.6, deckY + 2.0, row.z + 7.5 * zS],
    target: [row.x1 - 0.8, deckY - 0.15, row.z - 2.2 * zS],
    fov: 50,
  },
  // 整片带区：带区西侧中段高位斜看，22 排的西端面（黄护垫首尾相连的线）与货架柱子对齐
  alignment: {
    pos: [apronX0 - 10.0, 9.0, midZ - 12],
    target: [apronX0 + 3.0, deckY, midZ + 8],
    fov: 54,
  },
};

/* ------------------------------ 截图 ------------------------------ */
const browser = await chromium.launch({
  executablePath: edge,
  headless,
  args: ['--ignore-gpu-blocklist', '--enable-webgl', '--use-angle=d3d11', '--disable-gpu-sandbox', '--hide-scrollbars'],
  protocolTimeout: 400000,
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });

const errors = [];
page.on('pageerror', (e) => errors.push('[pageerror] ' + String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push('[console.error] ' + m.text());
});

await page.goto(`${base}/?quality=high&post=off&ao=off&adaptive=off`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => !!window.__twinDebug, null, { timeout: 120000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 240000 });
await page.waitForTimeout(2500);

// 隐藏 HUD + 屏蔽告警 Toast（模拟器每 4 s 一条，必须用 CSS 而非删节点）
await page.evaluate(() => {
  window.__twinDebug.setUiVisible(false);
  const st = document.createElement('style');
  st.id = 'apron-qa-hide';
  // 新版 UI 是整页网格（.app-frame）：仅隐藏栏位会留下 264/340px 的空列，
  // 所以取景时把画布铺满整个视口，第 5 张再撤掉这条样式恢复真实排版。
  st.textContent = `
    .toast-stack{display:none!important}
    .app-frame{display:block!important}
    .scene-stage{margin:0!important;border:0!important;border-radius:0!important;
      box-shadow:none!important;width:100vw!important;height:100vh!important}
  `;
  document.head.appendChild(st);
  window.dispatchEvent(new Event('resize'));
  // 只保留 1F：2F/3F 夹层会横在机位与带区之间，遮住整排带
  window.__twinnStore.setState({ floorFilter: '1F' });
});
await page.waitForTimeout(1200);

/** [文件名, 机位键, 稳定等待 ms] */
const shots = [
  ['01-murata-closeup', 'closeup', 1800],
  ['02-drive-station', 'drive', 1600],
  ['03-apron-bank', 'bank', 1600],
  ['04-apron-alignment', 'alignment', 1600],
];
for (const [name, key, wait] of shots) {
  const { pos, target, fov } = cam[key];
  await page.evaluate(([p, t, f]) => window.__twinDebug.setCamera(p, t, f), [pos, target, fov]);
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(out, name + '.png'), timeout: 120000 });
  console.log('shot', name, JSON.stringify(cam[key]));
}

// 总览：恢复 HUD 与 Toast 样式，按默认入口机位取景
await page.evaluate(() => {
  document.getElementById('apron-qa-hide')?.remove();
  window.__twinDebug.setUiVisible(true);
  window.dispatchEvent(new Event('resize'));
  window.__twinnStore.getState().goPreset('overview');
});
await page.waitForTimeout(3000);
await page.evaluate(() => {
  window.__twinnStore.setState({ toasts: [] });
});
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(out, '05-overview.png'), timeout: 120000 });
console.log('shot 05-overview');

const info = await page.evaluate(() => {
  const parts = [];
  window.__twinDebug.getScene().traverse((o) => {
    if (o.name?.startsWith('murata-')) parts.push([o.name, o.count]);
  });
  return {
    parts,
    stats: window.__twinDebug.stats(),
    profile: window.__twinDebug.profile(),
    cam: window.__twinDebug.getCamera(),
  };
});

const report = {
  url: base,
  viewport: '1600x1000 DPR1',
  flags: '?quality=high&post=off&ao=off&adaptive=off',
  errors,
  derived: {
    rows: rowList.length,
    units: units.length,
    pickedRow: { z: row.z, x0: row.x0, x1: row.x1, units: row.units.length },
    driveUnit: { id: driveUnit.id, x: driveUnit.x, length: driveUnit.length, width: driveUnit.width },
    deckY,
  },
  shots: shots.map(([name, key]) => ({ file: name + '.png', ...cam[key] })).concat([{ file: '05-overview.png', preset: 'overview' }]),
  info,
  generatedAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');

console.log(
  JSON.stringify(
    { errors, parts: info.parts.length, stats: info.stats, instances: info.profile.instances, pickedRow: report.derived.pickedRow },
    null,
    2,
  ),
);
await browser.close();
