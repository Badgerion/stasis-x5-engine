// Snapshot format v2 (decodes v1).
//
// Layout:
//   8 bytes  magic "STASIS01"
//   4 bytes  header length, uint32 little-endian
//   N bytes  header, UTF-8 JSON
//   rest     payload, brotli compressed
//
// Kinds:
//   "full"        payload is the whole linear memory image.
//   "base"        full image of a freshly bootstrapped engine, meant to be
//                 shared: tabs fork from it and store only a pagediff.
//   "pagediff"    payload is uint32LE dirty page indices followed by the
//                 bytewise XOR of each dirty page against the base page.
//                 Unchanged bytes inside a dirty page XOR to zero and
//                 compress away, so payload size tracks changed content,
//                 not page count. Requires the base artifact to restore.
//   "incremental" v1 legacy: XOR of the whole image against the base.
//
// Header fields:
//   formatVersion   2 (v1 snapshots still decode)
//   kind            see above
//   hostTableVersion  integer, bumped when internal host primitives change
//   hostTableHash   sha256 of the ordered host table description
//   memorySize      uncompressed linear memory size in bytes
//   baseId          pagediff/incremental: sha256 of the base snapshot
//                   artifact bytes (v1: sha256 of base memory image)
//   baseVersion     base/pagediff: engine bootstrap version the base was
//                   created with; a tab diff refuses a base from another
//                   bootstrap version
//   pageSize        pagediff: dirty tracking page size, 4096
//   dirtyPageCount  pagediff: number of dirty pages in the payload
//   chainDepth      0 for full/base and for a diff directly against a
//                   shared base, base chainDepth + 1 for chained diffs
//   rebasedFrom     full only, when a tab diff grew past the rebase
//                   threshold and a fresh full image was stored instead
//   payloadSha256   sha256 of the compressed payload bytes
//   memorySha256    full/base/incremental: sha256 of the payload image
//   imagePageHash   pagediff: sha256 of the resulting image page-hash
//                   index, verified after applying the diff. This catches
//                   a missed dirty page at restore instead of silently
//                   reviving wrong state.
//   createdAt       ISO timestamp, informational only
//
// Dirty tracking is a page-hash scan, not a write barrier: WASM linear
// memory offers no write traps to the host, and guest allocator hooks
// would miss writes through existing references. At freeze time the host
// hashes every 4 KiB page (64-bit, two FNV variants over 32-bit words)
// and compares against the base page-hash index. The scan reads the full
// 16 MiB but hashes at memory bandwidth, and only dirty pages are XORed
// and compressed. That replaces full-memory brotli as the freeze cost.
//
// Integrity is sha256 checksums. That detects corruption, it does not
// authenticate against an attacker and it does not encrypt. A snapshot can
// contain tokens and personal data, and restore is code execution, so the
// production envelope must be authenticated encryption with per-profile
// keys, expiry, and real deletion. That envelope wraps this format; key
// management is out of scope and is not faked here.
import { brotliCompressSync, brotliDecompressSync, constants as zc } from 'node:zlib';
import { createHash } from 'node:crypto';

export const MAGIC = Buffer.from('STASIS01', 'ascii');
export const FORMAT_VERSION = 2;
export const MAX_CHAIN_DEPTH = 16;
export const PAGE_SIZE = 4096;
// The shipped guest has a hard 2 GiB Wasm ceiling. Container inspection
// must not allocate unbounded decompression output or arbitrary headers.
export const MAX_SNAPSHOT_MEMORY_BYTES = 2 ** 31;
export const MAX_SNAPSHOT_HEADER_BYTES = 64 * 1024;
export const MAX_CHAIN_ARTIFACTS = MAX_CHAIN_DEPTH + 2;
function expectedPayloadSize(header) {
  if (!header || typeof header !== 'object' || Array.isArray(header))
    throw new StasisSnapshotError('bad-header', 'snapshot header must be an object');
  if (header.formatVersion !== 1 && header.formatVersion !== FORMAT_VERSION)
    throw new StasisSnapshotError('unsupported-version', `unsupported snapshot format version ${header.formatVersion}`);
  const size = header.memorySize;
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SNAPSHOT_MEMORY_BYTES)
    throw new StasisSnapshotError('snapshot-memory-limit', 'snapshot memory size exceeds container limits');
  const depth = header.chainDepth ?? 0;
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > MAX_CHAIN_DEPTH)
    throw new StasisSnapshotError('chain-too-deep', 'snapshot chain depth exceeds limit');
  if (header.kind === 'pagediff') {
    if (header.pageSize !== PAGE_SIZE || !Number.isSafeInteger(header.dirtyPageCount) ||
      header.dirtyPageCount < 0 || header.dirtyPageCount > Math.ceil(size / PAGE_SIZE))
      throw new StasisSnapshotError('bad-page', 'invalid pagediff page size or dirty page count');
    if (typeof header.imagePageHash !== 'string' || !/^[a-f0-9]{64}$/.test(header.imagePageHash))
      throw new StasisSnapshotError('bad-header', 'pagediff requires a resulting image checksum');
    return header.dirtyPageCount * (4 + PAGE_SIZE);
  }
  if (!['full', 'base', 'incremental'].includes(header.kind))
    throw new StasisSnapshotError('bad-kind', `unknown snapshot kind ${header.kind}`);
  return size;
}
// A tab diff that dirties more than this fraction of all pages, or whose
// payload exceeds this fraction of the base artifact, is stored as a fresh
// full image instead (rebase). Past that point the diff no longer pays.
export const REBASE_DIRTY_FRACTION = 0.25;
export const REBASE_PAYLOAD_FRACTION = 0.6;

