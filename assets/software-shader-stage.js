// Experimental, standalone affine shader/texture stage. Never advertises WebGL.
// All compiled ASTs, texture resources and framebuffer bytes live in the guest.
(()=>{
'use strict';
const nativeSampleColor=globalThis.__stasisNativeWebGLSampleColor;delete globalThis.__stasisNativeWebGLSampleColor;
const nativeTrace=globalThis.__stasisGraphicsTraceEnabled===true;let nativeTraceCount=0;
const MAX_SOURCE=8192,MAX_TOKENS=2048,MAX_AST=512,MAX_VARS=64,MAX_DEPTH=32;
const MAX_STAGES=4;let liveStages=0;
const MAX_SIDE=2048,MAX_PIXELS=1024*1024,MAX_TEXTURE_BYTES=8*1024*1024,MAX_TEXTURES=32,MAX_PROGRAMS=16,MAX_VERTICES=16384,MAX_WORK=16*1024*1024;
const widths={float:1,vec2:2,vec3:3,vec4:4,mat3:9,sampler2D:0};
const vecTypes=['float','vec2','vec3','vec4'];
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function fail(message){throw new TypeError('unsupported shader stage: '+message);}
function bound(value,min,max){if(!Number.isSafeInteger(value)||value<min||value>max)throw new RangeError('shader stage resource limit');return value;}
function quota(message){throw new DOMException(message,'QuotaExceededError');}
function samplerArrayLength(t){const m=/^sampler2D\[(\d+)\]$/.exec(t);return m?Number(m[1]):0;}
function isVec(t){return t==='float'||t==='vec2'||t==='vec3'||t==='vec4';}
function validId(s){return /^[A-Za-z][A-Za-z0-9_]*$/.test(s)&&!s.startsWith('gl_')&&!s.includes('__')&&!has(widths,s)&&!['main','void','return','attribute','varying','uniform','in','out','precision','lowp','mediump','highp','if','else','true','false','texture','texture2D','sin','cos','floor','for','while','do','switch','const','struct'].includes(s);}
function preprocess(src){
 if(typeof src!=='string'||src.length>MAX_SOURCE)fail('source size');
 src=src.replace(/\/\*[\s\S]*?\*\//g,' ').replace(/\/\/[^\r\n]*/g,' ');
 // Bounded object-like GLSL preprocessor. Pixi generates GL_ES conditional
 // aliases (in/out/texture/finalColor) and a SHADER_NAME macro. Process
 // identifier tokens rather than treating app-specific strings as shaders.
 const macros=new Map([['GL_ES','1']]),conditions=[];let active=true,body=[],version=false;
 function expand(text,depth=0){if(depth>8)fail('macro recursion');return text.replace(/[A-Za-z_][A-Za-z0-9_]*/g,name=>macros.has(name)?expand(macros.get(name),depth+1):name);}
 for(const line of src.split(/\r?\n/)){
  const d=line.trim();if(!d.startsWith('#')){if(active)body.push(expand(line));continue;}
  let m=/^#\s*version\s+(?:100|300\s+es)\s*$/.exec(d);if(m){if(version||conditions.length||body.some(x=>x.trim()))fail('version position');version=true;continue;}
  m=/^#\s*(ifdef|ifndef)\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(d);if(m){if(conditions.length>=8)fail('preprocessor nesting');const selected=macros.has(m[2])===(m[1]==='ifdef');conditions.push({parent:active,selected,otherwise:false});active=active&&selected;continue;}
  if(/^#\s*else\s*$/.test(d)){const c=conditions.at(-1);if(!c||c.otherwise)fail('preprocessor else');c.otherwise=true;active=c.parent&&!c.selected;continue;}
  if(/^#\s*endif\s*$/.test(d)){const c=conditions.pop();if(!c)fail('preprocessor endif');active=c.parent;continue;}
  if(!active)continue;
  m=/^#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z0-9_ .+*\/-]{1,128})\s*$/.exec(d);if(m){if(macros.size>=32&&!macros.has(m[1]))fail('macro quota');if(m[1]==='GL_ES')fail('immutable built-in macro');macros.set(m[1],m[2].trim());continue;}
  fail('preprocessor directive');
 }
 if(conditions.length)fail('unterminated preprocessor condition');const out=body.join('\n');if(out.length>MAX_SOURCE)fail('preprocessor size');return out;
}
function tokens(src){
 src=preprocess(src);
 const out=[];let i=0;
 while(i<src.length){if(/\s/.test(src[i])){i++;continue;}const m=/^(?:[A-Za-z_][A-Za-z0-9_]*|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?|[+*\/-]=|==|!=|<=|>=|[<>]|[{}\[\]();,.=+*\/-])/.exec(src.slice(i));if(!m)fail('token');out.push(m[0]);i+=m[0].length;if(out.length>MAX_TOKENS)fail('token quota');}
 return out;
}
function swizzle(t,s,write=false){if(!isVec(t)||t==='float'||!s.length||s.length>4)fail('swizzle type');const set=['xyzw','rgba','stpq'].find(x=>[...s].every(c=>x.includes(c)));if(!set)fail('swizzle alphabet');const ix=[...s].map(c=>set.indexOf(c));if(ix.some(i=>i>=widths[t])||(write&&new Set(ix).size!==ix.length))fail('swizzle index');return ix;}
function arithmetic(a,b,op){
 if(['==','!=','<','<=','>','>='].includes(op)){if(a==='float'&&b==='float')return 'bool';fail('comparison operands');}
 if(op==='*'&&a==='mat3'&&(b==='mat3'||b==='vec3'))return b;
 if(op==='*'&&b==='mat3'&&a==='float'||op==='*'&&a==='mat3'&&b==='float')return 'mat3';
 if((op==='+'||op==='-')&&a==='mat3'&&b==='mat3')return 'mat3';
 if(isVec(a)&&isVec(b)&&(a===b||a==='float'||b==='float'))return a==='float'?b:a;
 fail('arithmetic operands '+a+' '+op+' '+b);
}
function compile(source,stage){
 const ts=tokens(source);let vars=Object.create(null);const functions=Object.create(null),inputs=Object.create(null),outputs=Object.create(null),uniforms=Object.create(null),stmts=[];
 let i=0,nodes=0,depth=0;
 const peek=()=>ts[i],take=()=>ts[i++],expect=t=>{if(take()!==t)fail('expected '+t);};
 const node=o=>{if(++nodes>MAX_AST)fail('AST quota');return o;};
 const decl=(name,t,mode)=>{if(!validId(name)||has(vars,name)||has(functions,name)||Object.keys(vars).length>=MAX_VARS)fail('declaration');vars[name]={t,mode,initialized:mode==='in'||mode==='uniform',written:false};};
 if(stage==='vertex')vars.gl_Position={t:'vec4',mode:'out',initialized:false,written:false};
 else vars.gl_FragColor={t:'vec4',mode:'out',initialized:false,written:false};
 function primary(){
  if(++depth>MAX_DEPTH)fail('expression depth');let n,t=take();
  if(t==='('){n=expr(0);expect(')');}
  else if(t==='+'||t==='-'){const a=primary();if(!isVec(a.t)&&a.t!=='mat3')fail('unary type');n=node({k:'unary',t:a.t,op:t,a});}
  else if(t!==undefined&&/^(?:\d|\.\d)/.test(t)){const v=Number(t);if(!Number.isFinite(v))fail('nonfinite literal');n=node({k:'literal',t:'float',v});}
  else if(t!==undefined&&peek()==='('){
    take();const args=[];if(peek()!==')'){for(;;){args.push(expr(0));if(peek()!==',')break;take();}}expect(')');
    if(['sin','cos','floor'].includes(t)){if(args.length!==1||!isVec(args[0].t))fail('math function arguments');n=node({k:'math',t:args[0].t,op:t,a:args[0]});}
    else if(has(functions,t)){const f=functions[t];if(args.length!==f.params.length||args.some((a,i)=>a.t!==f.params[i].t))fail('helper arguments');n=node({k:'call',t:f.t,fn:f,args});}
    else if(t==='texture'||t==='texture2D'){if(stage!=='fragment'||args.length!==2||args[0].t!=='sampler2D'||args[1].t!=='vec2')fail('texture arguments');n=node({k:'sample',t:'vec4',args});}
    else if(isVec(t)||t==='mat3'){
      if(!args.length||args.some(a=>!isVec(a.t)))fail('constructor arguments');
      const size=widths[t],total=args.reduce((x,a)=>x+widths[a.t],0);
      if(!(args.length===1&&args[0].t==='float')&&total!==size)fail('constructor width');
      if(t==='float'&&args.length!==1)fail('float constructor');n=node({k:'construct',t,args});
    }else fail('function '+t);
  }else if(t!==undefined&&has(vars,t)&&vars[t].initialized){n=node({k:'variable',t:vars[t].t,name:t});}
  else fail('undefined or uninitialized expression '+String(t));
  while(peek()==='.'||peek()==='[') {if(take()==='.') {const ix=swizzle(n.t,take()||'');n=node({k:'swizzle',t:vecTypes[ix.length-1],a:n,ix});}else{const count=samplerArrayLength(n.t),index=take();if(!count||!/^\d+$/.test(index)||Number(index)>=count)fail('sampler array index');expect(']');n=node({k:'index',t:'sampler2D',a:n,index:Number(index)});}}
  depth--;return n;
 }
 const priority={'==':0,'!=':0,'<':0,'<=':0,'>':0,'>=':0,'+':1,'-':1,'*':2,'/':2};
 function expr(min){let a=primary();while(has(priority,peek())&&priority[peek()]>=min){const op=take(),b=expr(priority[op]+1);a=node({k:'binary',t:arithmetic(a.t,b.t,op),op,a,b});}return a;}
 while(peek()!=='void'){
  let mode=take();
  if(isVec(mode)||mode==='mat3'){
    const t=mode,name=take();if(!validId(name)||has(functions,name)||has(vars,name)||Object.keys(functions).length>=8)fail('helper declaration');
    expect('(');const globalVars=vars;vars=Object.create(null);const params=[];
    if(peek()!==')')for(;;){const pt=take(),pn=take();if(!isVec(pt)&&pt!=='mat3'||params.length>=8)fail('helper parameter');decl(pn,pt,'in');params.push({name:pn,t:pt});if(peek()!==',')break;take();}
    expect(')');expect('{');expect('return');const a=expr(0);if(a.t!==t)fail('helper return type');expect(';');expect('}');vars=globalVars;functions[name]=node({t,params,a});continue;
  }if(mode==='precision'){if(!['lowp','mediump','highp'].includes(take())||take()!=='float')fail('precision');expect(';');continue;}
  if(mode==='attribute'&&stage==='vertex')mode='in';if(mode==='varying')mode=stage==='vertex'?'out':'in';
  if(!['in','out','uniform'].includes(mode))fail('global declaration');
  let t=take();if(['lowp','mediump','highp'].includes(t))t=take();
  if(!has(widths,t)||mode!=='uniform'&&!isVec(t))fail('global type');
  if(t==='sampler2D'&&(mode!=='uniform'||stage!=='fragment'))fail('sampler declaration');
  const name=take();if(peek()==='['){if(mode!=='uniform'||t!=='sampler2D')fail('only sampler uniform arrays');take();const size=take();if(!/^\d+$/.test(size)||Number(size)<1||Number(size)>16)fail('sampler array size');expect(']');t='sampler2D['+Number(size)+']';}
  decl(name,t,mode);expect(';');(mode==='in'?inputs:mode==='out'?outputs:uniforms)[name]=t;
 }
 expect('void');expect('main');expect('(');if(peek()==='void')take();expect(')');expect('{');
 function statement(conditionalDepth=0){
  if(i>=ts.length)fail('unterminated main');let name=take();
  if(name==='if'){
    if(conditionalDepth>=MAX_DEPTH)fail('conditional depth');expect('(');const condition=expr(0);if(condition.t!=='bool')fail('conditional type');expect(')');expect('{');
    const before=Object.fromEntries(Object.entries(vars).map(([k,v])=>[k,v.initialized]));
    const body=[];while(peek()!=='}')body.push(statement(conditionalDepth+1));expect('}');
    const afterBody=Object.fromEntries(Object.entries(vars).map(([k,v])=>[k,v.initialized]));
    for(const k of Object.keys(vars))vars[k].initialized=before[k];
    const otherwise=[];if(peek()==='else'){take();if(peek()==='{'){take();while(peek()!=='}')otherwise.push(statement(conditionalDepth+1));expect('}');}else otherwise.push(statement(conditionalDepth+1));}
    for(const k of Object.keys(vars))vars[k].initialized=vars[k].initialized&&afterBody[k];
    return node({condition,body,otherwise});
  }
  if(has(widths,name)&&name!=='sampler2D'){
    if(conditionalDepth)fail('conditional local declaration');const t=name;name=take();decl(name,t,'local');if(peek()===';'){take();return node({declare:name});}expect('=');const a=expr(0);if(a.t!==t)fail('local initializer type');expect(';');vars[name].initialized=true;return node({name,a,ix:null});
  }
  const v=vars[name];if(!v||!['local','out'].includes(v.mode))fail('assignment target');
  let ix=null;if(peek()==='.') {take();ix=swizzle(v.t,take()||'',true);if(!v.initialized)fail('partial uninitialized assignment');}
  const op=take();if(!['=','+=','-=','*=','/='].includes(op))fail('assignment operator');
  let a=expr(0),target=ix?vecTypes[ix.length-1]:v.t;
  if(op!=='='){if(!v.initialized)fail('compound uninitialized assignment');let l=node({k:'variable',t:v.t,name});if(ix)l=node({k:'swizzle',t:target,a:l,ix});a=node({k:'binary',op:op[0],t:arithmetic(target,a.t,op[0]),a:l,b:a});}
  if(a.t!==target)fail('assignment type');expect(';');v.initialized=true;v.written=true;return node({name,a,ix});
 }
 while(peek()!=='}')stmts.push(statement());
 expect('}');if(i!==ts.length)fail('trailing source');
 const result=stage==='vertex'?'gl_Position':Object.keys(outputs).length===1?Object.keys(outputs)[0]:'gl_FragColor';
 if((!vars[result]?.initialized&&!(stage==='fragment'&&vars[result]?.written))||vars[result].t!=='vec4'||stage==='fragment'&&Object.keys(outputs).length>1||stage==='fragment'&&result!=='gl_FragColor'&&vars.gl_FragColor.initialized)fail('stage output');
 if(stage==='vertex'&&Object.keys(outputs).some(n=>!vars[n].initialized))fail('varying not written');
 return {inputs,outputs,uniforms,stmts,result};
}
function numeric(t,value){const n=widths[t];if(t==='float'){if(typeof value!=='number'||!Number.isFinite(value))fail('float input');return value;}if(!Array.isArray(value)&&!ArrayBuffer.isView(value)||value.length!==n)fail('input width');const a=Array.from(value);if(a.some(x=>typeof x!=='number'||!Number.isFinite(x)))fail('input value');return a;}
function computeBinary(op,a,b,at,bt){
 if(op==='==')return a===b;if(op==='!=')return a!==b;if(op==='<')return a<b;if(op==='<=')return a<=b;if(op==='>')return a>b;if(op==='>=')return a>=b;
 if(op==='*'&&at==='mat3'&&(bt==='mat3'||bt==='vec3')){
  const cols=bt==='mat3'?3:1,out=[];for(let c=0;c<cols;c++)for(let r=0;r<3;r++)out.push(a[r]*b[c*3]+a[3+r]*b[c*3+1]+a[6+r]*b[c*3+2]);return out;
 }
 const fn=(x,y)=>op==='+'?x+y:op==='-'?x-y:op==='*'?x*y:x/y;
 if(typeof a==='number'&&typeof b==='number')return fn(a,b);
 const n=typeof a==='number'?b.length:a.length,out=[];for(let i=0;i<n;i++)out.push(fn(typeof a==='number'?a:a[i],typeof b==='number'?b:b[i]));return out;
}
// Build only closures over validated typed AST nodes. No eval/codegen from
// shader input. Each expression carries a conservative executed-node cost;
// charge once per evaluated expression/branch rather than once per AST node.
function buildExecutor(compiled){
 const helpers=new Map();
 const union=xs=>{const out=new Set();for(const x of xs)for(const d of x.deps)out.add(d);return out;};
 const build=n=>{
  let fn,cost=1,deps=new Set(),pure=true;
  if(n.k==='literal')fn=()=>n.v;
  else if(n.k==='variable'){const name=n.name;deps.add(name);fn=env=>env[name];}
  else if(n.k==='unary'){const a=build(n.a);cost+=a.cost;deps=a.deps;pure=a.pure;fn=n.op==='+'?a.fn:(env,sample)=>{const v=a.fn(env,sample);return typeof v==='number'?-v:v.map(x=>-x);};}
  else if(n.k==='binary'){const a=build(n.a),b=build(n.b),op=n.op,at=n.a.t,bt=n.b.t;cost+=a.cost+b.cost;deps=union([a,b]);pure=a.pure&&b.pure;
   if(at==='float'&&bt==='float'){const operation=op==='+'?(x,y)=>x+y:op==='-'?(x,y)=>x-y:op==='*'?(x,y)=>x*y:op==='/'?(x,y)=>x/y:op==='=='?(x,y)=>x===y:op==='!='?(x,y)=>x!==y:op==='<'?(x,y)=>x<y:op==='<='?(x,y)=>x<=y:op==='>'?(x,y)=>x>y:(x,y)=>x>=y;fn=(env,sample)=>operation(a.fn(env,sample),b.fn(env,sample));}
   else fn=(env,sample)=>computeBinary(op,a.fn(env,sample),b.fn(env,sample),at,bt);
  }
  else if(n.k==='swizzle'){const a=build(n.a),ix=n.ix;cost+=a.cost;deps=a.deps;pure=a.pure;fn=ix.length===1?(env,sample)=>a.fn(env,sample)[ix[0]]:(env,sample)=>{const v=a.fn(env,sample);return ix.map(i=>v[i]);};}
  else if(n.k==='construct'){const args=n.args.map(build),t=n.t;cost+=args.reduce((x,a)=>x+a.cost,0);deps=union(args);pure=args.every(a=>a.pure);if(t==='float')fn=args[0].fn;
   else if(args.length===1&&n.args[0].t==='float'){const a=args[0];fn=(env,sample)=>{const x=a.fn(env,sample);return t==='mat3'?[x,0,0,0,x,0,0,0,x]:Array(widths[t]).fill(x);};}
   else fn=(env,sample)=>{const out=[];for(const a of args){const v=a.fn(env,sample);if(typeof v==='number')out.push(v);else for(let i=0;i<v.length;i++)out.push(v[i]);}return out;};
  }
  else if(n.k==='math'){const a=build(n.a),op=n.op==='sin'?Math.sin:n.op==='cos'?Math.cos:Math.floor;cost+=a.cost;deps=a.deps;pure=a.pure;fn=(env,sample)=>{const v=a.fn(env,sample);return typeof v==='number'?op(v):v.map(op);};}
  else if(n.k==='call'){const args=n.args.map(build);let helper=helpers.get(n.fn);if(!helper){helper=build(n.fn.a);helpers.set(n.fn,helper);}cost+=helper.cost+args.reduce((x,a)=>x+a.cost,0);deps=union(args);pure=helper.pure&&args.every(a=>a.pure);const params=n.fn.params;fn=(env,sample)=>{const local=Object.create(null);for(let i=0;i<params.length;i++)local[params[i].name]=checkedValue(params[i].t,args[i].fn(env,sample));return helper.fn(local,sample);};}
  else if(n.k==='index'){const a=build(n.a),index=n.index;cost+=a.cost;deps=a.deps;pure=a.pure;fn=(env,sample)=>a.fn(env,sample)[index];}
  else if(n.k==='sample'){const a=build(n.args[0]),b=build(n.args[1]);cost+=a.cost+b.cost;deps=union([a,b]);pure=false;fn=(env,sample)=>sample(a.fn(env,sample),b.fn(env,sample));}
  else fail('AST operation');
  if(cost>MAX_WORK)quota('shader expanded expression budget');return {fn,cost,deps,pure};
 };
 // Recognize a monotonic else-if comparison chain over one immutable
 // scalar input/uniform. Choosing the same first true predicate by binary
 // search is exact (including NaN: all ordered comparisons are false), not
 // a guess from interpolated values. Charge original logical comparisons.
 function orderedChain(s){
  const thresholds=[],bodies=[],costs=[];let cursor=s,name=null,op=null,otherwise=[];
  while(cursor?.condition){const c=cursor.condition;if(c.k!=='binary'||!['<','<='].includes(c.op)||c.a.k!=='variable'||c.a.t!=='float'||c.b.k!=='literal')return null;
   if(name===null){name=c.a.name;op=c.op;if(!has(compiled.inputs,name)&&!has(compiled.uniforms,name))return null;}
   if(c.a.name!==name||c.op!==op||thresholds.length&&c.b.v<=thresholds.at(-1))return null;
   thresholds.push(c.b.v);bodies.push(cursor.body);costs.push(build(c).cost);
   if(cursor.otherwise.length===1&&cursor.otherwise[0].condition)cursor=cursor.otherwise[0];else{otherwise=cursor.otherwise;break;}
  }
  if(thresholds.length<3)return null;
  const blocks=[...bodies.map(buildBlock),buildBlock(otherwise)],prefix=[0];for(const c of costs)prefix.push(prefix.at(-1)+c);
  const select=value=>{let lo=0,hi=thresholds.length;while(lo<hi){const mid=(lo+hi)>>1,yes=op==='<'?value<thresholds[mid]:value<=thresholds[mid];if(yes)hi=mid;else lo=mid+1;}return lo;};
  const choose=(env,charge)=>{const i=select(env[name]);charge(prefix[Math.min(i+1,thresholds.length)]);return blocks[i];};
  return {switchName:name,choose,run:(env,charge,sample)=>runBlock(choose(env,charge),env,charge,sample)};
 }
 function buildBlock(stmts){return stmts.map(s=>{
  if(s.declare)return {run:env=>{env[s.declare]=undefined;}};
  if(s.condition){const ordered=orderedChain(s);if(ordered)return ordered;const c=build(s.condition),yes=buildBlock(s.body),no=buildBlock(s.otherwise);return {condition:c,yes,no,run:(env,charge,sample)=>{charge(c.cost);runBlock(c.fn(env,sample)?yes:no,env,charge,sample);}};}
  const a=build(s.a),name=s.name,ix=s.ix,t=s.a.t;return {run:(env,charge,sample)=>{charge(a.cost);const v=checkedValue(t,a.fn(env,sample));if(ix){const arr=env[name].slice();if(ix.length===1)arr[ix[0]]=v;else for(let i=0;i<ix.length;i++)arr[ix[i]]=v[i];env[name]=arr;}else env[name]=v;}};
 });}
 function runBlock(block,env,charge,sample){for(let i=0;i<block.length;i++)block[i].run(env,charge,sample);}
 const block=buildBlock(compiled.stmts);
 // Only branches depending exclusively on immutable uniforms or genuinely
 // constant vertex varyings may be evaluated once per triangle. Locals, samples
 // and varying inputs with unequal endpoints are never speculated away.
 function prepare(env,names,charge=()=>{}){const specialize=b=>{const out=[];for(const s of b){if(s.switchName&&names.has(s.switchName)){out.push(...specialize(s.choose(env,charge)));}else if(s.condition&&s.condition.pure&&[...s.condition.deps].every(n=>names.has(n))){charge(s.condition.cost);out.push(...specialize(s.condition.fn(env,null)?s.yes:s.no));}else out.push(s);}return out;};return specialize(block);}
 function execute(env,charge,sample,plan){env[compiled.result]=undefined;runBlock(plan||block,env,charge,sample);const result=env[compiled.result];if(result===undefined)fail('undefined fragment output for this execution path');return result;}
 return {execute,prepare};
}
function checkedValue(t,value){if(t==='float'){if(typeof value!=='number'||!Number.isFinite(value))fail('invalid scalar shader result');return value;}const n=widths[t];if(!Array.isArray(value)||value.length!==n)fail('invalid vector shader result');for(let i=0;i<n;i++)if(typeof value[i]!=='number'||!Number.isFinite(value[i]))fail('invalid vector shader result');return value;}
function run(compiled,env,consume,sample,plan){return compiled.executor.execute(env,consume,sample,plan);}
// Recognize a complete, validated fragment expression, never an application
// name or shader source string. Every branch writes one local from a constant
// index of the same sampler array and UV input. The sole final output is that
// sample multiplied componentwise by the same immutable RGBA varying.
function samplerColorPlan(f){
 const stmts=f.stmts;if(stmts.length!==3||!stmts[0].declare)return null;
 const local=stmts[0].declare,last=stmts[2],mul=last.a;
 if(last.name!==f.result||last.ix||mul?.k!=='binary'||mul.op!=='*'||mul.t!=='vec4'||mul.a.k!=='variable'||mul.a.name!==local||mul.b.k!=='variable'||f.inputs[mul.b.name]!=='vec4')return null;
 const thresholds=[],indices=[];let name=null,uv=null,sampler=null,inclusive=false,cursor=stmts[1];
 const sampleIndex=body=>{if(body.length!==1)return false;const s=body[0],expr=s.a;if(s.name!==local||s.ix||expr?.k!=='sample')return false;
  const [tex,coord]=expr.args;if(tex.k!=='index'||tex.a.k!=='variable'||!samplerArrayLength(f.uniforms[tex.a.name])||coord.k!=='variable'||f.inputs[coord.name]!=='vec2')return false;
  if(sampler===null){sampler=tex.a.name;uv=coord.name;}if(sampler!==tex.a.name||uv!==coord.name)return false;indices.push(tex.index);return true;};
 for(;;){const cond=cursor?.condition;if(!cond||cond.k!=='binary'||!['<','<='].includes(cond.op)||cond.a.k!=='variable'||f.inputs[cond.a.name]!=='float'||cond.b.k!=='literal')return null;
  if(name===null){name=cond.a.name;inclusive=cond.op==='<=';}if(name!==cond.a.name||inclusive!==(cond.op==='<=')||thresholds.length&&cond.b.v<=thresholds.at(-1)||thresholds.length>=15||!sampleIndex(cursor.body))return null;
  thresholds.push(cond.b.v);if(cursor.otherwise.length===1&&cursor.otherwise[0].condition)cursor=cursor.otherwise[0];else{if(!sampleIndex(cursor.otherwise))return null;break;}
 }
 return {name,uv,color:mul.b.name,sampler,inclusive,thresholds,indices};
}
const nativeBlendCodes=['zero','one','src-alpha','one-minus-src-alpha','dst-alpha','one-minus-dst-alpha','src-color','one-minus-src-color','dst-color','one-minus-dst-color'];
function drawNativeSampleColor(plan,points,fe,target,next,W,H,viewport,scissor,state,remainingWork){
 if(typeof nativeSampleColor!=='function'||!plan||state.stencil||state.depth)return false;
 const blend=state.blend?state.blend.map(x=>nativeBlendCodes.indexOf(x)):[-1,-1,-1,-1];if(state.blend&&blend.some(x=>x<0))return false;
 const tex=fe[plan.sampler];if(!Array.isArray(tex)||tex.some(t=>t===target))return false;
 const colorMask=Array.from({length:4},(_,i)=>state.colorMask?.[i]!==false?1<<i:0).reduce((a,b)=>a|b,0);
 const descriptors=[],buffers=[];for(const t of tex){const filter=['nearest','linear'].indexOf(t.options.filter),ws=['clamp','repeat','mirror'].indexOf(t.options.wrapS),wt=['clamp','repeat','mirror'].indexOf(t.options.wrapT);if(filter<0||ws<0||wt<0)return false;descriptors.push(t.w,t.h,filter,ws,wt,t.data.byteOffset);buffers.push(t.data.buffer);}
 const vertex=new Float64Array(points.length*10);for(let i=0;i<points.length;i++){const p=points[i],uv=p.varying[plan.uv],c=p.varying[plan.color];vertex.set([p.x,p.y,p.z,uv[0],uv[1],c[0],c[1],c[2],c[3],p.varying[plan.name]],i*10);}
 const meta=new Float64Array([W,H,...viewport,...scissor,state.opaque?1:0,colorMask,...blend,plan.inclusive?1:0,plan.thresholds.length,tex.length,remainingWork,...plan.thresholds,...plan.indices,...descriptors]);
 const rendered=nativeSampleColor(meta.buffer,next.buffer,vertex.buffer,buffers)===true;
 if(rendered&&nativeTrace&&nativeTraceCount++<12){const message={name:'native sampler-color raster',detail:String(points.length)+' vertices '+W+'x'+H};try{if(typeof globalThis.WorkerGlobalScope==='function'&&globalThis instanceof WorkerGlobalScope)globalThis.postMessage({__stasisGraphicsTrace:message});else{const log=globalThis.__stasisGraphicsTraceLog??=[];if(log.length<200)log.push(message);}}catch(_){}}
 return rendered;
}
function create(width,height){
 width=bound(width,0,MAX_SIDE);height=bound(height,0,MAX_SIDE);if(width*height>MAX_PIXELS)quota('shader framebuffer pixels');if(liveStages>=MAX_STAGES)quota('shader stage count');
 let disposed=false,pixels=new Uint8Array(width*height*4),textureBytes=0;const textures=new Map(),programs=new Map();
 function own(map,id){if(!map.has(id))throw new TypeError('foreign or deleted shader stage resource');return map.get(id);}
 const targetInfo=id=>id===undefined||id===null?{w:width,h:height,data:pixels}:own(textures,id);
 const rectState=(r,w,h)=>{if(r===undefined)return [0,0,w,h];if(!Array.isArray(r)||r.length!==4)fail('rectangle state');return r.map((v,i)=>bound(v,i<2?-MAX_SIDE:0,MAX_SIDE));};
 const sanitizeOptions=o=>{const filter=o?.filter??'nearest',wrapS=o?.wrapS??'clamp',wrapT=o?.wrapT??'clamp';if(!['nearest','linear'].includes(filter)||!['clamp','repeat','mirror'].includes(wrapS)||!['clamp','repeat','mirror'].includes(wrapT))fail('texture sample parameters');return {filter,wrapS,wrapT};};
 const api={
  resize(w,h,apply=true){w=bound(w,0,MAX_SIDE);h=bound(h,0,MAX_SIDE);if(w*h>MAX_PIXELS)quota('shader framebuffer pixels');if(apply){width=w;height=h;pixels=new Uint8Array(w*h*4);}},
  compile(vertex,fragment){if(programs.size>=MAX_PROGRAMS)quota('shader program count');const v=compile(vertex,'vertex'),f=compile(fragment,'fragment');for(const [name,type] of Object.entries(f.inputs))if(v.outputs[name]!==type)fail('varying link '+name);for(const [name,type] of Object.entries(f.uniforms))if(has(v.uniforms,name)&&v.uniforms[name]!==type)fail('uniform link '+name);v.executor=buildExecutor(v);f.executor=buildExecutor(f);f.nativePlan=samplerColorPlan(f);const id=Object.freeze({});programs.set(id,{v,f});return id;},
  deleteProgram(id){own(programs,id);programs.delete(id);},
  uploadRGBA(w,h,data,options){w=bound(w,1,MAX_SIDE);h=bound(h,1,MAX_SIDE);const len=w*h*4;if(textures.size>=MAX_TEXTURES||textureBytes+len>MAX_TEXTURE_BYTES)quota('shader texture quota');if(!(data instanceof Uint8Array)||data.length!==len)throw new TypeError('expected exact RGBA byte view');const id=Object.freeze({});textures.set(id,{w,h,data:data.slice(),options:sanitizeOptions(options)});textureBytes+=len;return id;},
  updateRGBA(id,data){const t=own(textures,id);if(!(data instanceof Uint8Array)||data.length!==t.data.length)throw new TypeError('expected exact RGBA byte view');t.data=data.slice();},
  replaceRGBA(id,w,h,data){const t=own(textures,id);w=bound(w,1,MAX_SIDE);h=bound(h,1,MAX_SIDE);const len=w*h*4;if(textureBytes-t.data.length+len>MAX_TEXTURE_BYTES)quota('shader texture quota');if(!(data instanceof Uint8Array)||data.length!==len)throw new TypeError('expected exact RGBA byte view');const copy=data.slice();textureBytes+=len-t.data.length;t.w=w;t.h=h;t.data=copy;},
  patchRGBA(id,x,y,w,h,data){const t=own(textures,id);x=bound(x,0,t.w);y=bound(y,0,t.h);w=bound(w,0,t.w-x);h=bound(h,0,t.h-y);if(!(data instanceof Uint8Array)||data.length!==w*h*4)throw new TypeError('expected exact RGBA byte view');for(let row=0;row<h;row++)t.data.set(data.subarray(row*w*4,(row+1)*w*4),4*((y+row)*t.w+x));},
  textureOptions(id,options){own(textures,id).options=sanitizeOptions(options);},
  deleteTexture(id){textureBytes-=own(textures,id).data.length;textures.delete(id);},
  clear(r=0,g=0,b=0,a=0,state={}){const rgba=[r,g,b,a].map(x=>{if(typeof x!=='number'||!Number.isFinite(x))throw new TypeError('invalid color');return Math.round(Math.max(0,Math.min(1,x))*255);});const target=targetInfo(state.target),clip=rectState(state.scissor,target.w,target.h);for(let y=Math.max(0,clip[1]);y<Math.min(target.h,clip[1]+clip[3]);y++)for(let x=Math.max(0,clip[0]);x<Math.min(target.w,clip[0]+clip[2]);x++){const i=4*(y*target.w+x);for(let c=0;c<4;c++)if(state.colorMask?.[c]!==false)target.data[i+c]=rgba[c];if(state.opaque)target.data[i+3]=255;}},
  drawTriangles(id,attributes,uniforms={},samplers={},state={}){
   const {v,f}=own(programs,id),target=targetInfo(state.target),W=target.w,H=target.h,viewport=rectState(state.viewport,W,H),scissor=rectState(state.scissor,W,H);if(W*H>MAX_PIXELS)quota('shader render target pixels');if(state.blend!==undefined&&(!Array.isArray(state.blend)||state.blend.length!==4))fail('blend state');let budget=MAX_WORK;const consume=(amount=1)=>{budget-=amount;if(budget<0)quota('shader execution quota');};
   // Keep texture sampling arithmetic identical, but do not instantiate
   // wrap/texel closures or four temporary texel arrays for every sample.
   const wrap=(i,n,mode)=>{if(mode==='clamp')return Math.max(0,Math.min(n-1,i));if(mode==='repeat')return ((i%n)+n)%n;const m=((i%(2*n))+2*n)%(2*n);return m<n?m:2*n-1-m;};
   const sample=(texture,uv)=>{
    const t=texture;if(!t||t===target||!Number.isFinite(uv[0])||!Number.isFinite(uv[1]))fail('texture coordinates or framebuffer feedback');
    const data=t.data,w=t.w,h=t.h,options=t.options,wrapS=options.wrapS,wrapT=options.wrapT;
    if(options.filter==='nearest'){const i=4*(wrap(Math.floor(uv[1]*h),h,wrapT)*w+wrap(Math.floor(uv[0]*w),w,wrapS));return [data[i]/255,data[i+1]/255,data[i+2]/255,data[i+3]/255];}
    const x=uv[0]*w-.5,y=uv[1]*h-.5,x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0,wx=1-fx,wy=1-fy;
    const l=wrap(x0,w,wrapS),r=wrap(x0+1,w,wrapS),b=wrap(y0,h,wrapT)*w,c=wrap(y0+1,h,wrapT)*w;
    const ia=4*(b+l),ib=4*(b+r),ic=4*(c+l),id=4*(c+r),out=[0,0,0,0];
    for(let i=0;i<4;i++)out[i]=(data[ia+i]/255*wx+data[ib+i]/255*fx)*wy+(data[ic+i]/255*wx+data[id+i]/255*fx)*fy;
    return out;
   };
   function common(shader){const env=Object.create(null);for(const [name,t] of Object.entries(shader.uniforms)){if(t==='sampler2D'||samplerArrayLength(t)){if(!has(samplers,name))fail('missing sampler '+name);const count=samplerArrayLength(t);if(count){const ids=samplers[name];if(!Array.isArray(ids)||ids.length!==count)fail('sampler array bindings');env[name]=Array.from(ids,id=>own(textures,id));}else env[name]=own(textures,samplers[name]);}else{if(!has(uniforms,name))fail('missing uniform '+name);env[name]=numeric(t,uniforms[name]);}}return env;}
   const ve=common(v),fe=common(f),data=Object.create(null),vertexInputs=Object.entries(v.inputs),fragmentInputs=Object.entries(f.inputs);let count=null;
   for(const [name,t] of vertexInputs){const a=attributes[name];if(!has(attributes,name)||!(a instanceof Float32Array)||a.length%widths[t])fail('attribute data '+name);const c=a.length/widths[t];if(count!==null&&count!==c)fail('attribute count');count=c;data[name]=a;}
   count=bound(count??0,0,MAX_VERTICES);if(count%3)fail('triangle vertex count');
   const points=[];for(let i=0;i<count;i++){const env={...ve};for(const [name,t] of vertexInputs){const offset=i*widths[t],a=data[name];env[name]=numeric(t,t==='float'?a[offset]:a.subarray(offset,offset+widths[t]));}const p=run(v,env,consume,sample);if(p[3]!==1||Math.abs(p[2])>1||Math.abs(p[0])>16||Math.abs(p[1])>16)fail('only bounded affine clip coordinates, w=1 and in-volume z');const varying=Object.create(null);for(const [name] of fragmentInputs)varying[name]=env[name];points.push({x:viewport[0]+(p[0]+1)*viewport[2]/2,y:viewport[1]+(p[1]+1)*viewport[3]/2,z:(p[2]+1)/2,varying});}
   const next=target.data.slice(),stencil=state.stencil,depthState=state.depth;
   if(drawNativeSampleColor(f.nativePlan,points,fe,target,next,W,H,viewport,scissor,state,budget)){if(state.target===undefined||state.target===null)pixels=next;else target.data=next;return;}
   if(stencil&&(!(stencil.bytes instanceof Uint8Array)||stencil.bytes.length!==W*H))fail('stencil attachment');if(depthState&&(!(depthState.bytes instanceof Uint32Array)||depthState.bytes.length!==W*H))fail('depth attachment');
   const nextStencil=stencil?.bytes.slice(),nextDepth=depthState?.bytes.slice();
   const compare=(func,a,b)=>func==='always'?true:func==='never'?false:func==='equal'?a===b:func==='not-equal'?a!==b:func==='less'?a<b:func==='less-equal'?a<=b:func==='greater'?a>b:func==='greater-equal'?a>=b:fail('comparison function');
   const applyStencil=(i,op)=>{if(!stencil)return;const old=nextStencil[i],v=op==='keep'?old:op==='zero'?0:op==='replace'?stencil.ref:op==='invert'?255-old:op==='incr'?Math.min(255,old+1):op==='decr'?Math.max(0,old-1):op==='incr-wrap'?(old+1)&255:op==='decr-wrap'?(old-1)&255:fail('stencil operation');nextStencil[i]=(old&~stencil.writeMask)|(v&stencil.writeMask);};
   let raster=0;const edge=(a,b,x,y)=>(x-a.x)*(b.y-a.y)-(y-a.y)*(b.x-a.x);
   const ownsEdge=(a,b,area)=>{if(area>0)[a,b]=[b,a];const dx=b.x-a.x,dy=b.y-a.y;return dy>0||(dy===0&&dx<0);};
   // Shader inputs/uniforms are immutable and run() writes only declared
   // locals and outputs. Reuse the fragment env with explicit clearing of
   // every possible written name, including either arm of a conditional.
   const mutable=new Set([f.result]);function mutableNames(stmts){for(const s of stmts){if(s.condition){mutableNames(s.body);mutableNames(s.otherwise);}else if(s.name)mutable.add(s.name);else if(s.declare)mutable.add(s.declare);}}mutableNames(f.stmts);
   const writes=Array.from(mutable),env={...fe},src=[0,0,0,0],dst=[0,0,0,0],mixed=[0,0,0,0];
   const blendState=state.blend,colorMask=state.colorMask,opaque=state.opaque;
   const factor=(name,i)=>name==='zero'?0:name==='one'?1:name==='src-alpha'?src[3]:name==='one-minus-src-alpha'?1-src[3]:name==='dst-alpha'?dst[3]:name==='one-minus-dst-alpha'?1-dst[3]:name==='src-color'?src[i]:name==='one-minus-src-color'?1-src[i]:name==='dst-color'?dst[i]:name==='one-minus-dst-color'?1-dst[i]:fail('blend factor');
   for(let i=0;i<count;i+=3){
    const a=points[i],b=points[i+1],c=points[i+2],area=edge(a,b,c.x,c.y);if(!area)continue;
    const loX=Math.max(0,viewport[0],scissor[0],Math.floor(Math.min(a.x,b.x,c.x))),hiX=Math.min(W,viewport[0]+viewport[2],scissor[0]+scissor[2],Math.ceil(Math.max(a.x,b.x,c.x))),loY=Math.max(0,viewport[1],scissor[1],Math.floor(Math.min(a.y,b.y,c.y))),hiY=Math.min(H,viewport[1]+viewport[3],scissor[1]+scissor[3],Math.ceil(Math.max(a.y,b.y,c.y)));
    raster+=Math.max(0,hiX-loX)*Math.max(0,hiY-loY);if(raster>MAX_PIXELS*4)quota('shader fragment candidate quota');
    // Keep edge arithmetic in its original multiplication/subtraction
    // order. No incremental floating-point stepping: shared-edge coverage
    // and half-pixel tie handling must remain bit-for-bit the same.
    const abx=b.x-a.x,aby=b.y-a.y,bcx=c.x-b.x,bcy=c.y-b.y,cax=a.x-c.x,cay=a.y-c.y,ea=ownsEdge(b,c,area),eb=ownsEdge(c,a,area),ec=ownsEdge(a,b,area);
    const varyings=fragmentInputs.map(([name,t])=>({name,width:widths[t],a:a.varying[name],b:b.varying[name],c:c.varying[name],value:t==='float'?null:Array(widths[t]).fill(0)}));
    for(let y=loY;y<hiY;y++){
     const py=y+.5,ay=(py-b.y)*bcx,by=(py-c.y)*cax,cy=(py-a.y)*abx,row=y*W;
     for(let x=loX;x<hiX;x++){
      consume();const px=x+.5,wa=((px-b.x)*bcy-ay)/area,wb=((px-c.x)*cay-by)/area,wc=((px-a.x)*aby-cy)/area;
      if(wa<-1e-12||wb<-1e-12||wc<-1e-12||Math.abs(wa)<=1e-12&&!ea||Math.abs(wb)<=1e-12&&!eb||Math.abs(wc)<=1e-12&&!ec)continue;
      const at=row+x;
      if(stencil&&!compare(stencil.func,stencil.ref&stencil.readMask,nextStencil[at]&stencil.readMask)){applyStencil(at,stencil.fail);continue;}
      const z=depthState?Math.round((a.z*wa+b.z*wb+c.z*wc)*depthState.max):0;
      if(depthState&&!compare(depthState.func,z,nextDepth[at])){if(stencil)applyStencil(at,stencil.depthFail);continue;}
      for(let j=0;j<writes.length;j++)env[writes[j]]=undefined;
      for(let j=0;j<varyings.length;j++){
       const item=varyings[j],av=item.a,bv=item.b,cv=item.c;
       if(item.width===1)env[item.name]=av*wa+bv*wb+cv*wc;
       else{const value=item.value;for(let k=0;k<item.width;k++)value[k]=av[k]*wa+bv[k]*wb+cv[k]*wc;env[item.name]=value;}
      }
      let color=run(f,env,consume,sample);if(stencil)applyStencil(at,stencil.pass);if(depthState?.write)nextDepth[at]=z;
      const idx=4*at;
      if(blendState){
       for(let j=0;j<4;j++){src[j]=Math.max(0,Math.min(1,color[j]));dst[j]=next[idx+j]/255;}
       for(let j=0;j<4;j++)mixed[j]=src[j]*factor(blendState[j===3?2:0],j)+dst[j]*factor(blendState[j===3?3:1],j);
       color=mixed;
      }
      for(let j=0;j<4;j++)if(colorMask?.[j]!==false)next[idx+j]=Math.round(Math.max(0,Math.min(1,color[j]))*255);if(opaque)next[idx+3]=255;
     }
    }
   }if(state.target===undefined||state.target===null)pixels=next;else target.data=next;if(stencil)stencil.bytes.set(nextStencil);if(depthState)depthState.bytes.set(nextDepth);
  },
  readRGBA(id){return targetInfo(id).data.slice();},
  dispose(){if(disposed)return;disposed=true;liveStages--;textures.clear();programs.clear();textureBytes=0;pixels=new Uint8Array(0);}
 };
 liveStages++;
 const exposed=Object.create(null);for(const [name,fn] of Object.entries(api))exposed[name]=(...args)=>{if(disposed&&name!=='dispose')throw new DOMException('shader stage disposed','InvalidStateError');return fn(...args);};
 return Object.freeze(exposed);
}
Object.defineProperty(globalThis,'__stasisCreateSoftwareShaderStage',{value:create});
Object.defineProperty(globalThis,'__stasisInspectSoftwareShader',{value:(source,stage)=>{if(stage!=='vertex'&&stage!=='fragment')fail('stage type');const c=compile(source,stage);return Object.freeze({inputs:Object.freeze({...c.inputs}),outputs:Object.freeze({...c.outputs}),uniforms:Object.freeze({...c.uniforms})});}});
})();
