/**
 * nodes7（纯 JS，无官方类型）的最小类型声明，仅覆盖 gateway 用到的方法。
 * 对应 node_modules/nodes7/nodeS7.js（v0.3.18）：
 *   const conn = new nodes7();
 *   conn.initiateConnection({ host, port: 102, rack, slot, timeout }, (err?) => {...});
 *   conn.setTranslationCB((tag) => addressByTag[tag]);
 *   conn.addItems([tag...]);
 *   conn.readAllItems((anythingBad, values) => {...});
 *   conn.dropConnection(cb?);
 * 注意：实际 API 是 initiateConnection(options, cb)（README 示例），不是 init(callback)；
 * 成功时回调不带参数（err === undefined），失败时传入 Error/字符串。
 */
declare module 'nodes7' {
  interface Nodes7ConnectionOptions {
    host?: string;
    port?: number;
    rack?: number;
    slot?: number;
    timeout?: number;
    debug?: boolean;
    doNotOptimize?: boolean;
    localTSAP?: number;
    remoteTSAP?: number;
    connection_name?: string;
  }

  class NodeS7 {
    constructor(options?: Record<string, unknown>);
    initiateConnection(params: Nodes7ConnectionOptions, callback: (err?: unknown) => void): void;
    setTranslationCB(callback: (tag: string) => string | undefined): void;
    addItems(items: string | string[]): void;
    removeItems(items: string | string[]): void;
    readAllItems(callback: (anythingBad: boolean, values: Record<string, unknown>) => void): void;
    writeItems(items: string | string[], values: unknown, callback?: (anythingBad: boolean) => void): void;
    dropConnection(callback?: () => void): void;
  }

  export = NodeS7;
}