export class StasisSnapshotError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StasisSnapshotError';
    this.code = code;
  }
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function compress(bytes) {
  return brotliCompressSync(bytes, { params: { [zc.BROTLI_PARAM_QUALITY]: 5 } });
}

// 64-bit page hash index: two FNV variants over 32-bit words, combined.
// Not cryptographic; it is a dirty detector. The resulting image index is
// sha256 hashed into the header and verified on restore, so a hash
// collision that hid a dirty page fails restore loudly.
export function pageHashIndex(memory, pageSize = PAGE_SIZE) {
  const pageCount = Math.ceil(memory.length / pageSize);
  const out = new BigUint64Array(pageCount);
  const words = new Uint32Array(memory.buffer, memory.byteOffset, Math.floor(memory.length / 4));
  const wordsPerPage = pageSize / 4;
  for (let p = 0; p < pageCount; p++) {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    const start = p * wordsPerPage;
    const end = Math.min(start + wordsPerPage, words.length);
    for (let i = start; i < end; i++) {
      const w = words[i];
      h1 = Math.imul(h1 ^ w, 0x01000193);
      h2 = Math.imul(h2 ^ ((w >>> 16) | (w << 16)), 0x85ebca6b);
    }
    out[p] = (BigInt(h1 >>> 0) << 32n) | BigInt(h2 >>> 0);
  }
  return out;
}

export function pageIndexHash(index) {
  return sha256Hex(Buffer.from(index.buffer, index.byteOffset, index.byteLength));
}

export function dirtyPageIndices(currentIndex, baseIndex) {
  if (currentIndex.length !== baseIndex.length) {
    throw new StasisSnapshotError('size-mismatch', 'page index sizes differ: memory size changed, take a fresh full snapshot');
  }
  const dirty = [];
  for (let p = 0; p < currentIndex.length; p++) {
    if (currentIndex[p] !== baseIndex[p]) dirty.push(p);
  }
  return dirty;
}

// Dirty scan against a retained base image: native memcmp per page
// (about 1.5 ms over 16 MiB measured) instead of hashing every page in
// JS (about 9 ms). Only dirty pages are hashed, to build the resulting
// image page-hash index. Returns dirty indices plus the full index.
export function scanDirtyPages(memory, baseMemory, baseIndex, pageSize = PAGE_SIZE) {
  if (memory.length !== baseMemory.length || baseIndex.length !== Math.ceil(memory.length / pageSize)) throw new StasisSnapshotError('size-mismatch', 'memory size changed; take a full snapshot');
  const index = BigUint64Array.from(baseIndex);
  const dirty = [];
  const pageCount = Math.ceil(memory.length / pageSize);
  for (let p = 0; p < pageCount; p++) {
    const start = p * pageSize;
    const end = Math.min(start + pageSize, memory.length);
    if (!memory.subarray(start, end).equals(baseMemory.subarray(start, end))) {
      dirty.push(p);
      index[p] = pageHashIndex(memory.subarray(start, end), pageSize)[0];
    }
  }
  return { dirty, index };
}

// Payload for a pagediff: uint32LE indices, then XOR of each dirty page.
export function encodePageDiff(memory, baseMemory, dirty, pageSize = PAGE_SIZE) {
  const out = Buffer.alloc(dirty.length * (4 + pageSize));
  const memWords = new Uint32Array(memory.buffer, memory.byteOffset, Math.floor(memory.length / 4));
  const baseWords = new Uint32Array(baseMemory.buffer, baseMemory.byteOffset, Math.floor(baseMemory.length / 4));
  const wordsPerPage = pageSize / 4;
  dirty.forEach((page, i) => {
    out.writeUInt32LE(page, i * 4);
    const dest = new Uint32Array(out.buffer, out.byteOffset + dirty.length * 4 + i * pageSize, wordsPerPage);
    const start = page * wordsPerPage;
    for (let w = 0; w < wordsPerPage; w++) {
      dest[w] = (memWords[start + w] || 0) ^ (baseWords[start + w] || 0);
    }
  });
  return out;
}

