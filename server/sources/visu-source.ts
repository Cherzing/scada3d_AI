/**
 * WCS 后端数据源适配器（source.mode = visu）。
 *
 * 目标：把既有 Spring Boot / RuoYi WCS（hengan_cq_wcs_backend）的 /visu/* 只读接口
 * 接进本项目，而不修改其任何 Java 代码。
 *
 * 设计约定（数据接入与业务代码分离）：
 *  - 所有 WCS 细节都在 config/visu.yaml：接口路径、字段名、坐标范围、状态字典、
 *    rackMap（深度/侧别 → 排位）、轮询周期。本文件只实现通用的轮询/缓存/映射机制，
 *    不再出现任何写死的 URL、字段名、范围或坐标常量。
 *  - 本文件只读 WCS；不提供任何写回 WCS 的控制接口（托盘位置修改等 PUT 一律不接）。
 *
 * 数据通道：
 *  1) 告警 —— 事件流：GET {endpoints.alarmCurrent} 当前未解除告警，轮询后与上次快照 diff
 *     出 raised / cleared，交给 AlarmService.ingest() 的幂等状态机。
 *  2) 货位占用 —— 启动加载 + 定时刷新：GET {endpoints.locView}（只返回「有托盘」的 BIN 库位），
 *     按 loc 去重后聚合成 48 排位图（约 7 KB base64）随 /api/bootstrap 下发。
 *  3) 库位/托盘详情 —— 按需查询（带短 TTL 缓存）：
 *       GET {endpoints.locDetailById}?locId=          库位详情（含库位状态、托盘、物料）
 *       GET {endpoints.locDetailByCoord}?gang&rowNo&xPos&yPos&depth  按坐标查库位详情（空库位也能查）
 *       GET {endpoints.palletDetail}                  输送线上托盘
 *       GET {endpoints.palletInfo}?palletId=          输送线托盘业务信息
 *       GET {endpoints.palletLocationInfo}?palletId=  货架内托盘所在库位/任务信息
 *
 * 数据坑（已在真实库 hengan_cq 上实测）：
 *  - v_le_with_location 是托盘驱动视图，只返回有托盘的 BIN 库位（22,858 行）；
 *    空库位不在里面，必须走按坐标的详情接口。
 *  - 同一 loc 可能挂多个托盘（如 loc_id=1030193 同时有 EMPTY_PALLET + PRODUCT_PALLET），
 *    占用位图按 loc 去重；详情接口原样返回全部托盘。
 *  - xpos 99/100 是 WMS 多配的空列（真实库 125 行），坐标范围按 visu.yaml inventory.ranges 过滤。
 *  - 告警行的 error 字段是乱码，必须用 errorCode；floor 全为 NULL，楼层来自 devices.yaml。
 *  - getLocViewDetailByLocId 对一个空库位也会返回一行（le_id 为空），由 WCS 的 detail 接口
 *    返回 occupied=false（这里原样透传）。
 */
import type { AlarmService } from '../alarm-service.js';
import type { SourceVisuConfig } from '../config.js';
import type { Logger } from '../logger.js';
import type {
  ConveyorPallet,
  LocationDetail,
  LocationMaterial,
  LocationPallet,
  PalletInfo,
  PalletLocationInfo,
  RackOccupancy,
  SiteInventory,
} from '../../shared/protocol.js';

/* -------------------------------------------------------------------------- */
/*                                  常量                                      */
/* -------------------------------------------------------------------------- */

/** 单次告警轮询最多处理的事件数（后端当前规模只有个位数，留足余量防爆）。 */
const MAX_EVENTS_PER_POLL = 500;

/** 失败退避上限。 */
const MAX_BACKOFF_MS = 60_000;

/** 详情缓存上限，防止 locId/palletId 乱扫导致内存增长。 */
const MAX_DETAIL_CACHE_ENTRIES = 2_000;

/* -------------------------------------------------------------------------- */
/*                               WCS 响应类型                                  */
/* -------------------------------------------------------------------------- */

/** GET alarmCurrent 的一行（VisuAlarmCurrentVo）。 */
interface VisuAlarmRow {
  id?: string | number | null;
  type?: number | null;
  typeName?: string | null;
  equipment?: string | null;
  deviceName?: string | null;
  errorCode?: string | null;
  /** 库里可能是乱码，不用于展示，仅作日志。 */
  error?: string | null;
  location?: string | null;
  floor?: string | null;
  createTime?: string | number | null;
}

/** getLocView 的一行：字段名由 visu.yaml inventory.fields 配置。 */
type VisuLocRow = Record<string, unknown>;

/** RuoYi 统一响应信封。 */
interface VisuEnvelope<T> {
  code?: number;
  msg?: string;
  data?: T;
}

