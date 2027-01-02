export type NativeViewport = { width: number; height: number };
export type NativeLayoutProvider = (tree: unknown, viewport?: NativeViewport, extras?: {stylesheets?: Record<string,string>;nativeTransferred?: boolean;compactStyles?: boolean}) => Record<string,unknown>;
export declare const nativeLayout: NativeLayoutProvider;
export interface StasisEngine {
  readonly poisoned: boolean;
  loadNativeDocument(html: string, options?: {viewport?: NativeViewport; stylesheets?: Record<string,string>}): unknown;
  eval(code: string): unknown;
  /** Trusted embedding operation; frame IDs are reported by __stasisFrameIds(). */
  evalFrame(id:number, code:string):unknown;
  tick(): unknown;
  registerModules(sources: Record<string, string>, base?: string): unknown;
  runScripts(entries: ScriptEntry[], documentUrl?: string): unknown;
  configureNetwork(policy: NetworkPolicy): void;
  drainNetwork(policy: NetworkPolicy): { requests: NetworkRequest[]; cancellations: {sequence:number;operationId:string}[] };
  pendingNetwork(): {sequence:number;state:'queued'|'leased'}[];
  completeNetwork(policy: NetworkPolicy, sequence: number, response: NetworkResponse | NetworkFailure): boolean;
  completeLargeBinaryNetwork(policy: NetworkPolicy, sequence: number, response: NetworkResponse & {body:Uint8Array}): boolean;
  configureWebSocket(policy: WebSocketPolicy): void;
  drainWebSocket(policy: WebSocketPolicy): WebSocketOperation[];
  pendingWebSocket(policy: WebSocketPolicy): WebSocketPending;
  acknowledgeWebSocket(policy: WebSocketPolicy, operationId:number): boolean;
  deliverWebSocket(policy: WebSocketPolicy, socketId:number,event:WebSocketTransportEvent):boolean;
  interruptWebSocket(policy:WebSocketPolicy,socketId:number):boolean;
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
  /** Explicit experimental software WebGL2 in main and dedicated worker realms; restore must select same variant. */
  experimentalSoftwareWebGL2?: boolean;
  /** Bounded diagnostic trace for opted-in experimental graphics; changes the guest fingerprint. */
  experimentalSoftwareWebGL2Trace?: boolean;
  host?: Record<string, (...args: unknown[]) => unknown>;
  clock?: () => number;
  base?: Buffer | null;
  pool?: StasisPool | false;
  /** Trusted, page-aligned per-instance nested Wasm ceiling (16–64 MiB).
   * Default 16 MiB. Restore must match the image policy; total reservation remains 64 MiB. */
  nestedWasmMemoryBytes?: number;
  /** Explicit bounded 32 MiB nested-module profile. Requires at least 512 MiB outer memory; restore must reauthorize. */
  experimentalLargeNestedWasm?: boolean;
  /** Separately opt in to validated legacy-EH Module compilation (execution not admitted in staging). */
  experimentalLegacyNestedWasm?: boolean;
  /** Separately admit experimental legacy-EH execution in the bounded WABT engine. */
  experimentalLegacyNestedWasmExecution?: boolean;
  /** Hard outer Wasm linear-memory ceiling (page-aligned 16 MiB to 2 GiB).
   * Default 2 GiB; choose a lower bound for deployed sessions. */
  maxGuestMemoryBytes?: number;
  wasmBytes?: Buffer | Uint8Array;
  wasmPath?: string;
  layoutProvider?: NativeLayoutProvider;
}
export type RestoreOptions = EngineOptions & { base?: Buffer | null };
export declare function createEngine(options?: EngineOptions): Promise<StasisEngine>;
export declare function restoreEngine(bytes: Buffer | Buffer[], options?: RestoreOptions): Promise<StasisEngine>;
export declare function createBaseImage(options?: EngineOptions): Promise<Buffer>;
export declare function baseImageInfo(bytes: Buffer): Record<string, unknown>;
export declare function compactChain(bytes: Buffer | Buffer[], options?: { host?: EngineOptions['host'] }): Buffer;
export type PoolOptions = {
  size?: number;
  host?: EngineOptions['host'];
  clock?: EngineOptions['clock'];
  base?: Buffer | null;
  idleTimeoutMs?: number;
  /** Retained-pool byte budget, not an admission limit on active cold engines. */
  maxMemoryBytes?: number | null;
  memoryBytes?: number;
};
export declare class StasisPool {
  constructor(options?: PoolOptions);
  stats(): { size: number; idle: number; checkedOut: number; totalInstances: number; estimatedMemoryBytes: number; memoryBytesPerInstance: number; maxMemoryBytes: number | null; [key: string]: unknown };
  fork(options?: Buffer | EngineOptions): Promise<StasisEngine>;
  createEngine(options?: EngineOptions): Promise<StasisEngine>;
  restore(bytes: Buffer | Buffer[], options?: RestoreOptions): Promise<StasisEngine>;
  warmup(count?: number, options?: EngineOptions): Promise<ReturnType<StasisPool['stats']>>;
  dispose(): void;
}
export declare function createPool(options?: PoolOptions): StasisPool;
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

