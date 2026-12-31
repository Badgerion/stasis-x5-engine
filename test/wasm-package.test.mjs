import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEngine, restoreEngine, createBaseImage, createPool, decodeHeader, ENGINE_ABI,
} from '../src/index.js';

test('wasm package: snapshot/restore preserves JS state, closures, DOM', async () => {
  const a = await createEngine();
  a.eval('globalThis.c = 41; globalThis.inc = () => ++c; document.body.innerHTML = "<button id=b>hi</button>";');
  a.eval('inc()');
  const snap = a.snapshot();
  assert.equal(decodeHeader(snap).engineAbi, ENGINE_ABI);
  a.dispose();
  const b = await restoreEngine(snap);
  assert.equal(b.eval('c'), 42);
  assert.equal(b.eval('inc()'), 43);
  assert.equal(b.eval('document.querySelector("#b").textContent'), 'hi');
  assert.equal(b.eval("'onclick' in document.querySelector('#b')"), true);
  b.dispose();
});

test('wasm package: base + pagediff fork, host functions', async () => {
  const host = { double: (n) => n * 2 };
  const base = await createBaseImage({ host });
  const tab = await createEngine({ host, base: base });
  tab.eval('globalThis.v = double(21)');
  const diff = tab.snapshot();
  assert.equal(decodeHeader(diff).kind, 'pagediff');
  tab.dispose();
  const revived = await restoreEngine([base, diff], { host });
  assert.equal(revived.eval('v'), 42);
  assert.equal(revived.eval('double(2)'), 4);
  revived.dispose();
  await assert.rejects(() => restoreEngine([base, diff], { host: {} }), /host table/);
});

test('wasm package: pool checkout isolates tenants', async () => {
  const pool = createPool({ size: 2 });
  const base = await createBaseImage();
  const one = await pool.fork(base);
  one.eval('globalThis.secret = "tenant-one"');
  const snap = one.snapshot();
  one.dispose();
  const two = await pool.fork(base);
  assert.equal(two.eval('typeof secret'), 'undefined');
  two.dispose();
  const back = await restoreEngine([base, snap], { pool });
  assert.equal(back.eval('secret'), 'tenant-one');
  back.dispose();
  pool.dispose();
});
