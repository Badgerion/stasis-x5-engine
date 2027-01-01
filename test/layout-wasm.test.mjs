import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const wasm=readFileSync(new URL('../assets/layout.wasm',import.meta.url));
const module=new WebAssembly.Module(wasm);
assert.deepEqual(WebAssembly.Module.imports(module), []);
const {exports:e}=new WebAssembly.Instance(module);
const enc=new TextEncoder(), dec=new TextDecoder();
function layout(args) {
  const bytes=enc.encode(JSON.stringify(args));
  const ptr=e.stasis_layout_alloc(bytes.length);
  assert.ok(ptr);
  try {
    new Uint8Array(e.memory.buffer,ptr,bytes.length).set(bytes);
    e.stasis_layout_call(ptr,bytes.length);
    return JSON.parse(dec.decode(new Uint8Array(e.memory.buffer,e.stasis_layout_result_ptr(),e.stasis_layout_result_len())));
  } finally {e.stasis_layout_free(ptr,bytes.length);}
}
function find(nodes,id) {
  for(const n of nodes) {
    if(n.attributes?.some(([k,v])=>k==='id'&&v===id))return n;
    const child=find(n.children||[],id);
    if(child)return child;
  }
}
test('standalone native HTML and structured layout, same Rust geometry',()=>{
  const viewport={width:800,height:500};
  const a=layout(['<!doctype html><style>body{margin:0}</style><div id=a style="width:100px;height:20px"></div>',viewport,{}]);
  assert.equal(find(a.v.children,'a').geometry.width,100);
  assert.equal(find(a.v.children,'a').geometry.height,20);
  const mutate=nodes=>nodes.map(n=>{
    const node={...n,attributes:n.attributes||[],children:mutate(n.children||[])};
    if(node.attributes?.some(([k,v])=>k==='id'&&v==='a'))node.attributes=node.attributes.map(([k,v])=>[k,k==='style'?'width:30vw;height:80px':v]);
    return node;
  });
  const b=layout([{quirks:a.v.quirks,children:mutate(a.v.children)},viewport,{}]);
  assert.equal(find(b.v.children,'a').geometry.width,240);
  assert.equal(find(b.v.children,'a').geometry.height,80);
  assert.equal(find(b.v.children,'a').computed.width,'30vw');
});
test('controlled stylesheet text and malformed live tree errors',()=>{
  const result=layout(['<!doctype html><link rel=stylesheet href=x.css><div id=a></div>',{width:800,height:500},{stylesheets:{'x.css':'#a{width:70px;height:30px}'}}]);
  assert.equal(find(result.v.children,'a').geometry.width,70);
  assert.equal(result.v.stylesheet_sources['x.css'],'#a{width:70px;height:30px}');
  assert.match(layout([{children:[{kind:'bad'}]}]).e,/invalid live node kind/);
});

test('private parsed stylesheet provider is equivalent to fresh layout across CSS, order, scope and error changes',async()=>{
  const {createNativeLayoutProvider,nativeLayout}=await import('../src/native-layout.js');
  const cached=createNativeLayoutProvider();
  const viewport={width:800,height:500},link='<link rel=stylesheet href=x.css>',dom='<section id=a><span class=x>one</span></section>';
  const css={stylesheets:{'x.css':'#a { display:flex;width:120px; color:red } .x {width:30px}'}};
  const combinations=[
    [link+dom,viewport,css],
    [link+dom.replace('one','two'),viewport,css],
    [link+dom,{width:500,height:400},css],
    [link+dom,viewport,{stylesheets:{'x.css':'#a {display:grid;width:90px} .x {color:blue}'}}],
    ['<style>.x{color:green}</style>'+link+dom,viewport,css],
    [link+'<style>.x{color:purple}</style>'+dom,viewport,css],
    ['<div><template shadowrootmode=open><style>.x{width:40px}</style><span class=x>shadow</span></template></div>'+dom,viewport,{}],
    [dom+'<div><template shadowrootmode=open><style>.x{width:40px}</style><span class=x>shadow</span></template></div>',viewport,{}]
  ];
  for(const args of combinations)assert.deepEqual(cached(...args),nativeLayout(...args));
  assert.throws(()=>cached({children:[{kind:'bad'}]},viewport,{}),/invalid live node kind/);
  assert.deepEqual(cached(...combinations[0]),nativeLayout(...combinations[0]));
});

test('dynamic, small and large virtual viewport units resolve to the embedder viewport',()=>{
  const html='<style>body{margin:0}</style><div id=a style="width:50dvw;height:100dvh"></div><div id=b style="width:20svmin;height:10lvmax"></div>';
  for(const viewport of [{width:800,height:500},{width:400,height:700}]){
    const tree=layout([html,viewport,{}]).v;
    assert.deepEqual([find(tree.children,'a').geometry.width,find(tree.children,'a').geometry.height],[viewport.width/2,viewport.height]);
    assert.deepEqual([find(tree.children,'b').geometry.width,find(tree.children,'b').geometry.height],[Math.min(viewport.width,viewport.height)*.2,Math.max(viewport.width,viewport.height)*.1]);
  }
});

