/**
 * 边缘事件 HTTP 模拟器 —— 向“运行中的后端”发送模拟 S7 告警事件，验证 http 接入的幂等 / 乱序 / 重试语义。
 *
 *   npx tsx scripts/edge-sim.ts                                   # 默认 http://127.0.0.1:8787 + config 的 edgeToken
 *   npx tsx scripts/edge-sim.ts --url http://127.0.0.1:8787 --token <edgeToken>
 *   npx tsx scripts/edge-sim.ts --device UL03 --code 20 --keep-active
 *
 * 验证步骤（任一断言失败 → 退出码 1）：
 *   1. raised（x-edge-token）→ accepted=1, applied=1, emitted>=1
 *   2. 原样重发同一 eventId → duplicates=1, accepted=0, applied=0, emitted=0；实例唯一且 repeatCount 不变
 *   3. cleared → accepted=1, applied=1；重发同一 eventId → duplicates=1
 *   4. 乱序：cleared 之后到达一条 sourceTs 更早的 raised（新 eventId）→ ignored=1, applied=0（不会复活）
 *   5. 最终 active 查询无该设备告警（加 --keep-active 则保留，便于大屏演示）
 * 网络失败/5xx 时以“相同 eventId”自动重试（指数退避 300ms 起），验证服务端幂等；401/400 不重试。
 *
 * 说明：默认使用未登记设备 SIM-EDGE-01 / SIM-001（服务端兜底标签），避免与内置演练场景（UL03 等）冲突；
 * 若指定真实设备（如 --device UL03 --code 20），请确保后端 http 模式或该设备当前无其它活跃告警，
 * 否则同设备同码的 raised 会按状态机合并 repeatCount（属正常行为，本脚本的“repeatCount 不变”断言可能不成立）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadConfig } from '../server/config.js';

const HELP = `
边缘事件 HTTP 模拟器（验证 http 接入的幂等 / 乱序 / 重试）

用法：
  npx tsx scripts/edge-sim.ts [选项]

选项：
  --url, -u <url>       后端地址（默认 env EDGE_SIM_URL ?? pipeline.server.publicUrl ?? http://127.0.0.1:<port>）
  --token, -t <token>   x-edge-token（默认 env EDGE_TOKEN ?? config/pipeline.yaml 的 source.edgeToken）
  --device <id>         设备 id（默认 SIM-EDGE-01）
  --code <code>         告警码（默认 SIM-001）
  --keep-active         只做 raised + 重复 raised 验证，保留告警处于 active（用于大屏演示/人工确认）
  --help, -h            显示帮助

示例：
  npx tsx scripts/edge-sim.ts
  npx tsx scripts/edge-sim.ts --url http://127.0.0.1:8787 --token ha-edge-2026-7Qm4v9K2xT8pL3nR6wZ1sB5cD0fG8hJ2
  npx tsx scripts/edge-sim.ts --device UL03 --code 20 --keep-active
  EDGE_TOKEN=xxx npm run edge:sim -- --url http://127.0.0.1:8787
`;

type Json = Record<string, any>;

interface Envelope {
  code: number;
  msg: string;
  data: any;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class FatalHttpError extends Error {}

function isMain(): boolean {
  try {
    return path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function requestJson<T = any>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  let body: any = null;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body: body as T };
}

function check(checks: Array<{ name: string; ok: boolean; detail: string }>, name: string, ok: boolean, detail: string): boolean {
  checks.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name} — ${detail}`);
  return ok;
}

async function main(): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  try {
    const parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: false,
      strict: true,
      options: {
        url: { type: 'string', short: 'u' },
        token: { type: 'string', short: 't' },
        device: { type: 'string' },
        code: { type: 'string' },
        'keep-active': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    values = parsed.values as Record<string, string | boolean | undefined>;
  } catch (error) {
    console.error(`参数错误：${error instanceof Error ? error.message : String(error)}\n${HELP}`);
    return 2;
  }
  if (values.help === true) {
    console.log(HELP);
    return 0;
  }

  let cfg: ReturnType<typeof loadConfig> | null = null;
  try {
    cfg = loadConfig({ env: process.env });
  } catch {
    cfg = null;
  }
  const baseUrl = String(values.url ?? process.env.EDGE_SIM_URL ?? cfg?.pipeline.server.publicUrl ?? `http://127.0.0.1:${cfg?.pipeline.server.port ?? 8787}`).replace(/\/+$/, '');
  const token = String(values.token ?? process.env.EDGE_TOKEN ?? cfg?.pipeline.source.edgeToken ?? '');
  const deviceId = String(values.device ?? 'SIM-EDGE-01');
  const code = String(values.code ?? 'SIM-001');
  const keepActive = values['keep-active'] === true;

  console.log('==============================================================================');
  console.log('  边缘事件 HTTP 模拟器（scripts/edge-sim.ts）');
  console.log(`  后端: ${baseUrl}  设备: ${deviceId}  告警码: ${code}  模式: ${keepActive ? '保留 active' : '完整 raised→cleared→乱序 验证'}`);
  console.log('==============================================================================');
  if (!token) {
    console.error('缺少 edgeToken：请通过 --token 或 EDGE_TOKEN 提供');
    return 2;
  }

  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  // 0) 健康检查
  let health: Json;
  try {
    const res = await requestJson<Envelope>(`${baseUrl}/api/health`);
    if (res.status !== 200 || res.body?.code !== 200) throw new Error(`HTTP ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
    health = res.body.data;
  } catch (error) {
    console.error(`无法访问后端 ${baseUrl}/api/health：${error instanceof Error ? error.message : String(error)}`);
    console.error('请先启动后端：npx tsx server/index.ts');
    return 1;
  }
  console.log(`  后端在线：mode=${health.mode} configVersion=${health.configVersion} seq=${health.seq} uptime=${health.uptimeSeconds}s`);
  if (health.mode !== 'http') {
    console.log(`  ⚠ 后端 source.mode=${health.mode}（非 http）。/api/ingest/events 仍会接收事件；现场联调请把 config/pipeline.yaml 的 source.mode 改为 http 并重启/热重载。`);
  }

  const sendEvents = async (events: unknown[], label: string): Promise<{ data: any; attempts: number }> => {
    let lastError = '';
    let attempts = 0;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      attempts = attempt;
      try {
        const res = await requestJson<Envelope>(`${baseUrl}/api/ingest/events`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-edge-token': token },
          body: JSON.stringify({ events }),
        });
        if (res.status === 200 && res.body?.code === 200 && res.body.data) return { data: res.body.data, attempts };
        if (res.status === 401 || res.status === 403 || res.status === 400) {
          throw new FatalHttpError(`HTTP ${res.status}: ${res.body?.msg ?? JSON.stringify(res.body).slice(0, 160)}`);
        }
        lastError = `HTTP ${res.status}: ${res.body?.msg ?? JSON.stringify(res.body).slice(0, 160)}`;
      } catch (error) {
        if (error instanceof FatalHttpError) throw error;
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (attempt < 6) {
        const delay = 300 * 2 ** (attempt - 1);
        console.log(`  … ${label} 第 ${attempt} 次发送失败（${lastError}），${delay}ms 后用同一 eventId 重试`);
        await sleep(delay);
      }
    }
    throw new Error(`${label} 发送失败（已重试 6 次）：${lastError}`);
  };

  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const raisedEventId = `edge-sim-${runId}-raised`;
  const clearedEventId = `edge-sim-${runId}-cleared`;
  const staleEventId = `edge-sim-${runId}-stale`;
  const raisedTs = Date.now() - 1500;
  const clearedTs = Date.now() - 200;
  const edgeBase = Math.floor(Date.now() / 1000) % 1_000_000;
  const raisedEvent = { eventId: raisedEventId, deviceId, code, state: 'raised', source: 's7', sourceTs: raisedTs, edgeSeq: edgeBase + 1, value: 1 };
  const clearedEvent = { eventId: clearedEventId, deviceId, code, state: 'cleared', source: 's7', sourceTs: clearedTs, edgeSeq: edgeBase + 2, value: 0 };
  const staleEvent = { eventId: staleEventId, deviceId, code, state: 'raised', source: 's7', sourceTs: raisedTs, edgeSeq: edgeBase + 0, value: 1 };

  const activeForDevice = async (): Promise<Json[]> => {
    const res = await requestJson<Envelope>(`${baseUrl}/api/alarms?status=active&deviceId=${encodeURIComponent(deviceId)}&code=${encodeURIComponent(code)}&limit=50`);
    if (res.status !== 200 || res.body?.code !== 200) throw new Error(`查询 active 告警失败: HTTP ${res.status}`);
    return res.body.data as Json[];
  };

  let raisedAlarmId = '';
  try {
    // 0) 预检查：该设备同码是否已有活跃告警（会合并 repeatCount）
    const before = await activeForDevice();
    if (before.length > 0) {
      console.log(`  ⚠ 目标 ${deviceId}/${code} 当前已有 ${before.length} 条活跃告警（id=${before[0].id}）。本次 raised 将合并到该实例（repeatCount 递增属正常）；建议先清除或换设备/码。`);
    }

    // 1) raised
    console.log('\n[1] 发送 raised（x-edge-token）');
    const r1 = await sendEvents([raisedEvent], 'raised');
    const d1 = r1.data;
    check(checks, 'raised 被接受', d1.accepted === 1 && d1.applied === 1 && d1.rejected === 0 && d1.emitted >= 1, `attempts=${r1.attempts} accepted=${d1.accepted} applied=${d1.applied} emitted=${d1.emitted} duplicates=${d1.duplicates} rejected=${d1.rejected}`);

    // 2) 服务端状态：应恰好有 1 条该设备同码活跃告警，repeatCount 为 0（除非预检查已存在同码活跃）
    const active1 = await activeForDevice();
    const alarm1 = active1.find((a) => a.eventId === raisedEventId) ?? active1[0];
    raisedAlarmId = alarm1?.id ?? '';
    check(checks, '存在唯一活跃实例', active1.length === 1 && !!alarm1, `active=${active1.length} id=${raisedAlarmId} label=${alarm1?.label ?? '-'} deviceName=${alarm1?.deviceName ?? '-'} severity=${alarm1?.severity ?? '-'} source=${alarm1?.source ?? '-'}`);
    if (before.length === 0) {
      check(checks, '实例由本次 raised 创建且 repeatCount=0', alarm1?.eventId === raisedEventId && alarm1?.repeatCount === 0, `eventId=${alarm1?.eventId ?? '-'} repeatCount=${alarm1?.repeatCount ?? '-'}`);
    }

    // 3) 重复 raised（同 eventId）→ 幂等
    console.log('\n[2] 原样重发同一 raised（相同 eventId，模拟网关重试）');
    const r2 = await sendEvents([raisedEvent], 'duplicate raised');
    const d2 = r2.data;
    check(checks, '重复 raised 被幂等丢弃', d2.duplicates === 1 && d2.accepted === 0 && d2.applied === 0 && d2.emitted === 0, `duplicates=${d2.duplicates} accepted=${d2.accepted} applied=${d2.applied} emitted=${d2.emitted}`);
    const active2 = await activeForDevice();
    const alarm2 = active2.find((a) => a.id === raisedAlarmId);
    check(checks, '重复事件未改变实例 / 未增加 repeatCount', active2.length === active1.length && alarm2?.repeatCount === alarm1?.repeatCount && alarm2?.updatedAt === alarm1?.updatedAt, `active=${active2.length} repeatCount=${alarm2?.repeatCount} updatedAt=${alarm2?.updatedAt}`);

    if (keepActive) {
      console.log(`\n--keep-active：保留告警 ${raisedAlarmId} 为 active（device=${deviceId} code=${code}）。演示结束后可 POST /api/alarms/${raisedAlarmId}/clear 或再次运行不带 --keep-active 的脚本。`);
    } else {
      // 4) cleared
      console.log('\n[3] 发送 cleared；随后重发同一 cleared 验证幂等');
      const r3 = await sendEvents([clearedEvent], 'cleared');
      const d3 = r3.data;
      check(checks, 'cleared 被接受并生效', d3.accepted === 1 && d3.applied === 1 && d3.rejected === 0 && d3.emitted >= 1, `accepted=${d3.accepted} applied=${d3.applied} emitted=${d3.emitted}`);
      const r4 = await sendEvents([clearedEvent], 'duplicate cleared');
      const d4 = r4.data;
      check(checks, '重复 cleared 被幂等丢弃', d4.duplicates === 1 && d4.accepted === 0 && d4.applied === 0 && d4.emitted === 0, `duplicates=${d4.duplicates} accepted=${d4.accepted} applied=${d4.applied} emitted=${d4.emitted}`);
      const active3 = await activeForDevice();
      check(checks, 'cleared 后该设备同码无活跃告警', active3.length === 0, `active=${active3.length}`);

      // 5) 乱序：cleared 之后到达的旧 raised（新 eventId、sourceTs 早于 cleared）→ 不得复活
      console.log('\n[4] 乱序：发送 sourceTs 早于 cleared 的迟到 raised（新 eventId）');
      const r5 = await sendEvents([staleEvent], 'stale raised');
      const d5 = r5.data;
      check(checks, '迟到 raised 被乱序判定忽略', d5.accepted === 1 && d5.ignored === 1 && d5.applied === 0 && d5.emitted === 0, `accepted=${d5.accepted} ignored=${d5.ignored} applied=${d5.applied} emitted=${d5.emitted}`);
      const active4 = await activeForDevice();
      check(checks, '迟到 raised 未复活告警', active4.length === 0, `active=${active4.length}`);
    }

    // 6) 链路统计
    const stateRes = await requestJson<Envelope>(`${baseUrl}/api/state`);
    if (stateRes.status === 200 && stateRes.body?.code === 200) {
      const link = stateRes.body.data.metrics.link;
      console.log(`\n[链路统计] seq=${stateRes.body.data.seq} duplicatesDropped=${link.duplicatesDropped} outOfOrderHandled=${link.outOfOrderHandled} eventsPerMinute=${link.eventsPerMinute} lastEventAt=${link.lastEventAt}`);
    }
  } catch (error) {
    console.error(`\n发送/校验失败：${error instanceof Error ? error.message : String(error)}`);
    checks.push({ name: '脚本执行', ok: false, detail: error instanceof Error ? error.message : String(error) });
  }

  const failed = checks.filter((c) => !c.ok);
  console.log('\n==============================================================================');
  console.log(`  结果：${checks.length - failed.length}/${checks.length} 项通过${failed.length > 0 ? `，${failed.length} 项失败` : ' ✓'}`);
  for (const f of failed) console.log(`  ✗ ${f.name} — ${f.detail}`);
  if (failed.length > 0 && raisedAlarmId && !keepActive) {
    console.log(`  提示：如告警残留，可执行 POST /api/alarms/${raisedAlarmId}/clear 复位。`);
  }
  console.log('==============================================================================');
  return failed.length === 0 ? 0 : 1;
}

if (isMain()) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error('edge-sim 异常：', error);
      process.exitCode = 1;
    });
}
