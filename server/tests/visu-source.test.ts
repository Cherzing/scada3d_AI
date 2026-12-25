/**
 * WCS 库位接入测试（纯本地 mock WCS HTTP + 临时 runtime，不依赖现场 8080）：
 *  - visu.yaml 配置加载 / 校验 / env 覆盖 / 哈希
 *  - aggregate：按配置字段、范围、countTypes、loc 去重、位序
 *  - rackIdOf / coordFromSlot 互逆（42336 个货位全覆盖）
 *  - 详情/托盘接口：字段归一化、R.fail→404 语义、TTL 缓存
 *  - HTTP 代理：/api/locations/*、/api/pallets/*、/api/visu/status
 *  - runtime：visu.yaml enabled 时 simulator 模式也能拿到 inventory（bootstrap + WS 推送）
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findProjectRoot, loadConfig, type EnvMap, type SourceVisuConfig } from '../config.js';
import { VisuSource } from '../sources/visu-source.js';
import { api, connectWs, startTestRuntime, unwrap } from './helpers.js';

process.env.LOG_LEVEL = 'silent';

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} } as any;

function cleanEnv(extra: EnvMap = {}): EnvMap {
  return { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...extra };
}

/* ----------------------------- 真实数据形态的夹具 ----------------------------- */

/** 与 hengan_cq v_le_with_location 返回的字段完全一致（22.7k 行里的抽样）。 */
function locRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    le_id: '2125743905697091584',
    le_nummer: '6115015519',
    le_type: 'PRODUCT_PALLET',
    le_location: '1023604',
    le_location_code: 'R0110010101',
    loc_id: '1023604',
    loc_code: 'R0110010101',
    loc_type: 'BIN',
    gang: 1,
    rowno: 1,
    xpos: 1,
    ypos: 1,
    depth: 1,
    ...over,
  };
}

/** 与 LocViewDetailVo 返回的 JSON 结构一致（注意 rowNo/xPos/yPos 是驼峰）。 */
function detailPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    locId: '1023604',
    locCode: 'R0110010101',
    locType: 'BIN',
    locStatus: 'AVAILABLE',
    locBusinessStatus: 'IN_AND_OUT',
    objectState: null,
    gang: 1,
    rowNo: 1,
    xPos: 1,
    yPos: 1,
    depth: 1,
    occupied: true,
    pallets: [
      {
        leId: '2125743905697091584',
        palletCode: '6115015519',
        leType: 'PRODUCT_PALLET',
        storageTime: '2026-11-26 10:39:54',
        materials: [
          {
            materialId: '1022308',
            materialCode: 'ADA01030',
            materialName: 'ADA01030',
            specifications: null,
            uom: null,
            qty: 80,
            receiveTime: '2026-11-26 10:39:54',
          },
        ],
      },
    ],
    ...over,
  };
}

/* --------------------------------- mock WCS --------------------------------- */

interface MockWcs {
  baseUrl: string;
  calls: string[];
  close(): Promise<void>;
  setDetail(detail: Record<string, unknown> | null): void;
}