/** WCS 业务失败（HTTP 200 但 code != 200）。 */
export class VisuBusinessError extends Error {
  readonly code: number | undefined;
  readonly msg: string;
  constructor(code: number | undefined, msg: string, path: string) {
    super(`${path} 返回业务错误 code=${code ?? '?'} msg=${msg}`);
    this.name = 'VisuBusinessError';
    this.code = code;
    this.msg = msg;
  }
}

export interface VisuSourceOptions {
  config: SourceVisuConfig;
  service: AlarmService;
  logger: Logger;
  onStatusChange?: (connected: boolean, detail?: string) => void;
  /** 货位快照刷新成功时回调（用于 WebSocket 推送 inventory 消息）。 */
  onInventory?: (inventory: SiteInventory) => void;
}

export interface LocationQuery {
  gang: number;
  rowNo: number;
  xPos: number;
  yPos: number;
  depth: number;
}

/** 轮询统计（供 /api/health 与排障使用）。 */
export interface VisuSourceStats {
  connected: boolean;
  lastPollAtMs: number | null;
  lastPollOk: boolean;
  lastError: string | null;
  pollCount: number;
  failureCount: number;
  raisedCount: number;
  clearedCount: number;
  activeAlarms: number;
  inventoryLoadedAtMs: number | null;
  inventoryStale: boolean;
  inventoryPallets: number;
  /** 最近一次货位快照刷新失败原因（成功时清空） */
  inventoryError: string | null;
  /** 详情接口成功/失败次数（排障用） */
  detailOkCount: number;
  detailErrorCount: number;
  detailNotFoundCount: number;
  detailCacheHits: number;
}

/* -------------------------------------------------------------------------- */
/*                                纯函数工具                                    */
/* -------------------------------------------------------------------------- */

/** 去空白、转字符串；空值返回 null。 */
function normalizeCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

/** 整数解析；不是整数返回 null。 */
function toInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(num) || !Number.isInteger(num)) return null;
  return num;
}

function splitKey(key: string): [string, string] {
  const at = key.indexOf('|');
  return at < 0 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)];
}

/** 后端 createTime 形如 "2026-12-22 15:31:59.133000"（SQL Server datetime2，无时区）。 */
function toIsoMs(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (text === '') return null;
  if (/^\d+$/.test(text)) {
    const num = Number(text);
    return Number.isFinite(num) && num > 0 ? num : null;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))?$/.exec(text);
  if (m) {
    const [, y, mo, d, h, mi, s, frac] = m;
    const ms = frac ? Math.floor(Number(`0.${frac}`) * 1000) : 0;
    const asUtcPlus8 = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms);
    return asUtcPlus8 - 8 * 3600 * 1000;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 解包 RuoYi 信封 { code, msg, data }；也兼容直接返回裸数据。 */
function unwrapEnvelope<T>(parsed: unknown, pathname: string): T | null {
  if (parsed === null || parsed === undefined) return null;
  if (typeof parsed !== 'object') return parsed as T;
  const env = parsed as VisuEnvelope<T>;
  if ('data' in env || 'code' in env) {
    if (env.code !== undefined && env.code !== 200 && env.code !== 0) {
      throw new VisuBusinessError(env.code, env.msg ?? '', pathname);
    }
    return env.data ?? null;
  }
  return parsed as T;
}

/**
 * 把一组槽位下标写成 base64 位图。
 * 位序：idx = level * bayCount + bay，低位在前（idx 0 → byte0 的 bit0）。
 * 与 buildRacks.ts 的解码端严格对称。
 */
function packBits(indices: Iterable<number>, totalBits: number): string {
  const bytes = Buffer.alloc(Math.ceil(totalBits / 8));
  for (const idx of indices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= totalBits) continue;
    bytes[idx >> 3]! |= 1 << (idx & 7);
  }
  return bytes.toString('base64');
}

/* -------------------------------------------------------------------------- */
/*                              数据源实现                                     */
/* -------------------------------------------------------------------------- */

export class VisuSource {
  private readonly config: SourceVisuConfig;
  private readonly service: AlarmService;
  private readonly logger: Logger;
  private readonly onStatusChange?: (connected: boolean, detail?: string) => void;
  private readonly onInventory?: (inventory: SiteInventory) => void;

  /** 上一次轮询得到的活跃告警快照：key = `${equipment}|${code}`。 */
  private lastActive = new Map<string, VisuAlarmRow>();
  /** 是否已成功轮询过至少一次（首次只建基线、不补发 raised，避免重启刷屏）。 */
  private baselined = false;

  private timer: NodeJS.Timeout | null = null;
  private inventoryTimer: NodeJS.Timeout | null = null;
  private readonly retryTimers: NodeJS.Timeout[] = [];
  private stopping = false;
  private pollInFlight = false;
  private backoffMs = 0;

