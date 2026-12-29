// Measured instance pooling: cold vs pooled restore and fork.
// Pooling helps a warm process or fleet. A single cold serverless
// invocation still pays warmup, so these numbers are warm-process
// numbers, labeled as such.
import { performance } from 'node:perf_hooks';
import { createBaseImage, createEngine, restoreEngine, createPool } from '../src/index.js';

const host = { ping: (s) => 'pong:' + s };

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q) => +sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(1);
  return { medianMs: pick(0.5), p95Ms: pick(0.95), minMs: pick(0), runs: samples.length };
}

async function timeRuns(runs, fn) {
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    const engine = await fn();
    samples.push(performance.now() - t);
    engine.dispose();
  }
  return stats(samples);
}

const base = await createBaseImage({ host });

async function makeTab(setupCode) {
  const tab = await createEngine({ host, base, pool: false });
  tab.eval(setupCode);
  const diff = tab.snapshot({ rebase: false });
  const full = tab.snapshotFull();
  tab.dispose();
  return { diff, full };
}

const small = await makeTab(`
  document.body.innerHTML = '<button id="btn">Go</button><p>hello</p>';
  globalThis.counter = (() => { let n = 0; return { inc() { return ++n; } }; })();
  document.getElementById('btn').addEventListener('click', () => counter.inc());
  document.getElementById('btn').click();
`);

const fiveMiB = await makeTab(`
  globalThis.state = [];
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const words = 'the quick brown fox jumps over lazy dog seat flight booking cart checkout product price review'.split(' ');
  let approx = 0, i = 0;
  while (approx < 5 * 1024 * 1024) {
    const text = Array.from({ length: 40 }, () => words[Math.floor(rnd() * words.length)]).join(' ');
    state.push({ id: i, text, price: Math.floor(rnd() * 100000) / 100 });
    approx += text.length + 40; i++;
  }
`);

const results = {};
for (const [label, tab] of [['small', small], ['fiveMiB', fiveMiB]]) {
  results[label] = {
    diffKiB: +(tab.diff.length / 1024).toFixed(1),
    coldRestoreDiff: await timeRuns(15, () => restoreEngine(tab.diff, { host, base, pool: false })),
    coldFork: await timeRuns(15, () => createEngine({ host, base, pool: false })),
  };
  for (const size of [1, 4, 16]) {
    const rssBefore = process.memoryUsage().rss;
    const pool = createPool({ size, host, base });
    const t = performance.now();
    await pool.warmup();
    const warmupMs = performance.now() - t;
    const rssAfter = process.memoryUsage().rss;
    // First restore per pool is pristine (base loaded, diff in place),
    // later ones reuse dirty instances with full overwrite. Report both
    // by running enough cycles that reuse dominates, plus pristine fork
    // measured on a fresh pool below.
    const pooledRestore = await timeRuns(20, () => pool.restore(tab.diff));
    const pooledFork = await timeRuns(20, () => pool.fork());
    results[label][`pool${size}`] = {
      warmupMs: +warmupMs.toFixed(1),
      rssDeltaMiB: +((rssAfter - rssBefore) / 1048576).toFixed(1),
      rssPerInstanceMiB: +(((rssAfter - rssBefore) / size) / 1048576).toFixed(1),
      linearMemoryMiBPerInstance: 16,
      pooledRestore,
      pooledFork,
      poolStats: pool.stats(),
    };
    pool.dispose();
  }
}

// Pristine fork: fresh pool each run, fork is the first checkout.
{
  const samples = [];
  for (let i = 0; i < 10; i++) {
    const pool = createPool({ size: 1, host, base });
    await pool.warmup();
    const t = performance.now();
    const tab = await pool.fork();
    samples.push(performance.now() - t);
    tab.dispose();
    pool.dispose();
  }
  results.pristineFork = stats(samples);
}

console.log(JSON.stringify({
  node: process.version, arch: process.arch, platform: process.platform,
  note: 'warm-process numbers; a cold serverless invocation still pays pool warmup. RSS delta is process-level and noisy, linear memory per instance is exact.',
  baseKiB: +(base.length / 1024).toFixed(1),
  results,
}, null, 2));
process.exit(0);
