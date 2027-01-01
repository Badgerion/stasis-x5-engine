// Repeat native layout measurements on the same captured input or a
// deterministic synthetic CSS-heavy page. Compare across git revisions;
// output hashes catch accidental changes to layout/cascade results.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {nativeLayout} from '../src/index.js';

const argPath=process.argv[2];
const repeats=Number(process.argv[3]||5);
if(!Number.isInteger(repeats)||repeats<1||repeats>100)throw new Error('repeats must be 1–100');
const args=argPath?JSON.parse(fs.readFileSync(argPath,'utf8')):[
  '<!doctype html><style>body{margin:0}'+
  Array.from({length:6000},(_,i)=>'.widget-'+i+
    '{color:#123456;padding:2px;display:block;line-height:20px;'+
    'border:1px solid black;width:40px}').join('')+
  '</style><body>'+Array.from({length:350},(_,i)=>
    '<div class="widget-'+(i*13%6000)+'"><span>label '+i+'</span></div>').join('')+'</body>',
  {width:1200,height:800},{}
];
const times=[];let hash=null,nodes=0;
for(let i=0;i<repeats;i++){
  const start=performance.now();
  const output=nativeLayout(...args);
  times.push(Math.round(performance.now()-start));
  nodes=output.node_count;
  const current=createHash('sha256').update(JSON.stringify(output)).digest('hex');
  if(hash!==null&&hash!==current)throw new Error('layout result changed for identical input');
  hash=current;
}
console.log(JSON.stringify({input:argPath||'synthetic-6000-rules',nodes,milliseconds:times,
 median:times.slice().sort((a,b)=>a-b)[Math.floor(times.length/2)],sha256:hash}));