// Header only, no decompression or checksum. For routing decisions
// (kind, base linkage) before materialization verifies the payload.
export function decodeHeader(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.length < MAGIC.length + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new StasisSnapshotError('bad-magic', 'not a Stasis snapshot: magic mismatch');
  }
  const headerLen = buf.readUInt32LE(MAGIC.length);
  const headerStart = MAGIC.length + 4;
  if (headerLen > MAX_SNAPSHOT_HEADER_BYTES)
    throw new StasisSnapshotError('bad-header', 'snapshot header exceeds size limit');
  if (headerStart + headerLen > buf.length) {
    throw new StasisSnapshotError('truncated', 'snapshot header extends past end of input');
  }
  try {
    const header = JSON.parse(buf.subarray(headerStart, headerStart + headerLen).toString('utf8'));
    if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('invalid header');
    return header;
  } catch {
    throw new StasisSnapshotError('bad-header', 'snapshot header is not valid JSON');
  }
}

export function applyPageDiff(memory, payload, header, baseIndex = null) {
  const pageSize = PAGE_SIZE;
  const count = header.dirtyPageCount;
  const expected = expectedPayloadSize(header);
  if (header.kind !== 'pagediff' || header.memorySize !== memory.length || payload.length !== expected)
    throw new StasisSnapshotError('size-mismatch', 'pagediff shape does not match target memory');
  // Validate every index before writing any page. Encoders produce sorted,
  // unique indices; reject duplicate, out-of-order or out-of-range entries.
  let previous = -1;
  for (let i = 0; i < count; i++) {
    const page = payload.readUInt32LE(i * 4);
    if (page <= previous || page * pageSize >= memory.length)
      throw new StasisSnapshotError('bad-page', 'invalid or duplicate pagediff page');
    previous = page;
  }
  const words = new Uint32Array(memory.buffer, memory.byteOffset, Math.floor(memory.length / 4));
  const wordsPerPage = pageSize / 4;
  for (let i = 0; i < count; i++) {
    const page = payload.readUInt32LE(i * 4);
    if (page * pageSize >= memory.length) {
      throw new StasisSnapshotError('bad-page', `pagediff page index ${page} out of range`);
    }
    const src = new Uint32Array(payload.buffer, payload.byteOffset + count * 4 + i * pageSize, wordsPerPage);
    const start = page * wordsPerPage;
    for (let w = 0; w < wordsPerPage && start + w < words.length; w++) {
      words[start + w] ^= src[w];
    }
  }
  // Verify the reconstructed image. With the base page-hash index in
  // hand, only dirty pages need rehashing; without it, hash everything.
  let index = null;
  if (baseIndex && baseIndex.length === Math.ceil(memory.length / pageSize)) {
    index = BigUint64Array.from(baseIndex);
    for (let i = 0; i < count; i++) {
      const page = payload.readUInt32LE(i * 4);
      const start = page * pageSize;
      index[page] = pageHashIndex(memory.subarray(start, Math.min(start + pageSize, memory.length)), pageSize)[0];
    }
  }
  if (header.imagePageHash) {
    const actual = pageIndexHash(index || pageHashIndex(memory, pageSize));
    if (actual !== header.imagePageHash) {
      throw new StasisSnapshotError('checksum-mismatch', 'pagediff result page-hash mismatch: diff does not reconstruct the frozen image, refused');
    }
  }
  return index;
}