export interface NetworkRequest {
  sequence: number; operationId: string; url: string; method: string;
  headers: [string,string][]; body: Uint8Array | null;
  credentials: string; mode: string; redirect: string; origin: string; crossOrigin: boolean;
  worker?: {id:number;url:string};
}
export interface NetworkResponse {
  status: number; statusText: string; headers: [string,string][];
  body: Uint8Array | number[]; url: string; redirected: boolean;
}
export type NetworkFailure = 'denied' | 'transport-error' | 'interrupted' | 'timeout' | 'invalid-response';
export declare class NetworkPolicy {
  constructor(documentUrl: string, durableTabScope: string);
  readonly documentUrl: string;
  readonly scope: string;
  allowMutations(allowed?: boolean): this;
  readonly workerNetworkEnabled: boolean;
  allowWorkerNetwork(allowed?: boolean): this;
  allowCorsOrigin(origin: string): this;
  allowLargeBinaryResource(url:string,length:number,sha256:string): this;
  operationId(sequence: number): string;
  authorizeRedirect(currentUrl: string, location: string): string;
}
export interface ScriptEntry {
  index: number; kind: 'module' | 'classic' | 'skipped'; src?: string | null;
  code?: string | null; reason?: string;
}
export declare function moduleResolverHostEntry(resolver: (url: string) => string | null | undefined): Record<string, (...args: any[]) => unknown>;

/** Explicit exact HTTPS URLs for private top-level native module loading.
 * The source budget and URL set are bound to snapshot restore by host table hash.
 * Optional maxSourceBytes (default 32 MiB) cannot exceed 32 MiB. */
export declare function largeModuleResolverHostEntry(allowedUrls: readonly string[], resolver: (url: string) => string | null | undefined, options?: {maxSourceBytes?: number}): Record<string, (...args: any[]) => unknown>;

/** Explicit host authorization of canonical external HTTPS classic worker script URLs.
 * Resolver supplies script text; the engine does not perform network requests. */
export declare function classicWorkerImportHostEntry(documentUrl: string, allowedUrls: readonly string[], resolver: (url: string) => string | null | undefined): Record<string, (...args: any[]) => unknown>;
/** Explicit public, anonymous document capture; no redirect or implicit fetch. */
export interface FrameDocumentCapture {
  url: string; status: 200; headers: [string,string][]; html: string;
  allowScripts?: boolean;
  /** Exact absolute URL -> source text. Every entry must be host-approved. */
  resources?: Record<string,string>;
  stylesheets?: Record<string,string>;
  /** Exact approved worker source URLs, separate from document resources. */
  workerResources?: Record<string,string>;
  /** Exact anonymous HTTP 200 GET capture; body bytes encoded as canonical base64. */
  responseResources?: Record<string, {url:string; status:200; headers:[string,string][]; bodyBase64:string}>;
}
export declare function frameResolverHostEntry(allowedDocumentUrls: string[], resolver: (url:string)=>FrameDocumentCapture|null|undefined): Record<string,(...args:any[])=>unknown>;
/** Public captured module sources for an exact embedding page. The
 * resulting sandboxed srcdoc has an isolated opaque origin and no DOM alias. */
export declare function inlineFrameCaptureHostEntry(parentDocumentUrl:string, capture: {
 allowScripts?:boolean; allowSameOriginAsIsolated?:boolean;
 /** Write-only documentElement.className on an explicitly isolated same-origin srcdoc. */
 allowParentRootClass?:boolean;
 resources?:Record<string,string>; stylesheets?:Record<string,string>;
}): Record<string,(...args:any[])=>unknown>;

/** Host-only supported PNG subset: non-interlaced <=2048x2048, <=1Mi pixels and 1MiB source. */
export declare function decodeCapturedPng(bytes: Uint8Array): {width:number;height:number;pixels:Uint8Array};
export interface CapturedPngStore {
  add(url:string,bytes:Uint8Array):{url:string;width:number;height:number;hash:string};
  /** Only dimensions and exact authorized URL enter the guest, never pixels. */
  host: Record<string,(...args: unknown[])=>unknown>;
  paintLayer(viewport:{x:number;y:number;width:number;height:number}, placements:{url:string;x:number;y:number;width:number;height:number;opacity?:number}[]):{width:number;height:number;pixels:Uint8Array;paintedPixels:number};
}
export declare function createCapturedPngStore():CapturedPngStore;

/** Isolated subprocess options are serializable. The optional trusted
 * local hostModule exports createHostOptions(config), returning host,
 * clock and/or layoutProvider callbacks constructed in the child. */
