import type { StasisEngine, StasisHostSession } from './index.js';

export type AnonymousSessionMethod='GET'|'HEAD'|'OPTIONS'|'POST'|'PUT'|'PATCH'|'DELETE';
export interface AnonymousSessionTransportOptions {
  documentUrl:string;
  anonymousCookieSession:true;
  /** Exact canonical path plus optional exact query; no wildcard or prefix. */
  routes:ReadonlyArray<{path:string;methods:ReadonlyArray<AnonymousSessionMethod>}>;
  requestHeaders?:ReadonlyArray<string>;
  /** Numeric loopback addresses only, HTTP test fixtures only. */
  allowLoopbackHttpForTests?:boolean;
  maxOperations?:number;
  maxPending?:number;
  maxResponseBytes?:number;
  maxRetainedBytes?:number;
  maxCookieBytes?:number;
  maxCookies?:number;
  deadlineMs?:number;
}
export interface AnonymousSessionStatus {
  operations:number;
  pending:number;
  retainedBytes:number;
  revoked:boolean;
}
export declare class AnonymousSessionTransport {
  constructor(options:AnonymousSessionTransportOptions);
  readonly sessionKey:string;
  readonly scope:string;
  readonly revoked:boolean;
  status():AnonymousSessionStatus;
  configure(engine:StasisEngine, options?:{supervised?:false}):Promise<void>;
  configure(engine:StasisHostSession, options:{supervised:true}):Promise<void>;
  service(engine:StasisEngine, options?:{supervised?:false}):Promise<AnonymousSessionStatus>;
  service(engine:StasisHostSession, options:{supervised:true}):Promise<AnonymousSessionStatus>;
  revoke():void;
}
export declare function createAnonymousSessionTransport(options:AnonymousSessionTransportOptions):AnonymousSessionTransport;