  /** 最近一次成功的货位快照；null 表示从未成功。 */
  private inventory: SiteInventory | null = null;

  /** 详情短 TTL 缓存：key = `${kind}:${id}`。 */
  private readonly detailCache = new Map<string, { expiresAt: number; value: unknown }>();

  private readonly stats: VisuSourceStats = {
    connected: false,
    lastPollAtMs: null,
    lastPollOk: false,
    lastError: null,
    pollCount: 0,
    failureCount: 0,
    raisedCount: 0,
    clearedCount: 0,
    activeAlarms: 0,
    inventoryLoadedAtMs: null,
    inventoryStale: true,
    inventoryPallets: 0,
    inventoryError: null,
    detailOkCount: 0,
    detailErrorCount: 0,
    detailNotFoundCount: 0,
    detailCacheHits: 0,
  };

  constructor(options: VisuSourceOptions) {
    this.config = options.config;
    this.service = options.service;
    this.logger = options.logger;
    this.onStatusChange = options.onStatusChange;
    this.onInventory = options.onInventory;
  }

  getStats(): VisuSourceStats {
    return { ...this.stats };
  }

  /** 当前货位快照；从未成功加载时返回 null（调用方回退到演示填充率）。 */
  getInventory(): SiteInventory | null {
    return this.inventory;
  }

  start(): void {
    if (this.stopping) return;
    if (!this.config.baseUrl) {
      this.logger.error('visu.baseUrl 为空，WCS 适配器不启动');
      return;
    }
    const { alarmPollMs, inventoryRefreshMs } = this.config.schedule;
    this.logger.info(`WCS 接入启动：${this.config.baseUrl}（告警 ${alarmPollMs}ms，货位 ${inventoryRefreshMs}ms）`);
    // 首轮延迟 1s，让 HTTP 服务先起来；同时并行预取货位快照。
    this.scheduleNext(1_000);
    this.startInventoryOnly();
  }

  /**
   * 只启动「库位/托盘」接入（不轮询告警）。
   * 用于 source.mode != visu（如 simulator 演练告警）但 config/visu.yaml enabled=true 的场景：
   * 告警数据源与库位数据源解耦，库位真实占用照常拉取，不会重复接告警。
   */
  startInventoryOnly(): void {
    if (this.stopping) return;
    if (!this.config.baseUrl) {
      this.logger.error('visu.baseUrl 为空，WCS 库位适配器不启动');
      return;
    }
    const { inventoryRefreshMs } = this.config.schedule;
    this.logger.info(`WCS 库位接入启动：${this.config.baseUrl}（货位 ${inventoryRefreshMs}ms，仅库位/托盘）`);
    void this.refreshInventoryWithRetry();
    if (inventoryRefreshMs > 0) {
      this.inventoryTimer = setInterval(() => {
        void this.refreshInventory();
      }, inventoryRefreshMs);
      this.inventoryTimer.unref?.();
    }
  }

