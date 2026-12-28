/**
 * S7 整块采集 —— 字段布局与纯解码器（零 IO、零第三方依赖）。
 *
 * 现场事实来源（2026-12-26 用户确认 + 原始点表/截图）：
 *  - 堆垛机 12 台（UL01–UL12）各自一台独立 S7-1200 PLC，DB1000 每台 238 字节；
 *    布局以 TIA 截图《堆垛机信息.png》为准（UL01.xlsx 的 offset 与截图一致，
 *    仅缺 exceptionTime 行、且 offset 0 叫 deviceName；这里解码为 plcName 并补 deviceName 别名）。
 *  - 输送机 3 台 PLC：CP32（PL32）13 台 / CP33（PL33）11 台 / CP34（PL34）12 台，共 36 台，
 *    DB7000 每台 64 字节（设备起始 offset = 64 × 序号）。字段以《输送机字段参考.png》为准：
 *    Location = 是否有托盘、commStatus 0x7004 = 已连接、abnormalTime 发生时间、abnormalDesc 异常描述。
 *
 * 明确未知（不得臆造）：
 *  - 输送机 deviceMode / deviceStatus / motorDriver 的数值字典未提供 → 只透传原始数值；
 *  - 输送机 abnormalCode 故障码表未提供 → 只透传原始数值（告警侧用 CONV-<raw> 兜底码）；
 *  - abnormalDesc 是 int 语义码（如 1/2 各代表一种含义）→ 只透传原值。
 *  - 堆垛机字典见下方 STACKER_*（来自旧 WCS srmFormat / 故障码映射表）。
 *
 * S7 String 头 2 字节：byte0 = 最大字符数，byte1 = 实际字符数；字符为单字节（ASCII/GBK 按字节透传）。
 * S7 WString 头 4 字节：max(uint16 BE) + actual(uint16 BE)，随后 UTF-16BE 字符。
 * DTL 12 字节：year(uint16) month day weekday hour minute second，ms 为 uint32（低 3 位保留）。
 * 多字节整数均为大端。
 */

export type S7FieldType = 'string' | 'wstring' | 'bool' | 'int16' | 'uint16' | 'int32' | 'dtl';

export interface S7Field {
  key: string;
  offset: number;
  type: S7FieldType;
  /** string/wstring 的最大字符数（含 S7 头之外） */
  length?: number;
  /** bool 的位号（0..7），默认 0 */
  bit?: number;
  /** 展示用中文名 */
  label?: string;
}

/** 堆垛机 DB1000 单台块长（238 字节）。 */
export const STACKER_BLOCK_BYTES = 238;
/** 输送机 DB7000 单台块长（64 字节）。 */
export const CONVEYOR_BLOCK_BYTES = 64;
/** commStatus 在线值：16#7004 = 28676（WCS VisuDeviceStateServiceImpl 同口径）。 */
export const COMM_STATUS_ONLINE = 0x7004;

/* -------------------------------------------------------------------------- */
/*                                  堆垛机                                     */
/* -------------------------------------------------------------------------- */