export interface HostSessionOptions {
  engineOptions?: Pick<EngineOptions,'base'|'maxGuestMemoryBytes'|'nestedWasmMemoryBytes'|'experimentalLargeNestedWasm'|'experimentalLegacyNestedWasm'|'experimentalLegacyNestedWasmExecution'|'wasmBytes'|'wasmPath'>;
  hostModule?: string | URL;
  hostConfig?: unknown;
}
export interface HostSessionNetworkPolicy {
  documentUrl: string;
  scope: string;
  allowMutations?: boolean;
  allowWorkerNetwork?: boolean;
  corsOrigins?: string[];
}
export interface HostSessionManagerOptions {
  /** Maximum simultaneous starting, running or terminating child sessions. Default 4. */
  maxActiveSessions?: number;
  /** Per-operation supervisor wall-clock deadline in ms. Default 5000. */
  deadlineMs?: number;
  /** Child startup/restore deadline in ms. Default 30000. */
  startupDeadlineMs?: number;
  /** Maximum serialized protocol message, not total process memory. Default 128 MiB. */
  maxMessageBytes?: number;
}
export interface HostSessionExit { code: number | null; signal: string | null; }
/** One active child session with at most one outstanding async operation. */
export interface StasisHostSession {
  readonly state: 'starting' | 'active' | 'terminating' | 'closed';
  readonly poisoned: boolean;
  readonly pid: number | null;
  waitForExit(): Promise<HostSessionExit>;
  close(): Promise<HostSessionExit>;
  eval(code: string): Promise<unknown>;
  evalFrame(id: number, code: string): Promise<unknown>;
  tick(): Promise<unknown>;
  loadNativeDocument(html: string, options?: {viewport?: NativeViewport; stylesheets?: Record<string,string>}): Promise<unknown>;
  registerModules(sources: Record<string,string>, base?: string): Promise<unknown>;
  runScripts(entries: ScriptEntry[], documentUrl?: string): Promise<unknown>;
  configureNetwork(policy: HostSessionNetworkPolicy): Promise<void>;
  drainNetwork(policy: HostSessionNetworkPolicy): Promise<{requests: NetworkRequest[]; cancellations: {sequence:number;operationId:string}[]}>;
  pendingNetwork(): Promise<{sequence:number;state:'queued'|'leased'}[]>;
  completeNetwork(policy: HostSessionNetworkPolicy, sequence:number, response:NetworkResponse|NetworkFailure): Promise<boolean>;
  snapshot(options?: {full?:boolean;rebase?:boolean}): Promise<Buffer>;
  snapshotFull(options?: {kind?:string;rebasedFrom?:string}): Promise<Buffer>;
  snapshotIncremental(base:Buffer|Buffer[]): Promise<Buffer>;
  dirtyPages(): Promise<{dirtyCount:number;totalPages:number;against:string}>;
  memoryImage(): Promise<Buffer>;
  freezeStats(): Promise<StasisEngine['lastFreezeStats']>;
}
export declare class StasisHostSessionManager {
  constructor(options?: HostSessionManagerOptions);
  stats(): {maxActiveSessions:number;active:number;starting:number;running:number;terminating:number};
  create(options?: HostSessionOptions): Promise<StasisHostSession>;
  restore(snapshot:Buffer|Uint8Array|Array<Buffer|Uint8Array>,options?: HostSessionOptions): Promise<StasisHostSession>;
  close(): Promise<void>;
}
export declare function createHostSessionManager(options?: HostSessionManagerOptions): StasisHostSessionManager;

export interface NormalizedFontCapture {
  source:Uint8Array; normalized:Uint8Array;
  manifest:{schema:'stasis-normalized-woff2-v1';url:string;sourceSha256:string;normalizedSha256:string;sourceBytes:number;normalizedBytes:number;weight:number};
}
export declare function verifyNormalizedFontCapture(capture:NormalizedFontCapture):{url:string;weight:number;sourceSha256:string;normalizedSha256:string;normalized:Uint8Array};
export declare function installNormalizedFontCapture(engine:StasisEngine,capture:NormalizedFontCapture,options:{family:string;handle?:string}):{url:string;weight:number;sourceSha256:string;normalizedSha256:string;handle:string};

export declare function enableExperimentalSoftwareWebGL2(engine: StasisEngine): void;

/** Trusted, opt-in WebSocket capability. No automatic socket transport. */
export declare class WebSocketPolicy {
  constructor(documentUrl:string,durableTabScope:string);
  readonly documentUrl:string;
  readonly scope:string;
  readonly origin:string;
  readonly fingerprint:string;
  allowURL(url:string):this;
  operationId(id:number):string;
  connectionId(id:number):string;
}
export type WebSocketOperation = {
  id:number; socketId:number; operationId:string; connectionId:string; url:string; origin:string;
} & ({kind:'open';protocols:string[]} | {kind:'send';encoding:'text'|'base64';payload:string;bytes:number} | {kind:'close';code:number|null;reason:string});
export type WebSocketTransportEvent = {sequence:number} & ({type:'open';protocol:string;extensions:string} | {type:'message';encoding:'text'|'base64';payload:string} | {type:'close';code:number;reason:string;wasClean:boolean} | {type:'failure'});
export type WebSocketPending = {
  sockets:({socketId:number;connectionId:string;authorized:false}|{socketId:number;connectionId:string;authorized:true;url:string;origin:string;protocols:string[];readyState:0|1|2;lastEvent:number;opened:boolean})[];
  operations:{id:number;socketId:number;operationId:string;kind:'open'|'send'|'close';state:'queued'|'leased';ready:boolean}[];
};
