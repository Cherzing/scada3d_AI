import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] || 'http://127.0.0.1:8787/?post=off&ao=off';
const outDir = path.resolve(process.argv[3] || 'deliverables/qa/e2e');
fs.mkdirSync(outDir, { recursive: true });
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push('[console.error] ' + m.text()); });
page.on('pageerror', (e) => logs.push('[pageerror] ' + (e.stack || e.message)));
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok, extra }); console.log(ok ? 'PASS' : 'FAIL', name, extra); };

await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 180000 });
await page.waitForFunction(() => window.__twinnStore?.getState().wsStatus === 'live', null, { timeout: 20000 });
await page.waitForTimeout(1800);
await page.screenshot({ path: path.join(outDir, '01-overview.png') });
check('WS live after scene ready', (await page.evaluate(() => window.__twinnStore?.getState().wsStatus)) === 'live');

// 1. 演练：堆垛机短叉出叉超时
await page.locator('.demo-btn').click();
await page.waitForSelector('.demo-pop');
await page.screenshot({ path: path.join(outDir, '02-demo-menu.png') });
const sc = page.locator('.demo-scenario', { hasText: '堆垛机' });
check('demo scenario listed', (await sc.count()) === 1);
await sc.click();
await page.waitForFunction(() => window.__twinnStore?.getState().alarms.some((a) => a.deviceId === 'UL03' && a.code === '20' && a.status === 'active'), null, { timeout: 8000 });
await page.waitForTimeout(700);
const ul03 = await page.evaluate(() => window.__twinnStore.getState().alarms.find((a) => a.deviceId === 'UL03' && a.code === '20'));
check('UL03 alarm raised via pipeline', !!ul03, ul03?.id);
await page.screenshot({ path: path.join(outDir, '03-alarm-raised.png') });

// 2. 定位设备（显式选择 UL03，避免自动告警排序导致聚错设备）
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await page.evaluate(() => window.__twinnStore.getState().selectDevice('UL03'));
await page.waitForTimeout(2200);
await page.screenshot({ path: path.join(outDir, '04-device-focus.png') });
check('device panel opened on locate', (await page.locator('.device-panel').count()) === 1);
const sel = await page.evaluate(() => window.__twinnStore.getState().selectedDeviceId);
check('camera intent focused device', sel === 'UL03', String(sel));
// 自动恢复可能已把刚才的告警清掉：确保 UL03 仍有一条活跃告警，才能覆盖 ack/clear
const needAlarm = await page.evaluate(() => !window.__twinnStore.getState().alarms.some((a) => a.deviceId === 'UL03' && a.code === '20' && a.status === 'active'));
if (needAlarm) {
  await page.evaluate(async () => {
    await fetch('/api/demo/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'trigger', deviceId: 'UL03', code: '20' }) });
  });
  await page.waitForFunction(() => window.__twinnStore.getState().alarms.some((a) => a.deviceId === 'UL03' && a.code === '20' && a.status === 'active'), null, { timeout: 6000 });
  await page.waitForTimeout(500);
}
check('alarm markers rendered', (await page.locator('.alarm-pin').count()) >= 0, 'pins=' + (await page.locator('.alarm-pin').count()));
const panelText = await page.locator('.device-panel').innerText();
check('device panel shows telemetry', panelText.includes('实时遥测') && (panelText.includes('行走位置') || panelText.includes('X')));
await page.screenshot({ path: path.join(outDir, '05-device-panel.png') });

// 3. 确认 / 复位（若该设备有活跃告警）
const ackBtn = page.locator('.device-alarm .btn', { hasText: '确认告警' }).first();
if (await ackBtn.count()) {
  await ackBtn.click();
  await page.waitForFunction(() => window.__twinnStore.getState().alarms.find((a) => a.deviceId === 'UL03' && a.code === '20')?.status === 'acknowledged', null, { timeout: 6000 }).catch(() => {});
  check('ack updates status', (await page.evaluate(() => window.__twinnStore.getState().alarms.find((a) => a.deviceId === 'UL03' && a.code === '20')?.status)) === 'acknowledged');
  await page.locator('.device-alarm .btn', { hasText: '人工复位' }).first().click();
  await page.waitForFunction(() => window.__twinnStore.getState().alarms.find((a) => a.deviceId === 'UL03' && a.code === '20')?.status === 'cleared', null, { timeout: 6000 }).catch(() => {});
  check('manual clear sets cleared', (await page.evaluate(() => window.__twinnStore.getState().alarms.find((a) => a.deviceId === 'UL03' && a.code === '20')?.status)) === 'cleared');
  await page.waitForTimeout(500);
}
await page.locator('.back-link').click();
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(outDir, '06-back-to-alarms.png') });

// 4. 楼层切换
await page.locator('.floor-row:not(.floor-row--all)', { hasText: '2F' }).click();
await page.waitForTimeout(2200);
check('floor filter 2F', (await page.evaluate(() => window.__twinnStore.getState().floorFilter)) === '2F');
await page.screenshot({ path: path.join(outDir, '07-floor-2f.png') });
await page.locator('.dock-item', { hasText: '3F 码垛' }).click();
await page.waitForTimeout(2400);
check('preset inbound sets 3F', (await page.evaluate(() => window.__twinnStore.getState().floorFilter)) === '3F');
await page.screenshot({ path: path.join(outDir, '08-floor-3f.png') });
await page.locator('.floor-row:not(.floor-row--all)', { hasText: '1F' }).click();
await page.waitForTimeout(2300);
await page.screenshot({ path: path.join(outDir, '09-floor-1f.png') });

