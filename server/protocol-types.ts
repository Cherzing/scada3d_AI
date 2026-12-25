/** 从 protocol.ts 的 ServerMessage 派生的常用消息别名（不修改协议本身）。 */
import type { ServerMessage } from '../shared/protocol.js';

export type SnapshotMessage = Extract<ServerMessage, { type: 'snapshot' }>;
export type AlarmEventMessage = Extract<ServerMessage, { type: 'alarm' }>;
export type TelemetryMessage = Extract<ServerMessage, { type: 'telemetry' }>;
export type MetricsMessage = Extract<ServerMessage, { type: 'metrics' }>;
export type InventoryMessage = Extract<ServerMessage, { type: 'inventory' }>;
export type ConfigReloadedMessage = Extract<ServerMessage, { type: 'config.reloaded' }>;
export type DemoEventMessage = Extract<ServerMessage, { type: 'demo.event' }>;
export type ResyncRequiredMessage = Extract<ServerMessage, { type: 'resync.required' }>;
export type HelloMessage = Extract<ServerMessage, { type: 'hello' }>;
export type PongMessage = Extract<ServerMessage, { type: 'pong' }>;

/** 需要进入断线续传环形缓冲的“事实类”消息（高频可丢的 telemetry/metrics 不入缓冲）。 */
export type DurableMessage = AlarmEventMessage | ConfigReloadedMessage | DemoEventMessage | ResyncRequiredMessage;

export type DemoEventKind = DemoEventMessage['kind'];