export const STACKER_FIELDS: readonly S7Field[] = [
  { key: 'plcName', offset: 0, type: 'string', length: 4, label: 'PLC编号' },
  { key: 'deviceMode', offset: 6, type: 'int32', label: '设备模式' },
  { key: 'deviceStatus', offset: 10, type: 'int32', label: '设备状态' },
  { key: 'xPos', offset: 14, type: 'int32', label: '机体位置(X)' },
  { key: 'yPos', offset: 18, type: 'int32', label: '机体位置(Y)' },
  { key: 'zLongPosFront', offset: 22, type: 'int32', label: '长前工位位置(Z)' },
  { key: 'zShortPosFront', offset: 26, type: 'int32', label: '短前工位位置(Z)' },
  { key: 'zLongPosBack', offset: 30, type: 'int32', label: '长后工位位置(Z)' },
  { key: 'zShortPosBack', offset: 34, type: 'int32', label: '短后工位位置(Z)' },
  { key: 'commStatus', offset: 38, type: 'uint16', label: '通讯状态' },
  { key: 'containerCodeFront', offset: 40, type: 'string', length: 22, label: '前工位容器码' },
  { key: 'startPosFront', offset: 64, type: 'string', length: 14, label: '前工位取货地址' },
  { key: 'targetPosFront', offset: 80, type: 'string', length: 14, label: '前工位放货地址' },
  { key: 'containerCodeBack', offset: 96, type: 'string', length: 22, label: '后工位容器码' },
  { key: 'startPosBack', offset: 120, type: 'string', length: 14, label: '后工位取货地址' },
  { key: 'targetPosBack', offset: 136, type: 'string', length: 14, label: '后工位放货地址' },
  { key: 'taskStart', offset: 152, type: 'bool', bit: 0, label: '任务开始' },
  { key: 'taskFinish', offset: 152, type: 'bool', bit: 1, label: '任务结束' },
  { key: 'currStep', offset: 154, type: 'int32', label: '当前步' },
  { key: 'currActionFront', offset: 158, type: 'int32', label: '前工位当前动作' },
  { key: 'currActionBack', offset: 162, type: 'int32', label: '后工位当前动作' },
  { key: 'isException', offset: 166, type: 'bool', bit: 0, label: '是否异常' },
  { key: 'exceptionTime', offset: 168, type: 'dtl', label: '异常发生时间' },
  { key: 'exceptionCode', offset: 180, type: 'int32', label: '异常代码' },
  { key: 'exceptionDesc', offset: 184, type: 'wstring', length: 20, label: '异常描述' },
  { key: 'forkLongStatusFront', offset: 228, type: 'int16', label: '前工位长货叉状态' },
  { key: 'forkShortStatusFront', offset: 230, type: 'int16', label: '前工位短货叉状态' },
  { key: 'forkLongStatusBack', offset: 232, type: 'int16', label: '后工位长货叉状态' },
  { key: 'forkShortStatusBack', offset: 234, type: 'int16', label: '后工位短货叉状态' },
  { key: 'platformHasGoodsFront', offset: 236, type: 'bool', bit: 0, label: '前工位载台有货' },
  { key: 'platformHasGoodsBack', offset: 236, type: 'bool', bit: 1, label: '后工位载台有货' },
] as const;

/* -------------------------------------------------------------------------- */
/*                                  输送机                                     */
/* -------------------------------------------------------------------------- */

export const CONVEYOR_FIELDS: readonly S7Field[] = [
  { key: 'plcName', offset: 0, type: 'string', length: 4, label: 'PLC名称' },
  { key: 'deviceName', offset: 6, type: 'string', length: 6, label: '设备名称' },
  { key: 'deviceMode', offset: 14, type: 'int16', label: '设备模式' },
  { key: 'deviceStatus', offset: 16, type: 'int16', label: '设备状态' },
  { key: 'motorDriver', offset: 18, type: 'int16', label: '马达驱动' },
  { key: 'commStatus', offset: 20, type: 'uint16', label: '通讯状态' },
  { key: 'location', offset: 22, type: 'bool', bit: 0, label: '是否有托盘' },
  { key: 'containerNo', offset: 24, type: 'string', length: 10, label: '容器码' },
  { key: 'isAbnormal', offset: 36, type: 'bool', bit: 0, label: '是否异常' },
  { key: 'abnormalTime', offset: 38, type: 'string', length: 20, label: '异常发生时间' },
  { key: 'abnormalCode', offset: 60, type: 'int16', label: '异常代码' },
  { key: 'abnormalDesc', offset: 62, type: 'int16', label: '异常描述' },
] as const;

/* -------------------------------------------------------------------------- */
/*                              字典（仅堆垛机）                               */
/* -------------------------------------------------------------------------- */