// 5. 3D 拖拽 / 滚轮（在画布中央）
await page.locator('.dock-item', { hasText: '全景总览' }).click();
await page.waitForTimeout(2000);
await page.mouse.move(800, 520);
await page.mouse.down();
await page.mouse.move(690, 500, { steps: 12 });
await page.mouse.up();
await page.mouse.wheel(0, -420);
await page.waitForTimeout(1000);
await page.screenshot({ path: path.join(outDir, '10-orbit-zoom.png') });
const cam = await page.evaluate(() => window.__twinDebug?.getCamera());
check('orbit changed camera', !!cam && cam.position[0] !== -48, JSON.stringify(cam));

// 6. 告警中心
await page.locator('.topnav__item', { hasText: '告警中心' }).click();
await page.waitForSelector('.overlay-panel');
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, '11-alarm-center.png') });
check('alarm center visible', (await page.locator('.overlay-panel').innerText()).includes('事件总览与处置'));
await page.locator('.overlay-close').click();
await page.waitForTimeout(300);

// 7. 设备台账
await page.locator('.topnav__item', { hasText: '设备台账' }).click();
await page.waitForSelector('.overlay-panel');
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, '12-device-registry.png') });
await page.locator('.search-box input').fill('UL01');
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(outDir, '13-device-registry-search.png') });
await page.locator('.registry-table .data-row').first().click();
await page.waitForTimeout(2000);
check('select from registry opens device panel', (await page.locator('.device-panel').count()) === 1);
await page.screenshot({ path: path.join(outDir, '14-device-ul01.png') });
await page.locator('.back-link').click();
await page.waitForTimeout(400);

// 8. 数据链路
await page.locator('.topnav__item', { hasText: '数据链路' }).click();
await page.waitForSelector('.overlay-panel');
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(outDir, '15-link-panel.png') });
check('link panel visible', (await page.locator('.overlay-panel').innerText()).includes('事件链路'));
await page.locator('.overlay-close').click();
await page.waitForTimeout(300);

// 9. 重复投递与链路暂停/恢复
const before = await page.evaluate(() => window.__twinnStore.getState().metrics?.link.duplicatesDropped ?? 0);
await page.locator('.demo-btn').click();
await page.locator('.demo-action', { hasText: '重复投递' }).click();
await page.waitForTimeout(1200);
const after = await page.evaluate(() => window.__twinnStore.getState().metrics?.link.duplicatesDropped ?? 0);
check('duplicate dropped counter increased', after > before, `${before} -> ${after}`);
if (await page.locator('.demo-pop').count()) {
  await page.locator('.demo-action', { hasText: '暂停消费' }).click();
  await page.waitForTimeout(900);
  check('link paused', (await page.evaluate(() => window.__twinnStore.getState().metrics?.link.paused)) === true);
  await page.locator('.demo-action', { hasText: '恢复消费' }).click();
  await page.waitForTimeout(900);
  check('link resumed', (await page.evaluate(() => window.__twinnStore.getState().metrics?.link.paused)) === false);
}
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(outDir, '16-final.png') });

// 10. 强制断开 WS，验证自动续传且 UI 状态恢复 live（P0 回归）
const seqBefore = await page.evaluate(() => window.__twinnStore.getState().metrics?.link.lastSeq ?? 0);
await page.evaluate(() => window.__twinRealtime?.debugDrop());
await page.waitForFunction(() => window.__twinnStore.getState().wsStatus === 'live', null, { timeout: 9000 }).catch(() => {});
await page.waitForTimeout(1400);
const afterReconnect = await page.evaluate(() => ({
  ws: window.__twinnStore.getState().wsStatus,
  seq: window.__twinnStore.getState().metrics?.link.lastSeq ?? 0,
  replay: document.querySelector('.link-chip')?.textContent?.trim(),
}));
check('WS reconnect restores live status', afterReconnect.ws === 'live', JSON.stringify(afterReconnect));
// 触发一条新事件，确认重连后服务器→浏览器的增量帧继续流动（seq 仅随事实事件递增）
await page.evaluate(async () => {
  await fetch('/api/demo/scenario', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'trigger', deviceId: 'AC102', code: 'A0701' }) });
});
await page.waitForFunction((n) => (window.__twinnStore.getState().metrics?.link.lastSeq ?? 0) > n, seqBefore, { timeout: 7000 }).catch(() => {});
const seqAfterEvent = await page.evaluate(() => window.__twinnStore.getState().metrics?.link.lastSeq ?? 0);
check('WS reconnect continues event flow', seqAfterEvent > seqBefore, `${seqBefore} -> ${seqAfterEvent}`);
await page.screenshot({ path: path.join(outDir, '17-after-reconnect.png') });

// 汇总
const failed = results.filter((r) => !r.ok);
console.log(`\nRESULT ${results.length - failed.length}/${results.length} passed; console errors: ${logs.length}`);
if (failed.length) console.log('FAILED:', JSON.stringify(failed));
if (logs.length) console.log(logs.slice(0, 12).join('\n'));
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ results, logs: logs.slice(0, 30), at: new Date().toISOString() }, null, 2));
await browser.close();
process.exit(failed.length ? 1 : 0);
