import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createBaseImage, createEngine, restoreEngine, compactChain,
  decodeSnapshot, baseImageInfo, StasisSnapshotError, PAGE_SIZE,
} from '../src/index.js';

const host = { ping: (s) => 'pong:' + s, add: (a, b) => a + b };

async function tabFrom(base, label) {
  const tab = await createEngine({ host, base });
  tab.eval(`
    document.body.innerHTML = '<button id="btn">${label}</button>';
    globalThis.btn = document.getElementById('btn');
    globalThis.clicks = 0;
    btn.addEventListener('click', () => { globalThis.clicks++; });
    btn.click();
  `);
  return tab;
}

test('shared base: tab snapshot is a dirty-page diff by default', async () => {
  const base = await createBaseImage({ host });
  const info = baseImageInfo(base);
  assert.equal(info.pageSize, PAGE_SIZE);
  assert.equal(info.totalPages, 4096);
  const tab = await tabFrom(base, 'Go');
  const dirty = tab.dirtyPages();
  assert.equal(dirty.against, 'base');
  assert.ok(dirty.dirtyCount > 0 && dirty.dirtyCount < dirty.totalPages / 10,
    `dirty ${dirty.dirtyCount} of ${dirty.totalPages}`);
  const diff = tab.snapshot();
  const { header } = decodeSnapshot(diff);
  assert.equal(header.kind, 'pagediff');
  assert.equal(header.baseId, info.id);
  assert.equal(header.baseVersion, info.baseVersion);
  assert.equal(header.chainDepth, 0);
  assert.equal(header.dirtyPageCount, dirty.dirtyCount);
  assert.ok(diff.length < base.length / 10, `diff ${diff.length} vs base ${base.length}`);
  assert.equal(tab.lastFreezeStats.kind, 'pagediff');
  tab.dispose();

  // Restore via { base } and via explicit chain, both keep diffing vs base.
  for (const revived of [
    await restoreEngine(diff, { host, base }),
    await restoreEngine([base, diff], { host }),
  ]) {
    assert.equal(revived.eval('clicks'), 1);
    assert.equal(revived.eval('document.getElementById("btn") === btn'), true);
    revived.eval('btn.click()');
    assert.equal(revived.eval('clicks'), 2);
    assert.equal(decodeSnapshot(revived.snapshot()).header.kind, 'pagediff');
    revived.dispose();
  }
});

test('two tabs forked from one base store independent diffs', async () => {
  const base = await createBaseImage({ host });
  const a = await tabFrom(base, 'A');
  const b = await tabFrom(base, 'B');
  b.eval('btn.click(); btn.click();');
  const diffA = a.snapshot();
  const diffB = b.snapshot();
  a.dispose(); b.dispose();
  const ra = await restoreEngine(diffA, { host, base });
  const rb = await restoreEngine(diffB, { host, base });
  assert.equal(ra.eval('btn.textContent + ":" + clicks'), 'A:1');
  assert.equal(rb.eval('btn.textContent + ":" + clicks'), 'B:3');
  ra.dispose(); rb.dispose();
});

test('diff without base and wrong base are refused', async () => {
  const base = await createBaseImage({ host });
  const tab = await tabFrom(base, 'Go');
  const diff = tab.snapshot();
  tab.dispose();
  await assert.rejects(
    () => restoreEngine(diff, { host }),
    (err) => err instanceof StasisSnapshotError && err.code === 'missing-base',
  );
  const otherBase = await createBaseImage({ host: { ping: host.ping, add: host.add, extra: () => 1 } });
  await assert.rejects(
    () => restoreEngine(diff, { host, base: otherBase }),
    (err) => err instanceof StasisSnapshotError && err.code === 'base-mismatch',
  );
  // Corrupted diff payload refused before any page is applied.
  const bad = Buffer.from(diff);
  bad[bad.length - 5] ^= 0xff;
  await assert.rejects(
    () => restoreEngine(bad, { host, base }),
    (err) => err.code === 'checksum-mismatch',
  );
});