test('compact native style dictionary is lossless, with repeated and distinct styles',()=>{
  const text='abc'.repeat(600),viewport={width:800,height:500};
  const html='<style>body{--long-theme:'+text+';color:blue} .x{color:red}</style>'+
    '<div id=outer>'+Array.from({length:140},(_,i)=>'<div class="'+(i%2?'x':'y')+'" style="margin-left:'+i+'px"><span>word</span></div>').join('')+
    '<div><template shadowrootmode=open><span>shadow</span></template></div><template><i>inert</i></template></div>';
  const full=layout([html,viewport,{}]).v;
  const compact=layout([html,viewport,{compactStyles:true}]).v;
  assert.ok(compact.styleTable?.pairs.length);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(full).length / 3,'wire transfer must actually reduce bytes');
  const table=compact.styleTable;
  const decode=n=>{
    if(n.computedRef!==undefined){
      n.computed=Object.fromEntries(table.styles[n.computedRef].map(id=>table.pairs[id]));
      delete n.computedRef;
    }
    n.children?.forEach(decode);
    if(n.shadow)decode(n.shadow);
    if(n.template)decode(n.template);
  };
  compact.children.forEach(decode);
  delete compact.styleTable;
  assert.deepEqual(compact,full,'style dictionary may not lose geometry, text fragmentation, or declarations');
});

test('Monaco-scale inherited theme variables fit the existing bounded layout wire',()=>{
  const count=1700,nodes=1700;
  const declarations=Array.from({length:count},(_,i)=>['--vscode-theme-color-'+i,'rgba(20, 30, 40, 0.5)']);
  const css=':root{'+declarations.map(([p,v])=>p+':'+v).join(';')+'} .row{display:block;width:90px;height:1px;color:var(--vscode-theme-color-1234)}';
  const html='<style>'+css+'</style><main>'+Array.from({length:nodes},(_,i)=>'<div class=row id=row'+i+'></div>').join('')+'</main>';
  const originalThemeBytes=JSON.stringify(Object.fromEntries(declarations)).length*nodes;
  assert.ok(originalThemeBytes>64*1024*1024,'expanded inherited theme alone would exceed wire ceiling');
  const result=layout([html,{width:800,height:500},{compactStyles:true}]);
  assert.ok(result.v,result.e);
  assert.ok(JSON.stringify(result).length<3*1024*1024,'dictionary must stay comfortably within limit without dropping declarations');
  const row=find(result.v.children,'row1699');
  const table=result.v.styleTable;
  const values=Object.fromEntries(table.styles[row.computedRef].map(i=>table.pairs[i]));
  assert.equal(row.geometry.width,90);
  assert.equal(row.geometry.height,1);
  assert.equal(values['--vscode-theme-color-1699'],'rgba(20, 30, 40, 0.5)');
  assert.equal(values.color,'rgba(20, 30, 40, 0.5)');
  assert.equal(find(result.v.children,'row0').computedRef,row.computedRef,'identical row style encoded once');
});

test('exact live tree cache alternates measured nodes without stale CSS or geometry and bounds retained results',async()=>{
 const {createNativeLayoutProvider,nativeLayout}=await import('../src/native-layout.js');
 const cache=createNativeLayoutProvider(),viewport={width:800,height:500},extras={stylesheets:{'x.css':'#a{width:50vw} #probe{height:20px}'}};
 const link={kind:'element',name:'link',attributes:[['rel','stylesheet'],['href','x.css']],children:[]};
 const make=(probe=false)=>({children:[{kind:'element',name:'html',attributes:[],children:[{kind:'element',name:'head',attributes:[],children:[link]},{kind:'element',name:'body',attributes:[],children:[{kind:'element',name:'div',attributes:[['id','a']],children:probe?[{kind:'element',name:'div',attributes:[['id','probe']],children:[{kind:'text',text:'Measure'}]}]:[]}]}]}]});
 const a=make(),b=make(true);
 const one=cache(a,viewport,extras),two=cache(b,viewport,extras);
 assert.equal(find(one.children,'a').geometry.width,400);
 assert.ok(find(two.children,'probe'));
 // Same exact layout must return fresh transfer objects and restore the
 // original native result, even if a direct caller mutates the last output.
 find(one.children,'a').geometry.width=999;
 const c=cache(make(),viewport,extras);
 assert.equal(find(c.children,'a').geometry.width,400);
 assert.equal(find(c.children,'probe'),undefined);
 assert.notEqual(c,one);
 assert.deepEqual(cache(make(true),viewport,extras),nativeLayout(b,viewport,extras));
 assert.equal(cache.cacheStats().hits,2);
 const narrow=cache(a,{width:400,height:500},extras);
 assert.equal(find(narrow.children,'a').geometry.width,200);
 const changed={stylesheets:{'x.css':'#a{width:99px}'}};
 assert.equal(find(cache(a,viewport,changed).children,'a').geometry.width,99);
 assert.equal(cache.cacheStats().misses,4);
 for(let i=0;i<12;i++)cache(a,{width:600+i,height:500},extras);
 assert.ok(cache.cacheStats().entries<=8);
 assert.ok(cache.cacheStats().bytes<=16*1024*1024);
 const privateCache=createNativeLayoutProvider();
 privateCache(a,viewport,extras);assert.equal(privateCache.cacheStats().hits,0);
 assert.throws(()=>cache({children:[{kind:'bad'}]},viewport,{}),/invalid live node kind/);
 assert.equal(cache.cacheStats().entries,0);
 assert.deepEqual(cache(a,viewport,extras),nativeLayout(a,viewport,extras));
});