/** 设备模式：6 在线自动、3 离线自动、9 离线手动，其他=未启动（TIA 注释 / 旧 srmFormat）。 */
export const STACKER_DEVICE_MODE_LABEL: Readonly<Record<number, string>> = {
  6: '在线自动模式',
  3: '离线自动模式',
  9: '离线手动模式',
};

/** 设备状态：0 不具备接货条件、1 空闲、2 忙碌、3 故障执行中止（TIA 注释）。 */
export const STACKER_DEVICE_STATUS_LABEL: Readonly<Record<number, string>> = {
  0: '不具备接货条件',
  1: '空闲（准备好接任务）',
  2: '忙碌（正在执行任务）',
  3: '故障（执行中止）',
};

/** 当前步：1 工位1取、2 工位2取、3 工位1放、4 工位2放、5 工位12同取、6 工位12同放。 */
export const STACKER_STEP_LABEL: Readonly<Record<number, string>> = {
  1: '工位1取',
  2: '工位2取',
  3: '工位1放',
  4: '工位2放',
  5: '工位12同取',
  6: '工位12同放',
};

/** 工位当前动作（旧 srmFormat 1–12；未知值显示原值）。 */
export const STACKER_ACTION_LABEL: Readonly<Record<number, string>> = {
  1: '取货循环',
  2: '取货定位中',
  3: '取货定位完成',
  4: '取货出叉中',
  5: '取货出叉完成',
  6: '取货低高切换中',
  7: '取货低高切换完成',
  8: '取货收叉中',
  9: '取货收叉完成',
  10: '取货完成',
  11: '放货循环',
  12: '放货定位中',
};

/** 工位货叉状态：1 中、2 左、3 右。 */
export const FORK_STATUS_LABEL: Readonly<Record<number, string>> = {
  1: '中',
  2: '左',
  3: '右',
};

/** 输送机侧字典未提供：明确返回 undefined，调用方只显示原值。 */
export function conveyorModeLabel(_value: number | undefined): string | undefined {
  return undefined;
}
export function conveyorStatusLabel(_value: number | undefined): string | undefined {
  return undefined;
}
export function conveyorMotorLabel(_value: number | undefined): string | undefined {
  return undefined;
}

export function labelOf(dict: Readonly<Record<number, string>>, value: number | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return dict[value];
}

/* -------------------------------------------------------------------------- */
/*                                布局自检                                     */
/* -------------------------------------------------------------------------- */

/** 字段在块内占用的字节数（bool 按位不算整字节，但字节仍需在块内）。 */
export function fieldByteLength(field: S7Field): number {
  switch (field.type) {
    case 'string':
      return 2 + (field.length ?? 0);
    case 'wstring':
      return 4 + (field.length ?? 0) * 2;
    case 'bool':
      return 1;
    case 'int16':
    case 'uint16':
      return 2;
    case 'int32':
      return 4;
    case 'dtl':
      return 12;
    default:
      return 0;
  }
}

/**
 * 校验字段表：重复 key、越界、字节区间重叠（bool 同字节不同位允许）。
 * 返回问题列表；空数组表示通过。
 */
