import { readFileSync } from 'node:fs';
import { restoreEngine, NetworkPolicy } from '../src/index.js';
import assert from 'node:assert/strict';

const [file, framework, sequence] = process.argv.slice(2);
const policy = new NetworkPolicy('https://app.example/', 'framework-' + framework);
const tab = await restoreEngine(readFileSync(file), { pool: false });
const read = () => tab.eval(`({
  count: document.querySelector('#count')?.textContent,
  status: document.querySelector('#status')?.textContent,
  width: document.querySelector('#count')?.getBoundingClientRect().width
})`);
async function settle(expect) {
  for (let i = 0; i < 40; i++) {
    if (expect(read())) return;
    await new Promise(r => setTimeout(r, 10));
    tab.tick();
  }
  assert.fail('app did not settle: ' + JSON.stringify(read()));
}
try {
  assert.deepEqual(read(), {count:'2',status:'loading',width:120});
  assert.equal(tab.eval("document.querySelector('#count')===globalThis.__testOriginalButton"), true);
  assert.deepEqual(tab.pendingNetwork(), [{sequence:Number(sequence),state:'leased'}]);
  assert.deepEqual(tab.drainNetwork(policy).requests, []);
  assert.equal(tab.completeNetwork(policy, Number(sequence), {
    status:200,statusText:'OK',headers:[['content-type','application/json']],
    body:Buffer.from('{"label":"restored response"}'),
    url:'https://app.example/items',redirected:false
  }), true);
  await settle(s => s.status === 'restored response');
  assert.deepEqual(read(), {count:'2',status:'restored response',width:120});
  assert.equal(tab.completeNetwork(policy, Number(sequence), 'interrupted'), false);
  tab.eval("document.querySelector('#count').click()");
  await settle(s => s.count === '3');
  assert.deepEqual(read(), {count:'3',status:'restored response',width:130});
  console.log(JSON.stringify({ pid:process.pid, framework, count:3, status:'restored response', width:130 }));
} finally { tab.dispose(); }
