import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('deliverables/renders');
const framesDir = path.join(outDir, 'frames');
fs.mkdirSync(framesDir, { recursive: true });
const base = 'http://127.0.0.1:8787/';
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push('[console.error] ' + m.text()); });
page.on('pageerror', (e) => logs.push('[pageerror] ' + (e.stack || e.message)));

const shot = async (name) => {
  await page.screenshot({ path: path.join(outDir, name), timeout: 90000 });
  console.log('saved', name);
};
const clearToasts = () => page.evaluate(() => window.__twinnStore.setState({ toasts: [] }));
const resetAlarms = () => page.evaluate(async () => { await fetch('/api/demo/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reset' }) }); });
const trigger = (deviceId, code) => page.evaluate(async ([d, c]) => {
  await fetch('/api/demo/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'trigger', deviceId: d, code: c }) });
}, [deviceId, code]);
const armSet = async (pairs) => {
  await resetAlarms();
  await page.waitForTimeout(500);
  for (const [d, c] of pairs) await trigger(d, c);
  await page.waitForTimeout(900);
};
const hideUI = (hide) => page.evaluate((hide) => {
  let el = document.getElementById('beauty-hide');
  if (!el) {
    el = document.createElement('style');
    el.id = 'beauty-hide';
    document.head.appendChild(el);
  }
  el.textContent = hide
    ? '.topbar,.left-rail,.right-rail,.bottom-dock-wrap,.corner-hint,.bottom-stats,.toast-stack,.scene-markers,.stage-scrim,.stage-vignette{display:none!important}'
    : '';
}, hide);

await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
// 成图不展示运行性能角标（应用内保留供运维观察）
await page.addStyleTag({ content: '.bottom-stats,.toast-stack{display:none!important}' });
await page.waitForSelector('.boot-screen', { timeout: 20000 });
await page.waitForTimeout(1100);
await shot('00-loading.png');
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 180000 });
await page.waitForFunction(() => window.__twinnStore?.getState().wsStatus === 'live', null, { timeout: 30000 });
await page.waitForTimeout(2300);
console.log('ready');

// 01 总览 —— 3 条跨越全楼的告警（最后触发 UL06，让总览 spotlight 落在可见的堆垛机上）
await armSet([['12112', 'G1000'], ['F3-WRAP1', 'WRAP-201'], ['UL06', '1020']]);
await page.evaluate(() => window.__twinnStore.getState().goPreset('overview'));
await page.waitForTimeout(2300);
await clearToasts();
await page.waitForTimeout(400);
await shot('01-overview.png');
await hideUI(true);
await clearToasts();
await page.waitForTimeout(600);
await shot('beauty-overview.png');
await hideUI(false);
await page.waitForTimeout(500);

// 02 2F 拣选 —— 2F 阻塞告警
await armSet([['CP32', 'CONV-210'], ['CP41', 'CONV-210']]);
await page.evaluate(() => window.__twinnStore.getState().goPreset('picking'));
await page.waitForTimeout(2300);
await clearToasts();
await page.waitForTimeout(400);
await shot('02-picking-2f.png');
await hideUI(true);
await clearToasts();
await page.waitForTimeout(600);
await shot('beauty-picking.png');
await hideUI(false);
await page.waitForTimeout(500);

// 03 3F 码垛 —— 机械臂与 AGV 告警
await armSet([['F3-WRAP1', 'WRAP-201'], ['12112', 'G1000']]);
await page.evaluate(() => window.__twinnStore.getState().goPreset('inbound'));
await page.waitForTimeout(2500);
await clearToasts();
await page.waitForTimeout(400);
await shot('03-robotic-palletizing.png');
await hideUI(true);
await clearToasts();
await page.waitForTimeout(600);
await shot('beauty-robots.png');
for (let i = 0; i < 3; i++) {
  await page.waitForTimeout(850);
  await page.screenshot({ path: path.join(framesDir, `robot-${i}.png`) });
}
await hideUI(false);
await page.waitForTimeout(400);