export function validateFieldLayout(fields: readonly S7Field[], blockBytes: number): string[] {
  const issues: string[] = [];
  const keys = new Set<string>();
  const bytes = new Array<number>(blockBytes).fill(-1); // -1 空闲；>=0 已占用字段下标
  fields.forEach((field, index) => {
    if (keys.has(field.key)) issues.push(`字段 key 重复: ${field.key}`);
    keys.add(field.key);
    if (!Number.isInteger(field.offset) || field.offset < 0) {
      issues.push(`字段 ${field.key} offset 非法: ${field.offset}`);
      return;
    }
    if (field.type === 'bool') {
      const bit = field.bit ?? 0;
      if (!Number.isInteger(bit) || bit < 0 || bit > 7) issues.push(`字段 ${field.key} bit 非法: ${bit}`);
      if (field.offset >= blockBytes) issues.push(`字段 ${field.key} 越界: offset ${field.offset} >= 块长 ${blockBytes}`);
      return;
    }
    if (field.type === 'string' || field.type === 'wstring') {
      if (field.length === undefined || field.length <= 0) issues.push(`字段 ${field.key} 缺少 length`);
    }
    const len = fieldByteLength(field);
    if (len <= 0) {
      issues.push(`字段 ${field.key} 长度非法`);
      return;
    }
    if (field.offset + len > blockBytes) {
      issues.push(`字段 ${field.key} 越界: [${field.offset}, ${field.offset + len}) 超过块长 ${blockBytes}`);
      return;
    }
    for (let i = field.offset; i < field.offset + len; i += 1) {
      if (bytes[i] !== -1 && bytes[i] !== index) {
        issues.push(`字段 ${field.key} 与 ${fields[bytes[i]!]!.key} 字节重叠: offset ${i}`);
        break;
      }
      bytes[i] = index;
    }
  });
  return issues;
}

/* -------------------------------------------------------------------------- */
/*                                  解码器                                     */
/* -------------------------------------------------------------------------- */

function ensureRange(buf: Uint8Array, offset: number, length: number, what: string): void {
  if (!Number.isInteger(offset) || offset < 0 || offset + length > buf.length) {
    throw new RangeError(`${what} 越界: offset=${offset} length=${length} buf=${buf.length}`);
  }
}