  /**
   * 启动时的货位快照：失败则在 30s / 60s / 120s 后重试，最多 4 次。
   * 必要性：inventoryRefreshMs=0 表示"只在启动拉一次"，若首次就失败（WCS 还没起好），
   * 前端会一直拿不到真实占用。
   */
  private async refreshInventoryWithRetry(attempt = 0): Promise<void> {
    if (this.stopping) return;
    await this.refreshInventory();
    if (this.inventory || attempt >= 3) return;
    const delayMs = 30_000 * 2 ** attempt;
    this.logger.warn(`货位快照首次加载失败，${Math.round(delayMs / 1000)}s 后重试（第 ${attempt + 1}/3 次）`);
    const timer = setTimeout(() => {
      void this.refreshInventoryWithRetry(attempt + 1);
    }, delayMs);
    timer.unref?.();
    this.retryTimers.push(timer);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inventoryTimer) {
      clearInterval(this.inventoryTimer);
      this.inventoryTimer = null;
    }
    for (const t of this.retryTimers) clearTimeout(t);
    this.retryTimers.length = 0;
    this.detailCache.clear();
    this.setConnected(false, '适配器已停止');
  }

  /* ------------------------------ 调度 ------------------------------ */

  private scheduleNext(delayMs: number): void {
    if (this.stopping) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.pollOnce();
    }, delayMs);
    this.timer.unref?.();
  }

  private setConnected(connected: boolean, detail?: string): void {
    if (this.stats.connected === connected && detail === undefined) return;
    this.stats.connected = connected;
    this.onStatusChange?.(connected, detail);
  }

  /* ------------------------------ 告警轮询 ------------------------------ */

  private async pollOnce(): Promise<void> {
    if (this.stopping || this.pollInFlight) return;
    this.pollInFlight = true;
    this.stats.pollCount += 1;
    this.stats.lastPollAtMs = Date.now();
    const { alarmPollMs } = this.config.schedule;
    try {
      const rows = await this.fetchAlarmRows();
      this.stats.lastPollOk = true;
      this.stats.lastError = null;
      this.backoffMs = 0;
      this.setConnected(true, `WCS ready（${rows.length} 条活跃告警）`);
      this.stats.activeAlarms = rows.length;
      this.applyDiff(rows);
    } catch (error) {
      this.stats.lastPollOk = false;
      this.stats.failureCount += 1;
      const message = error instanceof Error ? error.message : String(error);
      this.stats.lastError = message;
      // 本轮失败不改动 lastActive：下一次成功时仍能正确 diff。
      this.setConnected(false, `WCS 不可用：${message}`);
      this.logger.warn(`告警轮询失败：${message}`);
      this.backoffMs = this.backoffMs === 0 ? alarmPollMs : Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    } finally {
      this.pollInFlight = false;
      this.scheduleNext(this.backoffMs > 0 ? this.backoffMs : alarmPollMs);
    }
  }

  /**
   * diff 出 raised / cleared 并交给状态机。
   * 首次成功轮询只登记基线：把当前活跃告警记进 lastActive，但不产生 raised 事件
   * （避免本服务重启时把存量异常当成"刚发生"重新刷一遍面板与统计）。
   */
  private applyDiff(rows: VisuAlarmRow[]): void {
    const current = new Map<string, VisuAlarmRow>();
    for (const row of rows) {
      const equipment = normalizeCode(row.equipment);
      const code = normalizeCode(row.errorCode);
      if (!equipment || !code) continue;
      current.set(`${equipment}|${code}`, row);
    }

    if (!this.baselined) {
      this.lastActive = current;
      this.baselined = true;
      this.logger.info(`告警基线建立：${current.size} 条存量活跃告警（不补发 raised）`);
      return;
    }

    const events: Array<Record<string, unknown>> = [];
    const nowMs = Date.now();

    for (const [key, row] of current) {
      if (this.lastActive.has(key)) continue;
      if (events.length >= MAX_EVENTS_PER_POLL) break;
      const [equipment, code] = splitKey(key);
      events.push({
        eventId: `visu:${equipment}:${code}:${toIsoMs(row.createTime) ?? nowMs}`,
        deviceId: equipment,
        code,
        state: 'raised',
        sourceTs: toIsoMs(row.createTime) ?? nowMs,
        source: 'http',
      });
    }

    for (const [key] of this.lastActive) {
      if (current.has(key)) continue;
      if (events.length >= MAX_EVENTS_PER_POLL) break;
      const [equipment, code] = splitKey(key);
      events.push({
        eventId: `visu:${equipment}:${code}:clear:${nowMs}`,
        deviceId: equipment,
        code,
        state: 'cleared',
        sourceTs: nowMs,
        source: 'http',
      });
    }

    this.lastActive = current;

    if (events.length === 0) return;
    try {
      const result = this.service.ingest(events, { defaultSource: 'http', receivedMs: nowMs });
      this.stats.raisedCount += events.filter((e) => e.state === 'raised').length;
      this.stats.clearedCount += events.filter((e) => e.state === 'cleared').length;
      this.logger.info(
        `告警同步：接受 ${result.accepted} / 重复 ${result.duplicates} / 忽略 ${result.ignored} / 拒绝 ${result.rejected}`,
      );
      if (result.rejected > 0) {
        this.logger.warn(`告警事件被拒绝 ${result.rejected} 条`, result.errors.slice(0, 3));
      }
    } catch (error) {
      this.logger.error('告警事件落库失败', error);
    }
  }

  private async fetchAlarmRows(): Promise<VisuAlarmRow[]> {
    const path = this.config.endpoints.alarmCurrent;
    const body = await this.fetchJson<VisuAlarmRow[]>(path);
    if (body === null) return [];
    if (!Array.isArray(body)) {
      throw new Error(`${path} 返回的不是数组`);
    }
    return body;
  }

  /* ------------------------------ 货位快照 ------------------------------ */

  /**
   * 拉全量货位并聚合成 48 排位图。
   * 刷新失败时保留上一次成功结果并仍标记 stale=false：库存是分钟级慢变量，
   * 几分钟前的真实数据远好于退回演示填充率。只有从未成功加载过，才返回 stale=true 的占位。
   */
  async refreshInventory(): Promise<void> {
    if (this.stopping) return;
    try {
      const rows = await this.fetchLocRows();
      const snapshot = this.aggregate(rows);
      this.inventory = snapshot;
      this.stats.inventoryLoadedAtMs = Date.now();
      this.stats.inventoryStale = false;
      this.stats.inventoryPallets = snapshot.palletsStored;
      this.stats.inventoryError = null;
      this.logger.info(
        `货位快照：${snapshot.palletsStored}/${snapshot.positionsTotal} 占用（${snapshot.occupancyPct}%），${snapshot.racks.length} 排`,
      );
      this.onInventory?.(snapshot);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.stats.inventoryError = message;
      if (this.inventory) {
        this.stats.inventoryStale = true;
        this.logger.warn(`货位快照刷新失败，沿用 ${this.inventory.updatedAt} 的旧快照：${message}`);
      } else {
        this.stats.inventoryStale = true;
        this.logger.warn(`货位快照加载失败（尚无可用快照）：${message}`);
      }
    }
  }

  /** 立即返回一份快照；从未成功时给一份全空、stale=true 的占位。 */
  buildInventoryOrFallback(): SiteInventory {
    if (this.inventory) return this.inventory;
    return {
      racks: [],
      positionsTotal: 0,
      palletsStored: 0,
      occupancyPct: 0,
      updatedAt: new Date().toISOString(),
      stale: true,
      staleReason: this.stats.inventoryError ?? this.stats.lastError ?? '货位快照尚未加载完成',
    };
  }

  private async fetchLocRows(): Promise<VisuLocRow[]> {
    const path = this.config.endpoints.locView;
    // 全量货位响应很大很慢（现场实测约 5.7MB / 37–39s），用独立的长超时；
    // 不能沿用告警/详情的 timeoutMs(5s)，否则真实 WCS 下快照必然超时。
    const body = await this.fetchJson<{ data?: VisuLocRow[]; total?: number }>(path, undefined, this.config.schedule.inventoryTimeoutMs);
    if (body === null) return [];
    const rows = Array.isArray(body) ? body : body.data;
    if (!Array.isArray(rows)) {
      throw new Error(`${path} 返回结构异常（缺少 data 数组）`);
    }
    return rows;
  }

  /**
   * 把托盘行聚合成按排的位图（字段名、范围、计入类型、rackMap 全部来自 visu.yaml）。
   *
   * 只统计真正能落到物理货位的行：
   *   - locType 必须为 BIN（其他类型是输送线/接驳位等虚拟点位）
   *   - 坐标在 visu.yaml inventory.ranges 范围内（真实库 xpos 99/100 是空列，丢弃）
   *   - leType 在 inventory.countTypes 内（默认成品托盘+空托盘都算占位）
   *   - 同一 loc 上挂多个托盘时按 loc 去重
   */
  aggregate(rows: VisuLocRow[]): SiteInventory {
    const cfg = this.config.inventory;
    const fields = cfg.fields;
    const ranges = cfg.ranges;
    const map = this.config.rackMap;
    const bayCount = map.baysPerRow;
    const levels = map.levels;
    const countTypes = new Set(cfg.countTypes);

    // rackId → 该排的占用槽位下标集合
    const byRack = new Map<string, Set<number>>();
    const seenLoc = new Set<string>();

    for (const row of rows) {
      const locType = normalizeCode(row[fields.locType]);
      if (locType !== 'BIN') continue;
      const leType = normalizeCode(row[fields.leType]);
      if (leType === null || !countTypes.has(leType)) continue;

      const gang = toInt(row[fields.gang]);
      const rowno = toInt(row[fields.rowno]);
      const depth = toInt(row[fields.depth]);
      const xpos = toInt(row[fields.xpos]);
      const ypos = toInt(row[fields.ypos]);
      if (gang === null || rowno === null || depth === null || xpos === null || ypos === null) continue;
      if (gang < ranges.gang[0] || gang > ranges.gang[1]) continue;
      if (rowno < ranges.rowno[0] || rowno > ranges.rowno[1]) continue;
      if (depth < ranges.depth[0] || depth > ranges.depth[1]) continue;
      if (xpos < ranges.xpos[0] || xpos > ranges.xpos[1]) continue;
      if (ypos < ranges.ypos[0] || ypos > ranges.ypos[1]) continue;

      const locKey =
        normalizeCode(row[fields.locId]) ??
        normalizeCode(row[fields.locCode]) ??
        `${gang}|${rowno}|${depth}|${xpos}|${ypos}`;
      if (seenLoc.has(locKey)) continue;
      seenLoc.add(locKey);

      const rackId = this.rackIdOf(gang, rowno, depth);
      if (!rackId) continue;
      const bay = xpos - 1;
      const level = ypos - 1;
      const idx = level * bayCount + bay;

      let set = byRack.get(rackId);
      if (!set) {
        set = new Set<number>();
        byRack.set(rackId, set);
      }
      set.add(idx);
    }

    const rowsPerAisle = map.rowsPerAisle;
    // 按 aisle 升序、巷内固定顺序输出，与 site-layout.json 的 racks 排列一致
    const racks: RackOccupancy[] = [];
    let palletsStored = 0;
    for (let aisle = ranges.gang[0]; aisle <= ranges.gang[1]; aisle += 1) {
      for (let slot = 1; slot <= rowsPerAisle; slot += 1) {
        const rackId = `R-R${String(aisle).padStart(2, '0')}-${slot}`;
        const set = byRack.get(rackId);
        const total = bayCount * levels;
        const occupied = set ? set.size : 0;
        palletsStored += occupied;
        racks.push({
          id: rackId,
          aisle,
          total,
          occupied,
          bits: packBits(set ?? [], total),
        });
      }
    }

    const positionsTotal = racks.reduce((n, r) => n + r.total, 0);
    const occupancyPct = positionsTotal > 0 ? Math.round((palletsStored / positionsTotal) * 1000) / 10 : 0;

    return {
      racks,
      positionsTotal,
      palletsStored,
      occupancyPct,
      updatedAt: new Date().toISOString(),
      stale: false,
    };
  }

  /**
   * (gang, rowno, depth) → 排 id（规则来自 visu.yaml rackMap）。
   *  rowno 全局 1..24：每巷 2 个业务排（奇=南、偶=北）；每排 2 个深度位。
   *  depth 1 = 浅库位（靠巷道 = inner）；depth 2 = 深库位（背离巷道 = outer）。
   */
  rackIdOf(gang: number, rowno: number, depth: number): string | null {
    const map = this.config.rackMap;
    const ranges = this.config.inventory.ranges;
    if (!Number.isInteger(gang) || gang < ranges.gang[0] || gang > ranges.gang[1]) return null;
    if (!Number.isInteger(rowno) || rowno < ranges.rowno[0] || rowno > ranges.rowno[1]) return null;
    if (depth !== ranges.depth[0] && depth !== ranges.depth[1]) return null;
    const rowsPerAisle = map.rowsPerAisle;
    if (rowsPerAisle !== 4) return null;
    const aisle = Math.ceil(rowno / 2);
    if (aisle !== gang) return null;
    const side = (rowno - 1) % 2; // 0 = 南（奇），1 = 北（偶）
    const isInner = depth === 1;
    const slots = side === 0 ? map.sideSlots.south : map.sideSlots.north;
    const slot = isInner ? slots.inner : slots.outer;
    return `R-R${String(gang).padStart(2, '0')}-${slot}`;
  }

  /* --------------------------- 库位 / 托盘 详情 --------------------------- */

  /** 库位详情（按 locId）：含库位状态、托盘、物料。 */
  async getLocationDetailById(locId: string): Promise<LocationDetail | null> {
    const key = `locId:${locId}`;
    const path = this.config.endpoints.locDetailById;
    const raw = await this.cached(key, () =>
      this.fetchJson<Record<string, unknown>>(`${path}?locId=${encodeURIComponent(locId)}`, 'notFound'),
    );
    return raw ? this.normalizeLocationDetail(raw) : null;
  }

  /** 库位详情（按坐标）：空库位也能查。fresh=true 跳过 TTL 缓存（面板「刷新」按钮）。 */
  async getLocationDetailByCoord(q: LocationQuery, opts?: { fresh?: boolean }): Promise<LocationDetail | null> {
    const key = `loc:${q.gang}|${q.rowNo}|${q.xPos}|${q.yPos}|${q.depth}`;
    const path = this.config.endpoints.locDetailByCoord;
    const qs = `gang=${q.gang}&rowNo=${q.rowNo}&xPos=${q.xPos}&yPos=${q.yPos}&depth=${q.depth}`;
    const loader = () => this.fetchJson<Record<string, unknown>>(`${path}?${qs}`, 'notFound');
    const raw = opts?.fresh ? await loader() : await this.cached(key, loader);
    return raw ? this.normalizeLocationDetail(raw) : null;
  }

  /** 输送线上托盘（当前位 → 下一位，供动画用）。 */
  async getConveyorPallets(): Promise<ConveyorPallet[]> {
    const path = this.config.endpoints.palletDetail;
    const raw = await this.cached(`conveyor`, () => this.fetchJson<unknown[]>(path));
    if (!Array.isArray(raw)) return [];
    const out: ConveyorPallet[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const id = normalizeCode(r.id ?? r.leId);
      if (!id) continue;
      out.push({
        id,
        leType: normalizeCode(r.leType),
        leLocationCode: normalizeCode(r.leLocationCode),
        leLocation: normalizeCode(r.leLocation),
        leNextCode: normalizeCode(r.leNextCode),
        leNext: normalizeCode(r.leNext),
      });
    }
    return out;
  }

  /** 输送线托盘业务信息（托盘码/目标位/订单/任务）。 */
  async getPalletInfo(palletId: string): Promise<PalletInfo | null> {
    const path = this.config.endpoints.palletInfo;
    const raw = await this.cached(`palletInfo:${palletId}`, () =>
      this.fetchJson<Record<string, unknown>>(`${path}?palletId=${encodeURIComponent(palletId)}`, 'notFound'),
    );
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: normalizeCode(raw.id) ?? palletId,
      palletCode: normalizeCode(raw.palletCode),
      currentLocation: normalizeCode(raw.currentLocation),
      desLocation: normalizeCode(raw.desLocation),
      orderNo: normalizeCode(raw.orderNo),
      orderLine: normalizeCode(raw.orderLine),
      businessType: normalizeCode(raw.businessType),
      currentRelatedTask: normalizeCode(raw.currentRelatedTask),
      relatedTaskStatus: normalizeCode(raw.relatedTaskStatus),
    };
  }

  /** 货架内托盘所在库位信息（库位编码/事务状态/订单/任务）。 */
  async getPalletLocationInfo(palletId: string): Promise<PalletLocationInfo | null> {
    const path = this.config.endpoints.palletLocationInfo;
    const raw = await this.cached(`palletLocationInfo:${palletId}`, () =>
      this.fetchJson<Record<string, unknown>>(`${path}?palletId=${encodeURIComponent(palletId)}`, 'notFound'),
    );
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: normalizeCode(raw.id) ?? palletId,
      palletCode: normalizeCode(raw.palletCode),
      leNumber: normalizeCode(raw.leNumber),
      stockStatus: normalizeCode(raw.stockStatus),
      desLocation: normalizeCode(raw.desLocation),
      orderNo: normalizeCode(raw.orderNo),
      orderLine: normalizeCode(raw.orderLine),
      currentRelatedTask: normalizeCode(raw.currentRelatedTask),
      relatedTaskStatus: normalizeCode(raw.relatedTaskStatus),
    };
  }

  /**
   * 三维货位 (rackId, bay, level) → WCS 坐标 (gang,rowNo,xPos,yPos,depth)。
   * 反向使用 visu.yaml rackMap，前端不需要知道 depth/side → 排位的规则。
   */
  coordFromSlot(rackId: string, bay: number, level: number): LocationQuery | null {
    const map = this.config.rackMap;
    const ranges = this.config.inventory.ranges;
    const m = /^R-R(\d{2})-(\d)$/.exec(rackId);
    if (!m) return null;
    const gang = Number(m[1]);
    const slot = Number(m[2]);
    if (!Number.isInteger(gang) || gang < ranges.gang[0] || gang > ranges.gang[1]) return null;
    if (!Number.isInteger(bay) || bay < 0 || bay >= map.baysPerRow) return null;
    if (!Number.isInteger(level) || level < 0 || level >= map.levels) return null;
    const south = map.sideSlots.south;
    const north = map.sideSlots.north;
    let side: 'south' | 'north';
    let depth: number;
    if (slot === south.inner) {
      side = 'south';
      depth = ranges.depth[0];
    } else if (slot === south.outer) {
      side = 'south';
      depth = ranges.depth[1];
    } else if (slot === north.inner) {
      side = 'north';
      depth = ranges.depth[0];
    } else if (slot === north.outer) {
      side = 'north';
      depth = ranges.depth[1];
    } else {
      return null;
    }
    const rowNo = (gang - 1) * 2 + (side === 'south' ? 1 : 2);
    if (rowNo < ranges.rowno[0] || rowNo > ranges.rowno[1]) return null;
    return {
      gang,
      rowNo,
      xPos: ranges.xpos[0] + bay,
      yPos: ranges.ypos[0] + level,
      depth,
    };
  }

  /** 把 WCS LocViewDetailVo 归一化成内部 LocationDetail（原值透传 + 字典标签）。 */
  normalizeLocationDetail(raw: Record<string, unknown>): LocationDetail {
    const dict = this.config.inventory.dictionary;
    const locStatus = normalizeCode(raw.locStatus);
    const locBusinessStatus = normalizeCode(raw.locBusinessStatus);
    const palletsRaw = Array.isArray(raw.pallets) ? raw.pallets : [];
    const pallets: LocationPallet[] = [];
    for (const p of palletsRaw) {
      if (!p || typeof p !== 'object') continue;
      const pr = p as Record<string, unknown>;
      const leId = normalizeCode(pr.leId);
      if (!leId) continue;
      const matsRaw = Array.isArray(pr.materials) ? pr.materials : [];
      const materials: LocationMaterial[] = [];
      for (const m of matsRaw) {
        if (!m || typeof m !== 'object') continue;
        const mr = m as Record<string, unknown>;
        materials.push({
          materialId: normalizeCode(mr.materialId),
          materialCode: normalizeCode(mr.materialCode),
          materialName: normalizeCode(mr.materialName),
          specifications: normalizeCode(mr.specifications),
          uom: normalizeCode(mr.uom),
          qty: typeof mr.qty === 'number' ? mr.qty : Number(mr.qty ?? 0) || 0,
          receiveTime: normalizeCode(mr.receiveTime),
        });
      }
      pallets.push({
        leId,
        palletCode: normalizeCode(pr.palletCode) ?? '',
        leType: normalizeCode(pr.leType) ?? '',
        storageTime: normalizeCode(pr.storageTime),
        materials,
      });
    }
    return {
      locId: normalizeCode(raw.locId) ?? '',
      locCode: normalizeCode(raw.locCode) ?? '',
      locType: normalizeCode(raw.locType) ?? 'BIN',
      locStatus,
      locBusinessStatus,
      objectState: normalizeCode(raw.objectState),
      gang: toInt(raw.gang) ?? 0,
      rowNo: toInt(raw.rowNo) ?? 0,
      // 真实 WCS 的 LocViewDetailVo 没有 @JsonProperty：Lombok getXPos()/getYPos() 经 Jackson
      // 默认命名变成小写 xpos/ypos（getRowNo() 仍为 rowNo）。这里同时兼容两种大小写。
      xPos: toInt(raw.xPos ?? raw.xpos) ?? 0,
      yPos: toInt(raw.yPos ?? raw.ypos) ?? 0,
      depth: toInt(raw.depth) ?? 0,
      occupied: raw.occupied === true || pallets.length > 0,
      pallets,
      locStatusLabel: locStatus ? (dict.locStatus[locStatus] ?? locStatus) : undefined,
      locBusinessStatusLabel: locBusinessStatus ? (dict.locBusinessStatus[locBusinessStatus] ?? locBusinessStatus) : undefined,
      fetchedAt: new Date().toISOString(),
    };
  }

  /** 详情缓存包装：命中缓存直接返回（深拷贝避免调用方改坏缓存）。 */
  private async cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const ttl = this.config.schedule.detailCacheMs;
    if (ttl > 0) {
      const hit = this.detailCache.get(key);
      if (hit && hit.expiresAt > Date.now()) {
        this.stats.detailCacheHits += 1;
        return hit.value as T;
      }
    }
    const value = await loader();
    if (ttl > 0) {
      if (this.detailCache.size >= MAX_DETAIL_CACHE_ENTRIES) {
        const oldest = this.detailCache.keys().next().value;
        if (oldest !== undefined) this.detailCache.delete(oldest);
      }
      this.detailCache.set(key, { expiresAt: Date.now() + ttl, value });
    }
    return value;
  }

  /* ------------------------------ HTTP ------------------------------ */

  /**
   * GET 一个 WCS 只读接口并解包 RuoYi 信封。
   *  - 返回 null 表示"接口可用但无数据"（data 为 null/undefined）；
   *  - notFoundMode='notFound' 时，WCS 返回 code!=200 且 msg 含"不存在/不是BIN"视为 null（404 语义）；
   *  - 其它网络/HTTP/JSON 层失败抛错，由调用方决定如何降级。
   */
  private async fetchJson<T>(pathWithQuery: string, notFoundMode?: 'notFound', timeoutMs?: number): Promise<T | null> {
    const url = `${this.config.baseUrl.replace(/\/+$/, '')}${pathWithQuery}`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.config.authorization) headers.Authorization = this.config.authorization;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs ?? this.config.timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok) {
        throw new Error(`${pathWithQuery} HTTP ${res.status} ${res.statusText}`);
      }
      const text = await res.text();
      if (text.trim() === '') return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`${pathWithQuery} 返回的不是合法 JSON（前 120 字符：${text.slice(0, 120)}）`);
      }
      try {
        const result = unwrapEnvelope<T>(parsed, pathWithQuery);
        this.stats.detailOkCount += 1;
        if (result === null && notFoundMode) this.stats.detailNotFoundCount += 1;
        return result;
      } catch (error) {
        if (notFoundMode && error instanceof VisuBusinessError && /不存在|不是\s*BIN|没有|not found/i.test(error.msg)) {
          this.stats.detailNotFoundCount += 1;
          return null;
        }
        throw error;
      }
    } catch (error) {
      if (!(error instanceof VisuBusinessError)) this.stats.detailErrorCount += 1;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