// 04 1F 接驳 —— 输送线与 AGV 告警
await armSet([['CP11', 'CONV-212'], ['404', 'A0701']]);
await page.evaluate(() => window.__twinnStore.getState().goPreset('agv'));
await page.waitForTimeout(2500);
await clearToasts();
await page.waitForTimeout(400);
await shot('04-agv-outbound.png');
await hideUI(true);
await clearToasts();
await page.waitForTimeout(600);
await shot('beauty-agv.png');
await hideUI(false);
await page.waitForTimeout(500);

// 05 堆垛机告警定位
await armSet([['UL03', '20']]);
await page.evaluate(() => window.__twinnStore.getState().goPreset('overview'));
await page.waitForTimeout(1500);
await page.evaluate(() => {
  const s = window.__twinnStore.getState();
  const a = s.alarms.find((x) => x.deviceId === 'UL03' && x.code === '20' && (x.status === 'active' || x.status === 'acknowledged'));
  s.selectDevice('UL03', { alarmId: a?.id ?? null });
});
await page.waitForTimeout(2000);
await clearToasts();
await page.waitForTimeout(400);
await shot('05-stacker-focus.png');
await hideUI(true);
await clearToasts();
await page.waitForTimeout(500);
await shot('beauty-stacker.png');
await hideUI(false);
await page.waitForTimeout(400);

// 05b 机械臂特写（无告警，展示设备遥测）
await page.evaluate(() => window.__twinnStore.getState().clearSelection());
await page.waitForTimeout(300);
await page.evaluate(async () => { await fetch('/api/demo/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'reset' }) }); });
await page.waitForTimeout(500);
await page.evaluate(() => window.__twinnStore.getState().selectDevice('F3-WRAP1'));
await page.waitForTimeout(2300);
await clearToasts();
await page.waitForTimeout(400);
await shot('05b-arm-focus.png');
await hideUI(true);
await clearToasts();
await page.waitForTimeout(500);
await shot('beauty-arm.png');
await hideUI(false);
await page.waitForTimeout(400);

// 05c 货架货位近景 —— 展示货架内统一货型（恒安抽纸成品箱托盘）
await hideUI(true);
await page.evaluate(() => window.__twinDebug.setCamera([20, 2.6, 49.12], [50, 3.0, 49.12], 52));
await page.waitForTimeout(1500);
await shot('10-rack-cargo.png');
await hideUI(false);
await page.evaluate(() => window.__twinnStore.getState().goPreset('overview'));
await page.waitForTimeout(1600);

// 06 告警中心：先注入一组事件
await page.evaluate(() => window.__twinnStore.getState().clearSelection());
await page.waitForTimeout(300);
await armSet([['UL03', '20'], ['F3-WRAP1', 'WRAP-201'], ['12112', 'G1000'], ['CP33', 'CONV-210']]);
await page.evaluate(() => window.__twinnStore.getState().goPreset('overview'));
await page.waitForTimeout(1200);
await page.evaluate(() => window.__twinnStore.getState().setOverlay('alarms'));
await page.waitForSelector('.overlay-panel');
await page.waitForTimeout(600);
await shot('06-alarm-center.png');
await page.locator('.overlay-close').click();
await page.waitForTimeout(400);

// 07 数据链路
await page.locator('.topnav__item', { hasText: '数据链路' }).click();
await page.waitForSelector('.overlay-panel');
await page.waitForTimeout(600);
await shot('07-link-pipeline.png');
await page.locator('.overlay-close').click();
await page.waitForTimeout(400);

// 08 设备台账
await page.locator('.topnav__item', { hasText: '设备台账' }).click();
await page.waitForSelector('.overlay-panel');
await page.waitForTimeout(600);
await shot('08-device-registry.png');
await page.locator('.overlay-close').click();
await page.waitForTimeout(400);

// 09 演练控制台
await page.locator('.demo-btn').click();
await page.waitForSelector('.demo-pop');
await page.waitForTimeout(400);
await shot('09-demo-console.png');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);

console.log('ERRORS', logs.length);
if (logs.length) console.log(logs.slice(0, 10).join('\n'));
await browser.close();
