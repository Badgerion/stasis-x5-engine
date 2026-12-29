import { readFileSync } from 'node:fs';
import { restoreEngine } from '../src/index.js';

const bytes = readFileSync(process.argv[2]);
const engine = await restoreEngine(bytes, { host: { ping: (s) => 'pong:' + s, add: (a, b) => a + b } });
const before = engine.eval('counter.get()');
engine.eval('document.getElementById("btn").click()');
const after = engine.eval('counter.get()');
console.log(JSON.stringify({ pid: process.pid, before, after, identity: engine.eval('document.getElementById("btn") === btn') }));
process.exit(0);