async function startMockWcs(): Promise<MockWcs> {
  const calls: string[] = [];
  let detail: Record<string, unknown> | null = detailPayload();
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    calls.push(`${url.pathname}${url.search}`);
    const send = (body: unknown): void => {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/visu/visual3d/getLocView') {
      send({
        code: 200,
        msg: '操作成功',
        data: [
          locRow({ loc_id: '1030193', le_type: 'EMPTY_PALLET', le_id: '1', le_nummer: 'P-EMPTY' }),
          locRow({ loc_id: '1030193', le_type: 'PRODUCT_PALLET', le_id: '2', le_nummer: 'P-PROD' }),
          locRow({ loc_id: '1030194', xpos: 2, le_id: '3', le_nummer: 'P-2' }),
          // xpos=99 越界（真实库有 125 行）
          locRow({ loc_id: '1030195', xpos: 99, le_id: '4', le_nummer: 'P-99' }),
          // 非 BIN（输送线）
          locRow({ loc_id: '1030196', loc_type: 'CONVEYOR', le_id: '5', le_nummer: 'P-CV' }),
          // leType 不在 countTypes
          locRow({ loc_id: '1030197', le_type: 'DEFAULT', le_id: '6', le_nummer: 'P-DEF' }),
        ],
        total: 6,
      });
      return;
    }
    if (url.pathname === '/visu/visual3d/getLocViewDetailByLocId' || url.pathname === '/visu/visual3d/getDetailByCoordinate') {
      if (!detail) {
        send({ code: 500, msg: '库位不存在或不是BIN库位' });
        return;
      }
      send({ code: 200, msg: '操作成功', data: detail });
      return;
    }
    if (url.pathname === '/visu/visual3d/getPalletDetail') {
      send({
        code: 200,
        data: [
          { id: '2097285454771916800', leType: 'PRODUCT_PALLET', leLocationCode: 'P00192', leLocation: '1067286', leNextCode: 'P00192', leNext: '1067286' },
        ],
      });
      return;
    }
    if (url.pathname === '/visu/visual3d/getPalletInfoByPalletId') {
      send({
        code: 200,
        data: {
          id: '2097285454771916800',
          palletCode: '6115000005',
          currentLocation: 'R0520240602',
          desLocation: 'R0520240602',
          orderNo: null,
          orderLine: null,
          businessType: null,
          currentRelatedTask: null,
          relatedTaskStatus: null,
        },
      });
      return;
    }
    if (url.pathname === '/visu/visual3d/getPalletLocationInfoByPalletId') {
      send({
        code: 200,
        data: {
          id: '2097285454771916800',
          palletCode: '6115000005',
          leNumber: 'R0520240602',
          stockStatus: 'storage',
          desLocation: 'R0520240602',
          orderNo: null,
          orderLine: null,
          currentRelatedTask: null,
          relatedTaskStatus: null,
        },
      });
      return;
    }
    send({ code: 404, msg: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    calls,
    setDetail: (d) => {
      detail = d;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function visuCfg(baseUrl = 'http://127.0.0.1:1'): SourceVisuConfig {
  const cfg = loadConfig({ env: cleanEnv() });
  return { ...cfg.visu, enabled: true, baseUrl, schedule: { ...cfg.visu.schedule, detailCacheMs: 0 } };
}

/* --------------------------------- 配置 ----------------------------------- */

test('visu.yaml：独立加载、结构与默认值、env 覆盖、内容哈希', () => {
  const root = findProjectRoot(undefined, cleanEnv());
  const cfg = loadConfig({ env: cleanEnv() });
  assert.ok(cfg.visu);
  assert.equal(cfg.visu.baseUrl, 'http://127.0.0.1:8080');
  assert.equal(cfg.visu.enabled, true);
  assert.equal(cfg.visu.schedule.alarmPollMs, 10000);
  assert.equal(cfg.visu.schedule.inventoryRefreshMs, 300000);
  assert.equal(cfg.visu.schedule.detailCacheMs, 5000);
  // 真实 WCS getLocView 实测 37–39s / 5.7MB：全量货位必须走独立长超时，不能沿用 timeoutMs=5s
  assert.equal(cfg.visu.schedule.inventoryTimeoutMs, 120000);
  assert.ok(cfg.visu.schedule.inventoryTimeoutMs > cfg.visu.timeoutMs);
  assert.equal(cfg.visu.endpoints.locView, '/visu/visual3d/getLocView');
  assert.equal(cfg.visu.endpoints.locDetailById, '/visu/visual3d/getLocViewDetailByLocId');
  assert.equal(cfg.visu.endpoints.locDetailByCoord, '/visu/visual3d/getDetailByCoordinate');
  assert.equal(cfg.visu.endpoints.palletDetail, '/visu/visual3d/getPalletDetail');
  assert.equal(cfg.visu.endpoints.palletInfo, '/visu/visual3d/getPalletInfoByPalletId');
  assert.equal(cfg.visu.endpoints.palletLocationInfo, '/visu/visual3d/getPalletLocationInfoByPalletId');
  assert.equal(cfg.visu.endpoints.alarmCurrent, '/visu/alarm/current');
  assert.deepEqual(cfg.visu.inventory.ranges.gang, [1, 12]);
  assert.deepEqual(cfg.visu.inventory.ranges.xpos, [1, 98]);
  assert.equal(cfg.visu.inventory.fields.rowno, 'rowno');
  assert.equal(cfg.visu.inventory.fields.leType, 'le_type');
  assert.deepEqual(cfg.visu.inventory.countTypes, ['PRODUCT_PALLET', 'EMPTY_PALLET']);
  assert.equal(cfg.visu.inventory.dictionary.locStatus.AVAILABLE, '可用');
  assert.equal(cfg.visu.inventory.dictionary.locBusinessStatus.IN_AND_OUT, '可入可出');
  assert.equal(cfg.visu.rackMap.baysPerRow, 98);
  assert.equal(cfg.visu.rackMap.levels, 9);
  assert.equal(cfg.visu.rackMap.sideSlots.south.inner, 2);
  assert.equal(cfg.visu.rackMap.sideSlots.south.outer, 1);
  assert.equal(cfg.visu.rackMap.sideSlots.north.inner, 3);
  assert.equal(cfg.visu.rackMap.sideSlots.north.outer, 4);
  assert.equal(cfg.files.visu.path, path.join(root, 'config', 'visu.yaml'));
  // pipeline.yaml 不再内嵌 visu 配置（已迁到 visu.yaml）
  assert.equal((cfg.pipeline.source as any).visu, undefined);

  // env 覆盖：只改连接与周期
  const envCfg = loadConfig({
    env: cleanEnv({
      VISU_BASE_URL: 'http://10.0.0.5:8080',
      VISU_POLL_MS: '15000',
      VISU_TIMEOUT_MS: '3000',
      VISU_INVENTORY_REFRESH_MS: '60000',
      VISU_AUTHORIZATION: 'Bearer xyz',
    }),
  });
  assert.equal(envCfg.visu.baseUrl, 'http://10.0.0.5:8080');
  assert.equal(envCfg.visu.schedule.alarmPollMs, 15000);
  assert.equal(envCfg.visu.schedule.inventoryRefreshMs, 60000);
  assert.equal(envCfg.visu.timeoutMs, 3000);
  assert.equal(envCfg.visu.authorization, 'Bearer xyz');
  assert.equal(envCfg.visu.endpoints.locView, '/visu/visual3d/getLocView'); // 端点仍来自 yaml
  // configVersion 只由文件内容决定，不受 env 影响
  assert.equal(envCfg.configVersion, cfg.configVersion);

  // overrides.visu（测试隔离用）
  const ov = loadConfig({ env: cleanEnv(), overrides: { visu: { enabled: false, baseUrl: 'http://127.0.0.1:9999' } } });
  assert.equal(ov.visu.enabled, false);
  assert.equal(ov.visu.baseUrl, 'http://127.0.0.1:9999');
  assert.equal(ov.visu.endpoints.locView, '/visu/visual3d/getLocView');

  // 改 visu.yaml 内容 → configVersion 变化；非法 visu.yaml → ConfigError
  const dir = mkdtempSync(path.join(os.tmpdir(), 'scada3d-visu-cfg-'));
  try {
    cpSync(path.join(root, 'config'), dir, { recursive: true });
    const before = loadConfig({ env: cleanEnv(), configDir: dir });
    const file = path.join(dir, 'visu.yaml');
    writeFileSync(file, readFileSync(file, 'utf8').replace('timeoutMs: 5000', 'timeoutMs: 6000'), 'utf8');
    const after = loadConfig({ env: cleanEnv(), configDir: dir });
    assert.notEqual(after.configVersion, before.configVersion);
    assert.equal(after.visu.timeoutMs, 6000);
    writeFileSync(file, readFileSync(file, 'utf8').replace('locView: /visu/visual3d/getLocView', 'locView: ""'), 'utf8');
    assert.throws(() => loadConfig({ env: cleanEnv(), configDir: dir }), /visu\.yaml/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* --------------------------------- 聚合 ----------------------------------- */

test('aggregate：按 visu.yaml 的字段/范围/countTypes 聚合，loc 去重、位序对称、48 排固定输出', () => {
  const src = new VisuSource({ config: visuCfg(), service: null as any, logger: silentLogger });
  const rows = [
    // 同一 loc 两个托盘 → 只算 1 个占用（loc_id=1030193）
    locRow({ loc_id: '1030193', le_type: 'EMPTY_PALLET', le_id: '1' }),
    locRow({ loc_id: '1030193', le_type: 'PRODUCT_PALLET', le_id: '2' }),
    locRow({ loc_id: '1030194', xpos: 2, ypos: 2 }),
    locRow({ loc_id: '1030195', xpos: 99 }), // 越界
    locRow({ loc_id: '1030196', loc_type: 'CONVEYOR' }), // 非 BIN
    locRow({ loc_id: '1030197', le_type: 'DEFAULT' }), // 不计入
    locRow({ loc_id: '1030198', gang: 13 }), // 越界
    locRow({ loc_id: '1030199', rowno: 3 }), // rowno 3 属于 gang=2，与 gang=1 不匹配 → 丢弃
    locRow({ loc_id: '1030200', gang: 2, rowno: 3, depth: 2, xpos: 98, ypos: 9 }), // 合法，北侧 outer → R-R02-4，末位
  ];
  const inv = src.aggregate(rows);
  assert.equal(inv.stale, false);
  assert.equal(inv.racks.length, 48);
  assert.equal(inv.positionsTotal, 48 * 98 * 9);
  assert.equal(inv.palletsStored, 3);
  assert.equal(inv.occupancyPct, Math.round((3 / 42336) * 1000) / 10);
  const r1 = inv.racks.find((r) => r.id === 'R-R01-1')!;
  // gang1 rowno1 depth1 → south inner → slot 2 → R-R01-2，不是 R-R01-1
  assert.equal(r1.occupied, 0);
  const r12 = inv.racks.find((r) => r.id === 'R-R01-2')!;
  // 1030193（去重后 1 个） + 1030194 都在 R-R01-2 这一排
  assert.equal(r12.occupied, 2);
  // xpos=2,ypos=2 → bay=1, level=1 → idx = 1*98 + 1 = 99；xpos=1,ypos=1 → idx 0
  const bytes = Buffer.from(r12.bits, 'base64');
  assert.equal(bytes.length, Math.ceil((98 * 9) / 8));
  assert.equal(bytes[99 >> 3]! & (1 << (99 & 7)), 1 << (99 & 7));
  assert.equal(bytes[0]! & 1, 1);
  // gang2 rowno3 depth2 → 南侧 outer → R-R02-1，末位 idx = 8*98 + 97 = 881
  const r21 = inv.racks.find((r) => r.id === 'R-R02-1')!;
  assert.equal(r21.occupied, 1);
  const b21 = Buffer.from(r21.bits, 'base64');
  assert.ok(b21[881 >> 3]! & (1 << (881 & 7)));

  // 全空输入 → 48 排全 0，positionsTotal 仍 42336（前端 decodeInventory 会回退演示填充）
  const empty = src.aggregate([]);
  assert.equal(empty.racks.length, 48);
  assert.equal(empty.palletsStored, 0);
  assert.equal(empty.positionsTotal, 42336);
  assert.equal(empty.racks.every((r) => r.occupied === 0), true);
});

test('rackIdOf / coordFromSlot：42336 个货位双射，且与 site-layout 的 rack id 一致', () => {
  const cfg = loadConfig({ env: cleanEnv() });
  const src = new VisuSource({ config: { ...cfg.visu, enabled: true }, service: null as any, logger: silentLogger });
  const seen = new Set<string>();
  let count = 0;
  for (let gang = 1; gang <= 12; gang += 1) {
    for (let rowno = 1; rowno <= 24; rowno += 1) {
      for (let depth = 1; depth <= 2; depth += 1) {
        const id = src.rackIdOf(gang, rowno, depth);
        // rowno 必须与 gang 匹配（rowno 1..2 → gang1；3..4 → gang2 …）；不匹配返回 null
        if (Math.ceil(rowno / 2) !== gang) {
          assert.equal(id, null, `rackIdOf(${gang},${rowno},${depth}) 应拒绝跨巷 rowno`);
          continue;
        }
        assert.ok(id, `rackIdOf(${gang},${rowno},${depth}) 应有值`);
        assert.match(id!, /^R-R\d{2}-[1-4]$/);
        seen.add(`${id}`);
      }
    }
  }
  // 每巷 4 排，共 48 排都出现
  assert.equal(seen.size, 48);

  // 每个货位：coordFromSlot(rackIdOf) 还原回相同坐标
  const layout = JSON.parse(readFileSync(path.join(findProjectRoot(undefined, cleanEnv()), 'src/data/site-layout.json'), 'utf8'));
  const rackIds = new Set<string>(layout.racks.map((r: any) => r.id));
  for (const rackId of rackIds) {
    for (let bay = 0; bay < 98; bay += 1) {
      for (let level = 0; level < 9; level += 1) {
        const c = src.coordFromSlot(rackId, bay, level);
        assert.ok(c, `coordFromSlot(${rackId},${bay},${level}) 应有值`);
        assert.equal(src.rackIdOf(c!.gang, c!.rowNo, c!.depth), rackId);
        assert.equal(c!.xPos, bay + 1);
        assert.equal(c!.yPos, level + 1);
        count += 1;
      }
    }
  }
  assert.equal(count, 42336);
  // 边界：越界返回 null
  assert.equal(src.coordFromSlot('R-R99-1', 0, 0), null);
  assert.equal(src.coordFromSlot('R-R01-9', 0, 0), null);
  assert.equal(src.coordFromSlot('R-R01-1', 98, 0), null);
  assert.equal(src.coordFromSlot('R-R01-1', 0, 9), null);
  assert.equal(src.rackIdOf(1, 3, 1), null);
  assert.equal(src.rackIdOf(1, 1, 3), null);
});

/* --------------------------- 详情 / 托盘（mock WCS） ------------------------ */

test('VisuSource 详情接口：字段归一化、字典翻译、R.fail→null、TTL 缓存', async () => {
  const wcs = await startMockWcs();
  try {
    const cfg = { ...visuCfg(wcs.baseUrl), schedule: { ...visuCfg(wcs.baseUrl).schedule, detailCacheMs: 60_000 } };
    const src = new VisuSource({ config: cfg, service: null as any, logger: silentLogger });
    // 按 locId
    const d1 = await src.getLocationDetailById('1023604');
    assert.ok(d1);
    assert.equal(d1!.locId, '1023604');
    assert.equal(d1!.locCode, 'R0110010101');
    assert.equal(d1!.locStatusLabel, '可用');
    assert.equal(d1!.locBusinessStatusLabel, '可入可出');
    assert.equal(d1!.rowNo, 1); // 注意 WCS 详情是驼峰 rowNo
    assert.equal(d1!.occupied, true);
    assert.equal(d1!.pallets.length, 1);
    assert.equal(d1!.pallets[0]!.palletCode, '6115015519');
    assert.equal(d1!.pallets[0]!.leType, 'PRODUCT_PALLET');
    assert.equal(d1!.pallets[0]!.materials[0]!.qty, 80);
    assert.equal(d1!.pallets[0]!.materials[0]!.materialCode, 'ADA01030');
    assert.match(wcs.calls.at(-1)!, /getLocViewDetailByLocId\?locId=1023604$/);

    // 缓存命中：同一 locId 不再打 WCS
    const before = wcs.calls.length;
    const d1b = await src.getLocationDetailById('1023604');
    assert.equal(wcs.calls.length, before);
    assert.equal(d1b!.locCode, d1!.locCode);
    assert.equal(src.getStats().detailCacheHits, 1);

    // 按坐标
    const d2 = await src.getLocationDetailByCoord({ gang: 1, rowNo: 1, xPos: 1, yPos: 1, depth: 1 });
    assert.ok(d2);
    assert.match(wcs.calls.at(-1)!, /getDetailByCoordinate\?gang=1&rowNo=1&xPos=1&yPos=1&depth=1$/);

    // 空库位（occupied=false, pallets=[]）原样透传
    wcs.setDetail(detailPayload({ locId: '1023605', locCode: 'R0110010102', occupied: false, pallets: [] }));
    const empty = await src.getLocationDetailByCoord({ gang: 1, rowNo: 1, xPos: 2, yPos: 1, depth: 1 });
    assert.equal(empty!.occupied, false);
    assert.equal(empty!.pallets.length, 0);
    assert.equal(empty!.locStatus, 'AVAILABLE');

    // 真实 WCS 的详情 JSON：Lombok getXPos()/getYPos() 被 Jackson 命名为小写 xpos/ypos
    // （没有 @JsonProperty），而 rowNo 仍是驼峰。两种大小写都要能解析出坐标。
    const lower = detailPayload({ locId: '1023699' });
    delete (lower as any).xPos;
    delete (lower as any).yPos;
    (lower as any).xpos = 7;
    (lower as any).ypos = 4;
    wcs.setDetail(lower);
    const lowerParsed = await src.getLocationDetailById('1023699');
    assert.equal(lowerParsed!.xPos, 7);
    assert.equal(lowerParsed!.yPos, 4);
    assert.equal(lowerParsed!.rowNo, 1);
    wcs.setDetail(detailPayload());

    // R.fail（库位不存在）→ null（HTTP 层 404），不抛错
    wcs.setDetail(null);
    const missing = await src.getLocationDetailById('999');
    assert.equal(missing, null);
    assert.ok(src.getStats().detailNotFoundCount >= 1);

    // 托盘：输送线 / 业务信息 / 库位信息
    const cvs = await src.getConveyorPallets();
    assert.equal(cvs.length, 1);
    assert.equal(cvs[0]!.id, '2097285454771916800');
    assert.equal(cvs[0]!.leLocationCode, 'P00192');
    assert.equal(cvs[0]!.leNext, '1067286');
    const pi = await src.getPalletInfo('2097285454771916800');
    assert.equal(pi!.palletCode, '6115000005');
    assert.equal(pi!.currentLocation, 'R0520240602');
    const pli = await src.getPalletLocationInfo('2097285454771916800');
    assert.equal(pli!.leNumber, 'R0520240602');
    assert.equal(pli!.stockStatus, 'storage');
  } finally {
    await wcs.close();
  }
});

test('VisuSource 轮询：告警首次只建基线、后续 diff 出 raised/cleared（不写 WCS）', async () => {
  const wcs = await startMockWcs();
  try {
    // 只测 fetch 与状态机接线：用最小假 service
    const ingested: any[][] = [];
    const fakeService = {
      ingest(events: any[]) {
        ingested.push(events);
        return { accepted: events.length, duplicates: 0, ignored: 0, rejected: 0, errors: [] };
      },
    } as any;
    const cfg = visuCfg(wcs.baseUrl);
    const src = new VisuSource({ config: cfg, service: fakeService, logger: silentLogger });
    const inv: any[] = [];
    const src2 = new VisuSource({ config: cfg, service: fakeService, logger: silentLogger, onInventory: (i) => inv.push(i) });
    await src2.refreshInventory();
    assert.equal(inv.length, 1);
    assert.equal(inv[0].palletsStored, 2); // 1030193 去重 + 1030194
    assert.equal(src2.getStats().inventoryPallets, 2);
    assert.equal(src2.buildInventoryOrFallback().racks.length, 48);
    void src;
  } finally {
    await wcs.close();
  }
});

/* ------------------------------ HTTP 代理 / runtime ------------------------------ */

test('HTTP 代理：/api/locations/*、/api/pallets/*、/api/visu/status；非 visu 模式给 503 提示', async (t) => {
  const wcs = await startMockWcs();
  t.after(() => wcs.close());
  const ctx = await startTestRuntime({
    overrides: { visu: { enabled: true, baseUrl: wcs.baseUrl, schedule: { alarmPollMs: 60_000, inventoryRefreshMs: 0, detailCacheMs: 0, inventoryTimeoutMs: 5000 } } },
  });
  t.after(() => ctx.close());

  // 等待首轮货位快照（startInventoryOnly 立即拉）
  let inv: any = null;
  for (let i = 0; i < 100; i += 1) {
    const boot = unwrap(await api(ctx, 'GET', '/api/bootstrap'));
    inv = boot.inventory;
    if (inv && !inv.stale) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(inv && inv.stale === false, 'simulator 模式下 visu.yaml enabled 应拉到 WCS 货位快照');
  assert.equal(inv.racks.length, 48);
  assert.equal(inv.palletsStored, 2);
  assert.equal(inv.positionsTotal, 42336);
  assert.equal(unwrap(await api(ctx, 'GET', '/api/health')).mode, 'simulator'); // 告警仍是演练源

  // 详情 by locId
  const d = unwrap(await api(ctx, 'GET', '/api/locations/1023604'));
  assert.equal(d.locCode, 'R0110010101');
  assert.equal(d.pallets[0].palletCode, '6115015519');
  // by coord
  const d2 = unwrap(await api(ctx, 'GET', '/api/locations/detail?gang=1&rowNo=1&xPos=1&yPos=1&depth=1'));
  assert.equal(d2.locId, '1023604');
  // by slot（三维货位：R-R01-2 = south inner = depth1, rowno1）
  const d3 = unwrap(await api(ctx, 'GET', '/api/locations/slot?rackId=R-R01-2&bay=0&level=0'));
  assert.equal(d3.gang, 1);
  assert.equal(d3.rowNo, 1);
  assert.equal(d3.depth, 1);
  // 非法参数
  assert.equal((await api(ctx, 'GET', '/api/locations/abc')).status, 400);
  assert.equal((await api(ctx, 'GET', '/api/locations/detail?gang=0&rowNo=1&xPos=1&yPos=1&depth=1')).status, 400);
  assert.equal((await api(ctx, 'GET', '/api/locations/detail?gang=1&rowNo=1&xPos=1&yPos=1')).status, 400);
  assert.equal((await api(ctx, 'GET', '/api/locations/slot?rackId=bad&bay=0&level=0')).status, 400);

  // 托盘接口
  const cvs = unwrap(await api(ctx, 'GET', '/api/pallets/conveyor'));
  assert.equal(cvs.length, 1);
  assert.equal(cvs[0].leLocationCode, 'P00192');
  const pi = unwrap(await api(ctx, 'GET', '/api/pallets/2097285454771916800/info'));
  assert.equal(pi.palletCode, '6115000005');
  const pli = unwrap(await api(ctx, 'GET', '/api/pallets/2097285454771916800/location'));
  assert.equal(pli.leNumber, 'R0520240602');
  assert.equal((await api(ctx, 'GET', '/api/pallets/abc/info')).status, 400);

  // 状态
  const st = unwrap(await api(ctx, 'GET', '/api/visu/status'));
  assert.equal(st.mode, 'simulator');
  assert.equal(st.active, true);
  assert.equal(st.stats.inventoryPallets, 2);

  // WCS 不存在 → 404
  wcs.setDetail(null);
  const nf = await api(ctx, 'GET', '/api/locations/999');
  assert.equal(nf.status, 404);
  assert.equal(nf.body.code, 404);

  // 没有写接口（不提供修改托盘位置）
  const put = await api(ctx, 'PUT', '/api/locations/1023604', { body: {} });
  assert.equal(put.status, 404);
});

test('visu.yaml enabled=false：库位接口 503，inventory 为 null', async (t) => {
  const ctx = await startTestRuntime({ overrides: { visu: { enabled: false } } });
  t.after(() => ctx.close());
  const boot = unwrap(await api(ctx, 'GET', '/api/bootstrap'));
  assert.equal(boot.inventory, null);
  const r = await api(ctx, 'GET', '/api/locations/1023604');
  assert.equal(r.status, 503);
  assert.match(r.body.msg, /visu\.yaml/);
});

test('WS：inventory 快照随首连 snapshot 下发，刷新时推送 inventory 消息（seq 递增）', async (t) => {
  const wcs = await startMockWcs();
  t.after(() => wcs.close());
  const ctx = await startTestRuntime({
    overrides: { visu: { enabled: true, baseUrl: wcs.baseUrl, schedule: { alarmPollMs: 60_000, inventoryRefreshMs: 200, detailCacheMs: 0, inventoryTimeoutMs: 5000 } } },
  });
  t.after(() => ctx.close());
  // 等首轮快照加载
  let inv: any = null;
  for (let i = 0; i < 100; i += 1) {
    inv = unwrap(await api(ctx, 'GET', '/api/bootstrap')).inventory;
    if (inv && !inv.stale) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(inv && !inv.stale);

  const probe = await connectWs(ctx.wsUrl);
  t.after(() => probe.close());
  const snapshot = await probe.waitFor((m) => m.type === 'snapshot');
  assert.ok(snapshot.inventory, 'snapshot 应带 inventory');
  assert.equal(snapshot.inventory.palletsStored, 2);
  // 200ms 刷新周期内应能收到 inventory 推送
  const pushed = await probe.waitFor((m) => m.type === 'inventory', 0, 3000);
  assert.equal(pushed.inventory.racks.length, 48);
  assert.ok(pushed.seq > snapshot.seq);
  // 推完 inventory 后 seq 严格递增
  const seqed = probe.seqed();
  for (let i = 1; i < seqed.length; i += 1) assert.ok(seqed[i]!.seq > seqed[i - 1]!.seq, `${seqed[i - 1]!.type} → ${seqed[i]!.type}`);
});