/** S7 String：byte0 最大长度、byte1 实际长度，随后单字节字符（按 latin1/ASCII 透传，去掉尾部 NUL）。 */
export function decodeS7String(buf: Uint8Array, offset: number, maxChars: number): string {
  ensureRange(buf, offset, 2 + maxChars, 'S7 String');
  const declaredMax = buf[offset]!;
  const actual = Math.min(buf[offset + 1]!, maxChars, declaredMax);
  let out = '';
  for (let i = 0; i < actual; i += 1) {
    const c = buf[offset + 2 + i]!;
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
}

/**
 * 裁剪 S7 String 尾部填充字符（现场 PLC 用 '.' / 空格补齐到固定长度）。
 *
 * 容器码 / 取放货地址等业务值本身不含尾部点，但 PLC 的 actual 长度常把补齐字符算进去，
 * 不裁剪会让原始字段面板与悬停提示出现 `6115017255........` 这类假省略号。
 * 只裁尾部，不改变中间字符；`abnormalTime`、`exceptionDesc` 等字段不经过本函数。
 */
export function trimS7StringPadding(value: string): string {
  return value.replace(/[.\s]+$/u, '');
}

/** S7 WString：max(uint16 BE) + actual(uint16 BE) + UTF-16BE 字符。 */
export function decodeS7WString(buf: Uint8Array, offset: number, maxChars: number): string {
  ensureRange(buf, offset, 4 + maxChars * 2, 'S7 WString');
  const declaredMax = (buf[offset]! << 8) | buf[offset + 1]!;
  const actual = Math.min((buf[offset + 2]! << 8) | buf[offset + 3]!, maxChars, declaredMax);
  let out = '';
  for (let i = 0; i < actual; i += 1) {
    const code = (buf[offset + 4 + i * 2]! << 8) | buf[offset + 4 + i * 2 + 1]!;
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

/**
 * 堆垛机 `exceptionDesc`（offset 184，占 44 字节）的防御性解码。
 *
 * 同一位置在 TIA 里可能是两种字段定义（字节数相同，后续 offset 228 起的字段不受影响）：
 *  - `WString[20]`：4B 头（max=20、actual≤20）+ UTF-16BE 字符（原字段表定义，中文可正常解）；
 *  - `String[42]`：2B 头（max≤42、actual≤max）+ 单字节 ASCII 字符（现场实读 DB1000 的格式，
 *    内容为英文标识串；若按 WString 读，每两个 ASCII 字节会被拼成一个码点，显示为乱码）。
 *
 * 嗅探规则：前 2 字节按大端读为 20 且后 2 字节为 ≤20 的实际长度 → 认定为 WString[20]；
 * 否则按 S7 String[42] 解（合法的 String[42] 头是 [max][actual]，max 不会让前 2 字节恰好等于 0x0014）。
 */
export function decodeStackerExceptionDesc(buf: Uint8Array, offset = 184): string {
  ensureRange(buf, offset, 44, 'exceptionDesc');
  const declaredWMax = (buf[offset]! << 8) | buf[offset + 1]!;
  const actualWLength = (buf[offset + 2]! << 8) | buf[offset + 3]!;
  if (declaredWMax === 20 && actualWLength <= 20) {
    return decodeS7WString(buf, offset, 20);
  }
  return decodeS7String(buf, offset, 42);
}

/**
 * DTL 12 字节 → `YYYY-MM-DD HH:mm:ss.SSS`（PLC 本地时间，不做时区换算）。
 * 全 0 / 非法日期（月 0、日 0 等）返回空串。
 */
export function decodeDtl(buf: Uint8Array, offset: number): string {
  ensureRange(buf, offset, 12, 'DTL');
  const year = (buf[offset]! << 8) | buf[offset + 1]!;
  const month = buf[offset + 2]!;
  const day = buf[offset + 3]!;
  const hour = buf[offset + 5]!;
  const minute = buf[offset + 6]!;
  const second = buf[offset + 7]!;
  const ms = ((buf[offset + 8]! << 24) | (buf[offset + 9]! << 16) | (buf[offset + 10]! << 8) | buf[offset + 11]!) >>> 0;
  if (year === 0 && month === 0 && day === 0) return '';
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return '';
  const p2 = (n: number) => String(n).padStart(2, '0');
  const p3 = (n: number) => String(n).padStart(3, '0');
  return `${String(year).padStart(4, '0')}-${p2(month)}-${p2(day)} ${p2(hour)}:${p2(minute)}:${p2(second)}.${p3(ms % 1000)}`;
}

function readInt16(buf: Uint8Array, offset: number): number {
  ensureRange(buf, offset, 2, 'Int16');
  const v = (buf[offset]! << 8) | buf[offset + 1]!;
  return v & 0x8000 ? v - 0x10000 : v;
}

function readUInt16(buf: Uint8Array, offset: number): number {
  ensureRange(buf, offset, 2, 'UInt16');
  return (buf[offset]! << 8) | buf[offset + 1]!;
}

function readInt32(buf: Uint8Array, offset: number): number {
  ensureRange(buf, offset, 4, 'Int32');
  return ((buf[offset]! << 24) | (buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!) | 0;
}

function readBool(buf: Uint8Array, offset: number, bit: number): boolean {
  ensureRange(buf, offset, 1, 'Bool');
  return ((buf[offset]! >> bit) & 1) === 1;
}

/** 按字段表解一台设备（从 buf 的 baseOffset 开始）。 */
export function decodeDeviceBlock(fields: readonly S7Field[], buf: Uint8Array, baseOffset = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const at = baseOffset + field.offset;
    switch (field.type) {
      case 'string':
        out[field.key] = decodeS7String(buf, at, field.length ?? 0);
        break;
      case 'wstring':
        out[field.key] = decodeS7WString(buf, at, field.length ?? 0);
        break;
      case 'bool':
        out[field.key] = readBool(buf, at, field.bit ?? 0);
        break;
      case 'int16':
        out[field.key] = readInt16(buf, at);
        break;
      case 'uint16':
        out[field.key] = readUInt16(buf, at);
        break;
      case 'int32':
        out[field.key] = readInt32(buf, at);
        break;
      case 'dtl':
        out[field.key] = decodeDtl(buf, at);
        break;
    }
  }
  return out;
}

export interface DecodedConveyorBlock {
  plcName: string;
  deviceName: string;
  deviceMode: number;
  deviceStatus: number;
  motorDriver: number;
  commStatus: number;
  location: boolean;
  containerNo: string;
  isAbnormal: boolean;
  abnormalTime: string;
  abnormalCode: number;
  abnormalDesc: number;
  online: boolean;
}

/** 解一台输送机（64 字节，baseOffset = 64 × 序号）。 */
export function decodeConveyorDevice(buf: Uint8Array, baseOffset: number): DecodedConveyorBlock {
  const raw = decodeDeviceBlock(CONVEYOR_FIELDS, buf, baseOffset) as Omit<DecodedConveyorBlock, 'online'>;
  return {
    ...raw,
    containerNo: trimS7StringPadding(raw.containerNo),
    online: raw.commStatus === COMM_STATUS_ONLINE,
  };
}

export interface DecodedStackerBlock {
  plcName: string;
  /** 与 plcName 同值（UL01.xlsx 叫 deviceName；TIA 截图叫 plcName） */
  deviceName: string;
  deviceMode: number;
  deviceStatus: number;
  xPos: number;
  yPos: number;
  zLongPosFront: number;
  zShortPosFront: number;
  zLongPosBack: number;
  zShortPosBack: number;
  commStatus: number;
  containerCodeFront: string;
  startPosFront: string;
  targetPosFront: string;
  containerCodeBack: string;
  startPosBack: string;
  targetPosBack: string;
  taskStart: boolean;
  taskFinish: boolean;
  currStep: number;
  currActionFront: number;
  currActionBack: number;
  isException: boolean;
  exceptionTime: string;
  exceptionCode: number;
  exceptionDesc: string;
  forkLongStatusFront: number;
  forkShortStatusFront: number;
  forkLongStatusBack: number;
  forkShortStatusBack: number;
  platformHasGoodsFront: boolean;
  platformHasGoodsBack: boolean;
  online: boolean;
}

/** 解一台堆垛机（DB1000，238 字节）。 */
export function decodeStackerDevice(buf: Uint8Array, baseOffset = 0): DecodedStackerBlock {
  const raw = decodeDeviceBlock(STACKER_FIELDS, buf, baseOffset) as Omit<DecodedStackerBlock, 'deviceName' | 'online'>;
  const descField = STACKER_FIELDS.find((f) => f.key === 'exceptionDesc')!;
  return {
    ...raw,
    containerCodeFront: trimS7StringPadding(raw.containerCodeFront),
    startPosFront: trimS7StringPadding(raw.startPosFront),
    targetPosFront: trimS7StringPadding(raw.targetPosFront),
    containerCodeBack: trimS7StringPadding(raw.containerCodeBack),
    startPosBack: trimS7StringPadding(raw.startPosBack),
    targetPosBack: trimS7StringPadding(raw.targetPosBack),
    exceptionDesc: decodeStackerExceptionDesc(buf, baseOffset + descField.offset),
    deviceName: raw.plcName,
    online: raw.commStatus === COMM_STATUS_ONLINE,
  };
}

export function isCommOnline(commStatus: number | undefined): boolean {
  return commStatus === COMM_STATUS_ONLINE;
}

/**
 * 输送机“运行中”的推导规则 —— 现场字典未提供，当前版本【不启用】。
 *
 * 现场截图出现过 deviceMode=2 / deviceStatus=2 / motorDriver=1 同时 isAbnormal=TRUE 的组合，
 * 且 WCS 对输送机 deviceStatus/motorDriver 只做原值透传，没有可引用的枚举。
 * 在电控给出“哪个值代表运行”之前，代码不猜测：3D 输送线只按【楼层告警】做整线红色提示，
 * 不做基于运行态的链轮动画；面板只展示原始字段。
 *
 * 该函数保留为纯函数占位：将来字典确认后，把规则改在这里即可（调用方不变）。
 */
export function deriveConveyorRunning(input: { online: boolean; isAbnormal: boolean; motorDriver?: number; deviceStatus?: number }): boolean | undefined {
  void input;
  return undefined;
}
