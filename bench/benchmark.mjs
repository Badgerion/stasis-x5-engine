// Measured snapshot economics: shared base image plus dirty-page tab diffs.
// Numbers are from this machine at run time. Million-tab figures are
// projections: measured per-tab stored bytes multiplied out, labeled as
// such. The shared base is stored once, so per-tab storage is the diff.
import { performance } from 'node:perf_hooks';
import { createBaseImage, createEngine, restoreEngine, decodeSnapshot } from '../src/index.js';

const host = { ping: (s) => 'pong:' + s };

function mib(bytes) { return +(bytes / 1048576).toFixed(2); }
function kib(bytes) { return +(bytes / 1024).toFixed(1); }
function millionGiB(bytesPerTab) { return +(bytesPerTab * 1_000_000 / 1073741824).toFixed(1); }

let t = performance.now();
const base = await createBaseImage({ host });
const baseCreateMs = performance.now() - t;

async function measureTab(label, setupCode) {
  t = performance.now();
  const tab = await createEngine({ host, base });
  const forkMs = performance.now() - t;
  if (setupCode) tab.eval(setupCode);
  const dirty = tab.dirtyPages();
  t = performance.now();
  const diff = tab.snapshot({ rebase: false });
  const freezeMs = performance.now() - t;
  const stats = { ...tab.lastFreezeStats };
  t = performance.now();
  const full = tab.snapshotFull();
  const fullFreezeMs = performance.now() - t;
  t = performance.now();
  const restored = await restoreEngine(diff, { host, base });
  const restoreMs = performance.now() - t;
  const check = restored.eval('document.body ? "dom-ok" : "dom-missing"');
  tab.dispose();
  restored.dispose();
  return {
    label,
    forkMs: +forkMs.toFixed(1),
    dirtyPages: dirty.dirtyCount,
    totalPages: dirty.totalPages,
    tabDiffBytes: diff.length,
    tabDiffKiB: kib(diff.length),
    freezeMs: +freezeMs.toFixed(1),
    scanMs: stats.scanMs !== undefined ? +stats.scanMs.toFixed(1) : null,
    fullSnapshotKiB: kib(full.length),
    fullFreezeMs: +fullFreezeMs.toFixed(1),
    restoreBasePlusDiffMs: +restoreMs.toFixed(1),
    projectionMillionTabsGiB: millionGiB(diff.length),
    check,
  };
}

const small = await measureTab('small tab forked from shared base', `
  document.body.innerHTML = '<button id="btn">Go</button><p>hello</p>';
  globalThis.counter = (() => { let n = 0; return { inc() { return ++n; } }; })();
  document.getElementById('btn').addEventListener('click', () => counter.inc());
  document.getElementById('btn').click();
`);

const fiveMiB = await measureTab('5 MiB page-like guest state tab', `
  globalThis.state = [];
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const words = 'the quick brown fox jumps over lazy dog seat flight booking cart checkout product price review'.split(' ');
  let approx = 0, i = 0;
  while (approx < 5 * 1024 * 1024) {
    const text = Array.from({ length: 40 }, () => words[Math.floor(rnd() * words.length)]).join(' ');
    state.push({ id: i, text, price: Math.floor(rnd() * 100000) / 100, tags: [words[i % words.length], words[(i + 3) % words.length]] });
    approx += text.length + 60; i++;
  }
  state.length;
`);

// Rebase behaviour at 5 MiB: default snapshot() leaves the base.
const rebaseTab = await createEngine({ host, base });
rebaseTab.eval('globalThis.blob = "x".repeat(1024); globalThis.arr = Array.from({length: 200000}, (_, i) => ({ i, t: "item-" + i + "-" + blob.slice(0, 20) }));');
const rebased = rebaseTab.snapshot();
const rebase = {
  kind: decodeSnapshot(rebased).header.kind,
  bytes: rebased.length,
  note: 'default snapshot() past the rebase threshold stores a fresh full image',
};
rebaseTab.dispose();

console.log(JSON.stringify({
  node: process.version, arch: process.arch, platform: process.platform,
  note: 'million-tab figures are projections from measured per-tab diff bytes, shared base stored once, not a million-tab run',
  sharedBase: { bytes: base.length, kiB: kib(base.length), createMs: +baseCreateMs.toFixed(1) },
  results: [small, fiveMiB],
  rebase,
}, null, 2));
process.exit(0);
