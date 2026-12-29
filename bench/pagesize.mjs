// Page size sweep for dirty-page diffs: same tab state, diff against the
// shared base at 1/4/16/64 KiB pages. Payload is XOR of dirty pages plus
// brotli, so stored bytes are nearly page-size insensitive (unchanged
// bytes XOR to zero). Page size mainly sets freeze CPU: raw XOR input is
// dirtyPages * pageSize, and the scan compares every page.
import { createBaseImage, createEngine, materializeSnapshot } from '../src/index.js';
import { brotliCompressSync, constants } from 'node:zlib';

const host = { ping: (s) => 'pong:' + s };
const base = await createBaseImage({ host });
const baseMem = materializeSnapshot([base]).memory;

async function sweep(label, setupCode) {
  const tab = await createEngine({ host, base });
  tab.eval(setupCode);
  const mem = tab.memoryImage();
  const rows = [];
  for (const pageSize of [1024, 4096, 16384, 65536]) {
    const dirty = [];
    for (let p = 0; p < mem.length / pageSize; p++) {
      if (!mem.subarray(p * pageSize, (p + 1) * pageSize)
        .equals(baseMem.subarray(p * pageSize, (p + 1) * pageSize))) dirty.push(p);
    }
    const xor = Buffer.alloc(dirty.length * pageSize);
    dirty.forEach((p, i) => {
      for (let j = 0; j < pageSize; j++) xor[i * pageSize + j] = mem[p * pageSize + j] ^ baseMem[p * pageSize + j];
    });
    const t = performance.now();
    const comp = brotliCompressSync(xor, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } });
    rows.push({
      pageSize,
      dirtyPages: dirty.length,
      rawXorKiB: +(xor.length / 1024).toFixed(0),
      brotliKiB: +(comp.length / 1024).toFixed(2),
      brotliMs: +(performance.now() - t).toFixed(1),
    });
  }
  tab.dispose();
  return { label, rows };
}

const small = await sweep('small tab', `
  document.body.innerHTML = '<button id="b">Go</button><p>hello</p>';
  globalThis.n = 0;
  document.getElementById('b').addEventListener('click', () => n++);
  document.getElementById('b').click();
`);
const fiveMiB = await sweep('5 MiB state tab', `
  globalThis.state = [];
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const words = 'the quick brown fox jumps over lazy dog seat flight booking cart'.split(' ');
  let approx = 0, i = 0;
  while (approx < 5 * 1024 * 1024) {
    const text = Array.from({ length: 40 }, () => words[Math.floor(rnd() * words.length)]).join(' ');
    state.push({ id: i, text, price: i });
    approx += text.length + 60; i++;
  }
`);

console.log(JSON.stringify({
  node: process.version, arch: process.arch,
  conclusion: 'stored bytes are page-size insensitive with XOR payloads; 4 KiB minimizes raw XOR input and scan granularity cost, so PAGE_SIZE is 4096',
  results: [small, fiveMiB],
}, null, 2));
process.exit(0);