test('rebase: large state stores a fresh full image, forced diff still works', async () => {
  const base = await createBaseImage({ host });
  const tab = await createEngine({ host, base });
  tab.eval(`
    globalThis.state = [];
    let seed = 999;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let approx = 0, i = 0;
    while (approx < 5 * 1024 * 1024) {
      const text = Array.from({ length: 40 }, () => 'word' + Math.floor(rnd() * 500)).join(' ');
      state.push({ id: i, text });
      approx += text.length + 40; i++;
    }
    globalThis.stateCount = state.length;
  `);
  const forced = tab.snapshot({ rebase: false });
  assert.equal(decodeSnapshot(forced).header.kind, 'pagediff');
  const rebased = tab.snapshot();
  const { header } = decodeSnapshot(rebased);
  assert.equal(header.kind, 'full');
  assert.equal(header.rebasedFrom, baseImageInfo(base).id);
  tab.dispose();
  // Rebased full image restores standalone, no base needed.
  const revived = await restoreEngine(rebased, { host });
  assert.equal(revived.eval('stateCount > 1000'), true);
  revived.dispose();
  const revivedDiff = await restoreEngine(forced, { host, base });
  assert.equal(revivedDiff.eval('stateCount > 1000'), true);
  revivedDiff.dispose();
});

test('compaction collapses a diff chain into one diff against the base', async () => {
  const base = await createBaseImage({ host });
  const tab = await tabFrom(base, 'Go');
  const chain = [base, tab.snapshot()];
  for (let i = 0; i < 4; i++) {
    tab.eval('btn.click()');
    chain.push(tab.snapshotIncremental(chain));
  }
  tab.dispose();
  const compacted = compactChain(chain, { host });
  const { header } = decodeSnapshot(compacted);
  assert.equal(header.kind, 'pagediff');
  assert.equal(header.chainDepth, 0);
  assert.equal(header.baseId, baseImageInfo(base).id);
  const chainBytes = chain.slice(1).reduce((n, b) => n + b.length, 0);
  assert.ok(compacted.length < chainBytes, `compacted ${compacted.length} vs chain ${chainBytes}`);
  const revived = await restoreEngine([base, compacted], { host });
  assert.equal(revived.eval('clicks'), 5);
  revived.dispose();
});

test('counter and DOM identity survive 100 base+diff cycles', async () => {
  const base = await createBaseImage({ host });
  let tab = await tabFrom(base, 'Go');
  for (let i = 0; i < 100; i++) {
    const diff = tab.snapshot();
    assert.equal(decodeSnapshot(diff).header.kind, 'pagediff');
    tab.dispose();
    tab = await restoreEngine(diff, { host, base });
    assert.equal(tab.eval('document.getElementById("btn") === btn'), true);
    tab.eval('btn.click()');
  }
  assert.equal(tab.eval('clicks'), 101);
  tab.dispose();
});

test('cross-process base+diff restore', async () => {
  const base = await createBaseImage({ host });
  const tab = await tabFrom(base, 'Go');
  tab.eval('btn.click()');
  const dir = mkdtempSync(join(tmpdir(), 'stasis-base-test-'));
  const baseFile = join(dir, 'base.stasis');
  const diffFile = join(dir, 'diff.stasis');
  writeFileSync(baseFile, base);
  writeFileSync(diffFile, tab.snapshot());
  tab.dispose();
  const child = spawnSync(
    process.execPath,
    [new URL('./child-base-restore.mjs', import.meta.url).pathname, baseFile, diffFile],
    { encoding: 'utf8', timeout: 60000 },
  );
  assert.equal(child.status, 0, child.stderr);
  const out = JSON.parse(child.stdout.trim());
  assert.equal(out.before, 2);
  assert.equal(out.after, 3);
  assert.equal(out.identity, true);
  assert.equal(out.diffKind, 'pagediff');
});

