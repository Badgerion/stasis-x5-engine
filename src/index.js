// Stasis X5 Engine WASM package entry. JS host driving our own
// QuickJS guest.wasm directly; no native binary, no external
// QuickJS dependency. Legacy Emscripten host remains in
// src/engine.js for reference and is not part of the package.
export {
  createEngine, createBaseImage, baseImageInfo, compactChain,
  restoreEngine, createPool, StasisPool, setDefaultPool, getDefaultPool,
  StasisSnapshotError, materializeSnapshot, decodeSnapshot, decodeHeader,
  hostTableHash, hostTableDescription, HOST_TABLE_VERSION, BASE_VERSION,
  ENGINE_ABI, NetworkPolicy, moduleResolverHostEntry, largeModuleResolverHostEntry, classicWorkerImportHostEntry,
} from './wasm-engine.js';
export {
  FORMAT_VERSION, MAX_CHAIN_DEPTH, PAGE_SIZE,
  REBASE_DIRTY_FRACTION, REBASE_PAYLOAD_FRACTION,
} from './format.js';

export { nativeLayout } from './native-layout.js';

export { frameResolverHostEntry, inlineFrameCaptureHostEntry } from "./frame.js";

export { decodeCapturedPng, createCapturedPngStore } from './raster.js';

// Optional process-supervised Node sessions, with active admission and hard
// host operation deadlines. The existing synchronous API remains available.
export {createHostSessionManager,StasisHostSessionManager} from './host-session.js';

export { verifyNormalizedFontCapture, installNormalizedFontCapture } from './font-capture.js';

export {enableExperimentalSoftwareWebGL2} from './software-webgl.js';

export {WebSocketPolicy} from './websocket.js';
