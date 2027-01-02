import type { StasisEngine, StasisHostSession } from './index.js';
export interface EventSourceTransportOptions {
  documentUrl:string;
  anonymousEventSource:true;
  /** Exact canonical route, including exact query when present. */
  routes:ReadonlyArray<string>;
  /** Match a pre-existing trusted network scope if present. */
  scope?:string;
  allowLoopbackHttpForTests?:boolean;
  allowReconnect?:boolean;
  maxConnections?:number;
  maxPending?:number;
  maxAttempts?:number;
  maxQueueEvents?:number;
  maxQueueBytes?:number;
  maxEventBytes?:number;
  maxStreamBytes?:number;
  maxStreamMs?:number;
  minRetryMs?:number;
  maxRetryMs?:number;
}
export interface EventSourceTransportStats {
  records:number;
  streams:number;
  queuedEvents:number;
  queuedBytes:number;
  revoked:boolean;
}
export declare class EventSourceTransport {
  constructor(options:EventSourceTransportOptions);
  readonly scope:string;
  readonly revoked:boolean;
  stats():EventSourceTransportStats;
  configure(engine:StasisEngine|StasisHostSession):Promise<boolean>;
  service(engine:StasisEngine|StasisHostSession):Promise<EventSourceTransportStats>;
  revoke():void;
}
export declare function createEventSourceTransport(options:EventSourceTransportOptions):EventSourceTransport;