test('snapshot container rejects oversized decoded payload, malformed page counts and overlong chains', async () => {
  const { encodeSnapshot, applyPageDiff, materializeSnapshot, MAX_CHAIN_ARTIFACTS } = await import('../src/format.js');
  const { createHash } = await import('node:crypto');
  const hash = s => createHash('sha256').update(s).digest('hex');
  function changeHeader(bytes, update) {
    const n = bytes.readUInt32LE(8);
    const old = JSON.parse(bytes.subarray(12, 12 + n));
    update(old);
    const header = Buffer.from(JSON.stringify(old));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(header.length);
    return Buffer.concat([bytes.subarray(0,8), size, header, bytes.subarray(12+n)]);
  }
  const baseImage = Buffer.alloc(2*PAGE_SIZE);
  const full = encodeSnapshot({kind:'full',memory:baseImage,hostTableVersion:2,hostTableHash:hash('host')});
  const shrunk = changeHeader(full,h=>h.memorySize=1);
  assert.throws(()=>decodeSnapshot(shrunk), e=>e.code==='decompress-failed');
  assert.throws(()=>decodeSnapshot(changeHeader(full,h=>h.memorySize=2**31+1)), e=>e.code==='snapshot-memory-limit');
  assert.throws(()=>decodeSnapshot(changeHeader(full,h=>h.memorySha256=null)), e=>e.code==='checksum-mismatch');
  const diffImage = Buffer.alloc(2*(4+PAGE_SIZE));
  diffImage.fill(0xAA,8);
  const diff = encodeSnapshot({kind:'pagediff',memory:baseImage,diffImage,hostTableVersion:2,hostTableHash:hash('host'),pageSize:PAGE_SIZE,dirtyPageCount:2,imagePageHash:hash('image')});
  assert.throws(()=>decodeSnapshot(changeHeader(diff,h=>h.pageSize=0)), e=>e.code==='bad-page');
  assert.throws(()=>decodeSnapshot(changeHeader(diff,h=>h.dirtyPageCount=Number.MAX_SAFE_INTEGER)), e=>e.code==='bad-page');
  const {header,image}=decodeSnapshot(diff);
  const before=Buffer.from(baseImage);
  assert.throws(()=>applyPageDiff(baseImage,image,header),e=>e.code==='bad-page');
  assert.deepEqual(baseImage,before,'malformed duplicate indices must be rejected before mutation');
  assert.throws(()=>materializeSnapshot(Array(MAX_CHAIN_ARTIFACTS+1).fill(full)), e=>e.code==='chain-too-deep');
  const bigHeader=changeHeader(full,h=>h.padding='x'.repeat(65536));
  assert.throws(()=>decodeSnapshot(bigHeader),e=>e.code==='bad-header');
  const realBase=await createBaseImage({host});
  await assert.rejects(restoreEngine(Array(MAX_CHAIN_ARTIFACTS+1).fill(realBase),{host}),e=>e.code==='chain-too-deep');
});

test('full production bootstrap fits the explicit 16 MiB ceiling and preserves enrolled realm sources', async () => {
  const maxGuestMemoryBytes=16*1024*1024;
  const base=await createBaseImage({maxGuestMemoryBytes,clock:()=>0});
  assert.equal(baseImageInfo(base).totalPages,4096);
  assert.equal(baseImageInfo(base).memorySize,maxGuestMemoryBytes);
  const tab=await restoreEngine(base,{pool:false,maxGuestMemoryBytes,clock:()=>0});
  try {
    assert.deepEqual(tab.eval("[typeof Intl.DateTimeFormat,typeof Worker,typeof crypto,typeof __stasisNativeInstallIntlSource]"),['function','function','object','undefined']);
    assert.equal(tab.eval("new Intl.NumberFormat('en-US').format(1234)"),'1,234');
    assert.equal(tab.dirtyPages().totalPages,4096);
    assert.throws(()=>tab.eval('new ArrayBuffer(32*1024*1024)'),/out of memory/i);
  }finally{tab.dispose()}
});