export function encodeSnapshot({
  kind, memory, hostTableVersion, hostTableHash,
  baseId = null, baseVersion = null, chainDepth = 0,
  diffImage = null, pageSize = null, dirtyPageCount = null,
  imagePageHash = null, rebasedFrom = null, engineAbi = null, guestImageSha256 = null,
}) {
  const image = (kind === 'incremental' || kind === 'pagediff') ? diffImage : memory;
  const payload = compress(image);
  const header = {
    formatVersion: FORMAT_VERSION,
    kind,
    hostTableVersion,
    hostTableHash,
    memorySize: memory.length,
    baseId,
    baseVersion,
    pageSize,
    dirtyPageCount,
    chainDepth,
    rebasedFrom,
    engineAbi,
    guestImageSha256,
    payloadSha256: sha256Hex(payload),
    memorySha256: kind === 'pagediff' ? null : sha256Hex(image),
    imagePageHash,
    createdAt: new Date().toISOString(),
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(headerBytes.length, 0);
  return Buffer.concat([MAGIC, len, headerBytes, payload]);
}

export function decodeSnapshot(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const header = decodeHeader(buf);
  const expected = expectedPayloadSize(header);
  const payload = buf.subarray(MAGIC.length + 4 + buf.readUInt32LE(MAGIC.length));
  if (sha256Hex(payload) !== header.payloadSha256) {
    throw new StasisSnapshotError('checksum-mismatch', 'snapshot payload checksum mismatch: corrupted or tampered snapshot refused');
  }
  let image;
  try {
    image = brotliDecompressSync(payload, { maxOutputLength: Math.max(1, expected) });
  } catch {
    throw new StasisSnapshotError('decompress-failed', 'snapshot payload failed bounded brotli decompression');
  }
  if (image.length !== expected)
    throw new StasisSnapshotError('size-mismatch', 'snapshot payload size does not match header');
  if (header.kind !== 'pagediff') {
    if (image.length !== header.memorySize) {
      throw new StasisSnapshotError('size-mismatch', `snapshot image size ${image.length} does not match header memorySize ${header.memorySize}`);
    }
    if (sha256Hex(image) !== header.memorySha256) {
      throw new StasisSnapshotError('checksum-mismatch', 'snapshot image checksum mismatch: corrupted snapshot refused');
    }
  }
  return { header, image };
}

export function snapshotId(bytes) {
  return sha256Hex(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
}

// Materialize a full/base snapshot or a chain [base, pagediff, ...] into a
// memory image plus the final header. Verifies base linkage by artifact
// hash (v2) or base memory hash (v1 incremental), and chain depth.
export function materializeSnapshot(bytesOrChain) {
  const chain = Array.isArray(bytesOrChain) ? bytesOrChain : [bytesOrChain];
  if (chain.length === 0) throw new StasisSnapshotError('empty-chain', 'snapshot chain is empty');
  if (chain.length > MAX_CHAIN_ARTIFACTS) throw new StasisSnapshotError('chain-too-deep', 'snapshot chain contains too many artifacts');
  let memory = null;
  let lastHeader = null;
  let lastArtifactId = null;
  for (const bytes of chain) {
    const { header, image } = decodeSnapshot(bytes);
    if (header.chainDepth > MAX_CHAIN_DEPTH) {
      throw new StasisSnapshotError('chain-too-deep', `snapshot chain depth ${header.chainDepth} exceeds limit ${MAX_CHAIN_DEPTH}: take a fresh full snapshot`);
    }
    if (header.kind === 'full' || header.kind === 'base') {
      if (memory !== null) throw new StasisSnapshotError('bad-chain', 'full snapshot inside a chain after the base');
      memory = Buffer.from(image);
    } else if (header.kind === 'pagediff') {
      if (memory === null) throw new StasisSnapshotError('missing-base', 'pagediff snapshot without its shared base image');
      if (header.baseId !== lastArtifactId) {
        throw new StasisSnapshotError('base-mismatch', 'pagediff baseId does not match the supplied base artifact');
      }
      if (header.memorySize !== memory.length) {
        throw new StasisSnapshotError('size-mismatch', 'pagediff memory size does not match base memory size');
      }
      applyPageDiff(memory, image, header);
    } else if (header.kind === 'incremental') {
      if (memory === null) throw new StasisSnapshotError('missing-base', 'incremental snapshot without its base full snapshot');
      if (image.length !== memory.length) {
        throw new StasisSnapshotError('size-mismatch', 'incremental diff size does not match base memory size');
      }
      if (sha256Hex(memory) !== header.baseId) {
        throw new StasisSnapshotError('base-mismatch', 'incremental snapshot baseId does not match the supplied base image');
      }
      for (let i = 0; i < memory.length; i++) memory[i] ^= image[i];
    } else {
      throw new StasisSnapshotError('bad-kind', `unknown snapshot kind ${header.kind}`);
    }
    lastHeader = header;
    lastArtifactId = snapshotId(bytes);
  }
  return { header: lastHeader, memory };
}

export function xorImages(a, b) {
  if (a.length !== b.length) {
    throw new StasisSnapshotError('size-mismatch', 'cannot diff memory images of different sizes: take a fresh full snapshot');
  }
  const out = Buffer.alloc(a.length);
  const aw = new Uint32Array(a.buffer, a.byteOffset, Math.floor(a.length / 4));
  const bw = new Uint32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
  const ow = new Uint32Array(out.buffer, out.byteOffset, Math.floor(out.length / 4));
  for (let i = 0; i < ow.length; i++) ow[i] = aw[i] ^ bw[i];
  return out;
}
