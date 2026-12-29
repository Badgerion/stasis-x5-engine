// Measured snapshot economics through the Phase 1 API.
// Numbers are from this machine at run time. Million-tab figures are
// projections: measured bytes per tab multiplied out, labeled as such.
import { performance } from 'node:perf_hooks';
import { createEngine, restoreEngine } from '../src/index.js';

const host = { ping: (s) => 'pong:' + s };

async function measure(label, setupCode) {
  const engine = await createEngine({ host });
  if (setupCode) engine.eval(setupCode);
  let t = performance.now();
  const snap = engine.snapshot();
  const freezeMs = performance.now() - t;
  t = performance.now();
  const restored = await restoreEngine(snap, { host });
  const restoreMs = performance.now() - t;
  // One interaction, then incremental against the full base.
  restored.eval('globalThis.__benchClicks = (globalThis.__benchClicks || 0) + 1');
  t = performance.now();
  const inc = restored.snapshotIncremental(snap);
  const incrementalMs = performance.now() - t;
  const check = restored.eval('document.body ? "dom-ok" : "dom-missing"');
  engine.dispose();
  restored.dispose();
  return {
    label,
    snapshotBytes: snap.length,
    snapshotKiB: +(snap.length / 1024).toFixed(1),
    freezeMs: +freezeMs.toFixed(1),
    restoreMs: +restoreMs.toFixed(1),
    incrementalBytes: inc.length,
    incrementalMs: +incrementalMs.toFixed(1),
    projectionMillionTabsGiB: +(snap.length * 1_000_000 / 1073741824).toFixed(1),
    check,
  };
}

const small = await measure('small state (guest DOM v1, no app state)', `
  document.body.innerHTML = '<button id="btn">Go</button>';
  globalThis.counter = (() => { let n = 0; return { inc() { return ++n; } }; })();
`);

const fiveMiB = await measure('5 MiB page-like guest state', `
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

console.log(JSON.stringify({
  node: process.version, arch: process.arch, platform: process.platform,
  note: 'million-tab figures are projections from measured per-tab bytes, not a million-tab run',
  results: [small, fiveMiB],
}, null, 2));
process.exit(0);
