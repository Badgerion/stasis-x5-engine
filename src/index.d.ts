export interface StasisEngine {
  eval(code: string): unknown;
  tick(): unknown;
  snapshot(options?: { full?: boolean; rebase?: boolean }): Buffer;
  snapshotFull(options?: { kind?: string; rebasedFrom?: string }): Buffer;
  snapshotIncremental(base: Buffer | Buffer[]): Buffer;
  dirtyPages(): { dirtyCount: number; totalPages: number; against: string };
  memoryImage(): Buffer;
  restore(bytes: Buffer | Buffer[], options?: RestoreOptions): Promise<StasisEngine>;
  dispose(): void;
  lastFreezeStats: null | { kind: string; bytes: number; dirtyPageCount: number | null; totalPages: number; freezeMs: number };
}
export interface EngineOptions {
  host?: Record<string, (...args: unknown[]) => unknown>;
  clock?: () => number;
  base?: Buffer | null;
  pool?: StasisPool | false;
  wasmBytes?: Buffer | Uint8Array;
  wasmPath?: string;
}
export type RestoreOptions = EngineOptions & { base?: Buffer | null };
export declare function createEngine(options?: EngineOptions): Promise<StasisEngine>;
export declare function restoreEngine(bytes: Buffer | Buffer[], options?: RestoreOptions): Promise<StasisEngine>;
export declare function createBaseImage(options?: EngineOptions): Promise<Buffer>;
export declare function baseImageInfo(bytes: Buffer): Record<string, unknown>;
export declare function compactChain(bytes: Buffer | Buffer[], options?: { host?: EngineOptions['host'] }): Buffer;
export declare class StasisPool {
  constructor(options?: { size?: number });
  stats(): Record<string, number>;
  fork(base: Buffer, options?: EngineOptions): Promise<StasisEngine>;
  warmup(count?: number, options?: EngineOptions): Promise<void>;
  dispose(): void;
}
export declare function createPool(options?: { size?: number }): StasisPool;
export declare function setDefaultPool(pool: StasisPool | null): void;
export declare function getDefaultPool(): StasisPool | null;
export declare class StasisSnapshotError extends Error { code: string; }
export declare function decodeSnapshot(bytes: Buffer): { header: Record<string, unknown>; image: Buffer };
export declare function decodeHeader(bytes: Buffer): Record<string, unknown>;
export declare function materializeSnapshot(bytes: Buffer | Buffer[]): { header: Record<string, unknown>; memory: Buffer };
export declare function hostTableHash(host?: EngineOptions['host']): string;
export declare function hostTableDescription(host?: EngineOptions['host']): Record<string, unknown>;
export declare const HOST_TABLE_VERSION: number;
export declare const BASE_VERSION: number;
export declare const ENGINE_ABI: string;
export declare const FORMAT_VERSION: number;
export declare const MAX_CHAIN_DEPTH: number;
export declare const PAGE_SIZE: number;
export declare const REBASE_DIRTY_FRACTION: number;
export declare const REBASE_PAYLOAD_FRACTION: number;
