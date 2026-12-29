import { readFileSync } from 'node:fs';
import { restoreEngine, decodeSnapshot } from '../src/index.js';

const base = readFileSync(process.argv[2]);
const diff = readFileSync(process.argv[3]);
const engine = await restoreEngine(diff, {
  host: { ping: (s) => 'pong:' + s, add: (a, b) => a + b },
  base,
});
const before = engine.eval('clicks');
engine.eval('document.getElementById("btn").click()');
const after = engine.eval('clicks');
const diffKind = decodeSnapshot(engine.snapshot()).header.kind;
console.log(JSON.stringify({
  pid: process.pid, before, after, diffKind,
  identity: engine.eval('document.getElementById("btn") === btn'),
}));
process.exit(0);
