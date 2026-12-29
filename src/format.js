// Snapshot format v1.
//
// Layout:
//   8 bytes  magic "STASIS01"
//   4 bytes  header length, uint32 little-endian
//   N bytes  header, UTF-8 JSON
//   rest     payload, brotli compressed
//
// Header fields:
//   formatVersion   1
//   kind            "full" | "incremental"
//   hostTableVersion  integer, bumped when internal host primitives change
//   hostTableHash   sha256 of the ordered host table description
//   memorySize      uncompressed linear memory size in bytes
//   baseId          incremental only: sha256 of base memory image
//   chainDepth      0 for full, base chainDepth + 1 for incremental
//   payloadSha256   sha256 of the compressed payload bytes
//   memorySha256    sha256 of the resulting memory image (full), or of the
//                   XOR diff image (incremental)
//   createdAt       ISO timestamp, informational only
//
// Payload: brotli of the full memory image (full) or of the bytewise XOR
// against the base memory image (incremental). XOR of mostly-identical
// images is mostly zeros and compresses to the changed regions.
//
// Integrity is sha256 checksums. That detects corruption, it does not
// authenticate against an attacker and it does not encrypt. A snapshot can
// contain tokens and personal data, and restore is code execution, so the
// production envelope must be authenticated encryption with per-profile
// keys, expiry, and real deletion. That envelope wraps this format; key
// management is out of scope for phase 1 and is not faked here.
import { brotliCompressSync, brotliDecompressSync, constants as zc } from 'node:zlib';
import { createHash } from 'node:crypto';

export const MAGIC = Buffer.from('STASIS01', 'ascii');
export const FORMAT_VERSION = 1;
export const MAX_CHAIN_DEPTH = 16;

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

export function encodeSnapshot({ kind, memory, hostTableVersion, hostTableHash, baseId = null, chainDepth = 0, diffImage = null }) {
  const image = kind === 'incremental' ? diffImage : memory;
  const payload = compress(image);
  const header = {
    formatVersion: FORMAT_VERSION,
    kind,
    hostTableVersion,
    hostTableHash,
    memorySize: memory.length,
    baseId,
    chainDepth,
    payloadSha256: sha256Hex(payload),
    memorySha256: sha256Hex(image),
    createdAt: new Date().toISOString(),
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(headerBytes.length, 0);
  return Buffer.concat([MAGIC, len, headerBytes, payload]);
}

export function decodeSnapshot(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.length < MAGIC.length + 4 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new StasisSnapshotError('bad-magic', 'not a Stasis snapshot: magic mismatch');
  }
  const headerLen = buf.readUInt32LE(MAGIC.length);
  const headerStart = MAGIC.length + 4;
  if (headerStart + headerLen > buf.length) {
    throw new StasisSnapshotError('truncated', 'snapshot header extends past end of input');
  }
  let header;
  try {
    header = JSON.parse(buf.subarray(headerStart, headerStart + headerLen).toString('utf8'));
  } catch {
    throw new StasisSnapshotError('bad-header', 'snapshot header is not valid JSON');
  }
  if (header.formatVersion !== FORMAT_VERSION) {
    throw new StasisSnapshotError('unsupported-version', `unsupported snapshot format version ${header.formatVersion}`);
  }
  const payload = buf.subarray(headerStart + headerLen);
  if (sha256Hex(payload) !== header.payloadSha256) {
    throw new StasisSnapshotError('checksum-mismatch', 'snapshot payload checksum mismatch: corrupted or tampered snapshot refused');
  }
  let image;
  try {
    image = brotliDecompressSync(payload);
  } catch {
    throw new StasisSnapshotError('decompress-failed', 'snapshot payload failed brotli decompression');
  }
  if (image.length !== header.memorySize) {
    throw new StasisSnapshotError('size-mismatch', `snapshot image size ${image.length} does not match header memorySize ${header.memorySize}`);
  }
  if (sha256Hex(image) !== header.memorySha256) {
    throw new StasisSnapshotError('checksum-mismatch', 'snapshot image checksum mismatch: corrupted snapshot refused');
  }
  return { header, image };
}

// Materialize a full snapshot or a chain [full, incremental, ...] into a
// memory image plus the final header. Verifies base linkage and chain depth.
export function materializeSnapshot(bytesOrChain) {
  const chain = Array.isArray(bytesOrChain) ? bytesOrChain : [bytesOrChain];
  if (chain.length === 0) throw new StasisSnapshotError('empty-chain', 'snapshot chain is empty');
  let memory = null;
  let lastHeader = null;
  for (const bytes of chain) {
    const { header, image } = decodeSnapshot(bytes);
    if (header.chainDepth > MAX_CHAIN_DEPTH) {
      throw new StasisSnapshotError('chain-too-deep', `snapshot chain depth ${header.chainDepth} exceeds limit ${MAX_CHAIN_DEPTH}: take a fresh full snapshot`);
    }
    if (header.kind === 'full') {
      if (memory !== null) throw new StasisSnapshotError('bad-chain', 'full snapshot inside a chain after the base');
      memory = Buffer.from(image);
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
  }
  return { header: lastHeader, memory };
}

export function xorImages(a, b) {
  if (a.length !== b.length) {
    throw new StasisSnapshotError('size-mismatch', 'cannot diff memory images of different sizes: take a fresh full snapshot');
  }
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}
