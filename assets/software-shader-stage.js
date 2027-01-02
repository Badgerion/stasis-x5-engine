// Experimental, standalone affine shader/texture stage. Never advertises WebGL.
// All compiled ASTs, texture resources and framebuffer bytes live in the guest.
(()=>{
'use strict';
const nativeSampleColor=globalThis.__stasisNativeWebGLSampleColor;delete globalThis.__stasisNativeWebGLSampleColor;
const nativeTrace=globalThis.__stasisGraphicsTraceEnabled===true;let nativeTraceCount=0;
const MAX_SOURCE=8192,MAX_TOKENS=2048,MAX_AST=512,MAX_VARS=64,MAX_DEPTH=32;
const MAX_STAGES=4;let liveStages=0;
const MAX_SIDE=2048,MAX_PIXELS=1024*1024,MAX_TEXTURE_BYTES=8*1024*1024,MAX_TEXTURES=32,MAX_PROGRAMS=16,MAX_VERTICES=16384,MAX_WORK=16*1024*1024;
const widths={float:1,vec2:2,vec3:3,vec4:4,int:1,uint:1,ivec2:2,ivec3:3,ivec4:4,uvec2:2,uvec3:3,uvec4:4,mat3:9,sampler2D:0};
const STD140_MAX_BLOCK=16384,STD140_MAX_BLOCKS=12;
function std140Shape(t){
 // Supported ES 3.00 scalar/vector/matrix declarations, column-major.
 if(['float','int','uint'].includes(t))return [4,4];
 if(['vec2','ivec2','uvec2'].includes(t))return [8,8];
 if(['vec3','ivec3','uvec3'].includes(t))return [16,12];
 if(['vec4','ivec4','uvec4'].includes(t))return [16,16];
 if(t==='mat3')return [16,48];
 fail('unsupported std140 member type '+t);
}
const align=(n,a)=>Math.ceil(n/a)*a;
const vecTypes=['float','vec2','vec3','vec4'];
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function fail(message){throw new TypeError('unsupported shader stage: '+message);}
function bound(value,min,max){if(!Number.isSafeInteger(value)||value<min||value>max)throw new RangeError('shader stage resource limit');return value;}
function quota(message){throw new DOMException(message,'QuotaExceededError');}
function samplerArrayLength(t){const m=/^sampler2D\[(\d+)\]$/.exec(t);return m?Number(m[1]):0;}
function baseType(t){return t==='int'||/^ivec[234]$/.test(t)?'int':t==='uint'||/^uvec[234]$/.test(t)?'uint':t==='float'||/^vec[234]$/.test(t)?'float':null;}
function isVec(t){return baseType(t)!==null;}
function integerType(t){const b=baseType(t);return b==='int'||b==='uint';}
function vectorType(base,n){return n===1?base:(base==='int'?'ivec':base==='uint'?'uvec':'vec')+n;}
function castScalar(value,base){if(typeof value!=='number'||!Number.isFinite(value))fail('invalid conversion');return base==='int'?value|0:base==='uint'?value>>>0:value;}
function validScalar(value,base){return typeof value==='number'&&Number.isFinite(value)&&(base==='float'||Number.isInteger(value)&&(base==='int'?value>=-2147483648&&value<=2147483647:value>=0&&value<=4294967295));}
function validId(s){return /^[A-Za-z][A-Za-z0-9_]*$/.test(s)&&!s.startsWith('gl_')&&!s.includes('__')&&!has(widths,s)&&!['main','void','return','attribute','varying','uniform','in','out','precision','lowp','mediump','highp','if','else','true','false','texture','texture2D','textureLod','flat','layout','location','std140','sin','cos','floor','for','while','do','switch','const','struct'].includes(s);}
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
 while(i<src.length){if(/\s/.test(src[i])){i++;continue;}const m=/^(?:[A-Za-z_][A-Za-z0-9_]*|0[xX][0-9a-fA-F]+[uU]?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[uU]?|[+*\/-]=|==|!=|<=|>=|<<|>>|[<>%&|^~]|[{}\[\]();,.=+*\/-])/.exec(src.slice(i));if(!m)fail('token');out.push(m[0]);i+=m[0].length;if(out.length>MAX_TOKENS)fail('token quota');}
 return out;
}
function swizzle(t,s,write=false){if(!isVec(t)||widths[t]===1||!s.length||s.length>4)fail('swizzle type');const set=['xyzw','rgba','stpq'].find(x=>[...s].every(c=>x.includes(c)));if(!set)fail('swizzle alphabet');const ix=[...s].map(c=>set.indexOf(c));if(ix.some(i=>i>=widths[t])||(write&&new Set(ix).size!==ix.length))fail('swizzle index');return ix;}
function arithmetic(a,b,op){
 const ab=baseType(a),bb=baseType(b);
 if(['==','!=','<','<=','>','>='].includes(op)){if(ab&&ab===bb&&widths[a]===1&&widths[b]===1)return 'bool';fail('comparison operands');}
 if(op==='*'&&a==='mat3'&&(b==='mat3'||b==='vec3'))return b;
 if(op==='*'&&b==='mat3'&&a==='float'||op==='*'&&a==='mat3'&&b==='float')return 'mat3';
 if((op==='+'||op==='-')&&a==='mat3'&&b==='mat3')return 'mat3';
 if(['<<','>>'].includes(op)){if(integerType(a)&&integerType(b)&&(widths[b]===1||widths[a]===widths[b]))return a;fail('shift operands');}
 if(['&','|','^','%'].includes(op)&&(!integerType(a)||!integerType(b)))fail('integer operator operands');
 if(ab&&ab===bb&&(a===b||widths[a]===1||widths[b]===1))return widths[a]===1?b:a;
 fail('arithmetic operands '+a+' '+op+' '+b);
}
function compile(source,stage){
 const ts=tokens(source);let vars=Object.create(null);const functions=Object.create(null),inputs=Object.create(null),outputs=Object.create(null),uniforms=Object.create(null),blocks=Object.create(null),blockInstances=Object.create(null),flatInputs=[],flatOutputs=[],locations=Object.create(null),stmts=[];
 let i=0,nodes=0,depth=0;
 const peek=()=>ts[i],take=()=>ts[i++],expect=t=>{if(take()!==t)fail('expected '+t);};
 const node=o=>{if(++nodes>MAX_AST)fail('AST quota');return o;};
 const decl=(name,t,mode,qualified=false)=>{if(!(qualified?name.split('.').every(validId):validId(name))||has(vars,name)||has(blockInstances,name)||has(functions,name)||Object.keys(vars).length>=MAX_VARS)fail('declaration');vars[name]={t,mode,initialized:mode==='in'||mode==='uniform',written:false};};
 // Promote numeric integer expressions to float only when the destination
 // GLSL type is float. Preserve integer types and exact 32-bit values.
 function promote(a,t){if(a.t===t)return a;if(baseType(t)==='float'&&integerType(a.t)&&widths[t]===widths[a.t])return node({k:'convert',t,a});return a;}
 function binary(a,op,b){if(!['<<','>>','&','|','^','%'].includes(op)){if(baseType(a.t)==='float'||a.t==='mat3'){if(integerType(b.t))b=promote(b,vectorType('float',widths[b.t]));}else if(baseType(b.t)==='float'||b.t==='mat3'){if(integerType(a.t))a=promote(a,vectorType('float',widths[a.t]));}}return node({k:'binary',t:arithmetic(a.t,b.t,op),op,a,b});}
 if(stage==='vertex')vars.gl_Position={t:'vec4',mode:'out',initialized:false,written:false};
 else vars.gl_FragColor={t:'vec4',mode:'out',initialized:false,written:false};
 function primary(){
  if(++depth>MAX_DEPTH)fail('expression depth');let n,t=take();
  if(t==='('){n=expr(0);expect(')');}
  else if(t==='+'||t==='-'||t==='~'){const a=primary();if(t==='~'?!integerType(a.t):!isVec(a.t)&&a.t!=='mat3')fail('unary type');n=node({k:'unary',t:a.t,op:t,a});}
  else if(t!==undefined&&/^(?:\d|\.\d)/.test(t)){const unsigned=/[uU]$/.test(t),text=unsigned?t.slice(0,-1):t,kind=/^(?:\d+|0[xX][0-9a-fA-F]+)$/.test(text)?(unsigned?'uint':'int'):'float',v=Number(text);if(unsigned&&kind!=='uint'||!validScalar(v,kind))fail('invalid numeric literal');n=node({k:'literal',t:kind,v});}
  else if(t!==undefined&&peek()==='('){
    take();const args=[];if(peek()!==')'){for(;;){args.push(expr(0));if(peek()!==',')break;take();}}expect(')');
    if(['sin','cos','floor'].includes(t)){if(args.length!==1||!isVec(args[0].t))fail('math function arguments');args[0]=promote(args[0],vectorType('float',widths[args[0].t]));n=node({k:'math',t:args[0].t,op:t,a:args[0]});}
    else if(has(functions,t)){const f=functions[t];if(args.length!==f.params.length)fail('helper arguments');for(let j=0;j<args.length;j++)args[j]=promote(args[j],f.params[j].t);if(args.some((a,i)=>a.t!==f.params[i].t))fail('helper arguments');n=node({k:'call',t:f.t,fn:f,args});}
    else if(t==='texture'||t==='texture2D'||t==='textureLod'){if(t==='textureLod'&&args.length===3)args[2]=promote(args[2],'float');if(stage!=='fragment'||args.length!==(t==='textureLod'?3:2)||args[0].t!=='sampler2D'||args[1].t!=='vec2'||t==='textureLod'&&args[2].t!=='float')fail('texture arguments');n=node({k:t==='textureLod'?'sample-lod':'sample',t:'vec4',args});}
    else if(isVec(t)||t==='mat3'){
      if(!args.length||args.some(a=>!isVec(a.t)))fail('constructor arguments');
      const size=widths[t],total=args.reduce((x,a)=>x+widths[a.t],0);
      if(!(args.length===1&&widths[args[0].t]===1)&&total!==size)fail('constructor width');
      if(size===1&&args.length!==1)fail('scalar constructor');n=node({k:'construct',t,args});
    }else fail('function '+t);
  }else if(t!==undefined&&has(blockInstances,t)&&peek()==='.'){take();const member=take(),name=t+'.'+member;if(!has(vars,name)||!vars[name].initialized)fail('unknown std140 member');n=node({k:'variable',t:vars[name].t,name});}
  else if(t!==undefined&&has(vars,t)&&vars[t].initialized){n=node({k:'variable',t:vars[t].t,name:t});}
  else fail('undefined or uninitialized expression '+String(t));
  while(peek()==='.'||peek()==='[') {if(take()==='.') {const ix=swizzle(n.t,take()||'');n=node({k:'swizzle',t:vectorType(baseType(n.t),ix.length),a:n,ix});}else{const count=samplerArrayLength(n.t),index=take();if(!count||!/^\d+$/.test(index)||Number(index)>=count)fail('sampler array index');expect(']');n=node({k:'index',t:'sampler2D',a:n,index:Number(index)});}}
  depth--;return n;
 }
 const priority={'|':0,'^':1,'&':2,'==':3,'!=':3,'<':4,'<=':4,'>':4,'>=':4,'<<':5,'>>':5,'+':6,'-':6,'*':7,'/':7,'%':7};
 function expr(min){let a=primary();while(has(priority,peek())&&priority[peek()]>=min){const op=take(),b=expr(priority[op]+1);a=binary(a,op,b);}return a;}
 while(peek()!=='void'){
  let mode=take(),location=null,flat=false;
  if(mode==='layout'){
    expect('(');const qualifier=take();
    if(qualifier==='location'){expect('=');const value=take();if(!/^\d+$/.test(value))fail('attribute location');location=bound(Number(value),0,15);expect(')');mode=take();}
    else{
    if(qualifier!=='std140')fail('unsupported layout qualifier');expect(')');expect('uniform');
    const blockName=take();if(!validId(blockName)||has(blocks,blockName)||Object.keys(blocks).length>=STD140_MAX_BLOCKS)fail('std140 block name');
    expect('{');let offset=0,members=[],names=new Set();
    while(peek()!=='}'){
      let t=take();if(['lowp','mediump','highp'].includes(t))t=take();
      const [a,size]=std140Shape(t),name=take();
      if(!validId(name)||names.has(name)||members.length>=MAX_VARS)fail('std140 member declaration');
      names.add(name);expect(';');offset=align(offset,a);members.push({name,t,offset,size});offset+=size;
      if(offset>STD140_MAX_BLOCK)fail('std140 block bytes');
    }
    expect('}');let instance=null;
    if(peek()!==';'){instance=take();if(!validId(instance)||has(vars,instance)||has(blockInstances,instance))fail('std140 instance');blockInstances[instance]=blockName;}
    expect(';');if(!members.length)fail('empty std140 block');
    for(const m of members){m.key=instance?instance+'.'+m.name:m.name;decl(m.key,m.t,'uniform',!!instance);uniforms[m.key]=m.t;}
    blocks[blockName]={name:blockName,instance,members,size:align(offset,16),active:false};continue;
    }
  }
  if(mode==='flat'){flat=true;mode=take();}
  if(isVec(mode)||mode==='mat3'){
    const t=mode,name=take();if(!validId(name)||has(functions,name)||has(vars,name)||Object.keys(functions).length>=8)fail('helper declaration');
    expect('(');const globalVars=vars;vars=Object.create(null);const params=[];
    if(peek()!==')')for(;;){const pt=take(),pn=take();if(!isVec(pt)&&pt!=='mat3'||params.length>=8)fail('helper parameter');decl(pn,pt,'in');params.push({name:pn,t:pt});if(peek()!==',')break;take();}
    expect(')');expect('{');expect('return');const a=promote(expr(0),t);if(a.t!==t)fail('helper return type');expect(';');expect('}');vars=globalVars;functions[name]=node({t,params,a});continue;
  }if(mode==='precision'){if(!['lowp','mediump','highp'].includes(take())||!['float','int','uint'].includes(take()))fail('precision');expect(';');continue;}
  if(mode==='attribute'&&stage==='vertex')mode='in';if(mode==='varying')mode=stage==='vertex'?'out':'in';
  if(!['in','out','uniform'].includes(mode))fail('global declaration');
  let t=take();if(['lowp','mediump','highp'].includes(t))t=take();
  if(!has(widths,t)||mode!=='uniform'&&!isVec(t))fail('global type');
  if(t==='sampler2D'&&(mode!=='uniform'||stage!=='fragment'))fail('sampler declaration');
  const name=take();if(peek()==='['){if(mode!=='uniform'||t!=='sampler2D')fail('only sampler uniform arrays');take();const size=take();if(!/^\d+$/.test(size)||Number(size)<1||Number(size)>16)fail('sampler array size');expect(']');t='sampler2D['+Number(size)+']';}
  if(flat&&(mode!=='in'&&mode!=='out'||stage==='vertex'&&mode==='in'||stage==='fragment'&&mode==='out'))fail('flat qualifier');
  if(integerType(t)&&((stage==='vertex'&&mode==='out')||(stage==='fragment'&&mode==='in'))&&!flat)fail('integer varyings require flat');
  if(location!==null){if(stage==='vertex'&&mode==='in'){if(Object.values(locations).includes(location))fail('attribute location alias');locations[name]=location;}else if(stage!=='fragment'||mode!=='out'||location!==0)fail('unsupported output location');}
  if(flat)(mode==='in'?flatInputs:flatOutputs).push(name);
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
    if(conditionalDepth)fail('conditional local declaration');const t=name;name=take();decl(name,t,'local');if(peek()===';'){take();return node({declare:name});}expect('=');const a=promote(expr(0),t);if(a.t!==t)fail('local initializer type');expect(';');vars[name].initialized=true;return node({name,a,ix:null});
  }
  const v=vars[name];if(!v||!['local','out'].includes(v.mode))fail('assignment target');
  let ix=null;if(peek()==='.') {take();ix=swizzle(v.t,take()||'',true);if(!v.initialized)fail('partial uninitialized assignment');}
  const op=take();if(!['=','+=','-=','*=','/='].includes(op))fail('assignment operator');
  let a=expr(0),target=ix?vectorType(baseType(v.t),ix.length):v.t;
  if(op!=='='){if(!v.initialized)fail('compound uninitialized assignment');let l=node({k:'variable',t:v.t,name});if(ix)l=node({k:'swizzle',t:target,a:l,ix});a=binary(l,op[0],a);}
  a=promote(a,target);if(a.t!==target)fail('assignment type');expect(';');v.initialized=true;v.written=true;return node({name,a,ix});
 }
 while(peek()!=='}')stmts.push(statement());
 expect('}');if(i!==ts.length)fail('trailing source');
 const result=stage==='vertex'?'gl_Position':Object.keys(outputs).length===1?Object.keys(outputs)[0]:'gl_FragColor';
 if((!vars[result]?.initialized&&!(stage==='fragment'&&vars[result]?.written))||vars[result].t!=='vec4'||stage==='fragment'&&Object.keys(outputs).length>1||stage==='fragment'&&result!=='gl_FragColor'&&vars.gl_FragColor.initialized)fail('stage output');
 if(stage==='vertex'&&Object.keys(outputs).some(n=>!vars[n].initialized))fail('varying not written');
 // A declared but entirely unused uniform block is not active.
 const refs=new Set();function visit(n){if(!n||typeof n!=='object')return;if(n.k==='variable')refs.add(n.name);for(const v of Object.values(n)){if(Array.isArray(v))v.forEach(visit);else if(v&&typeof v==='object')visit(v);}}stmts.forEach(visit);
 for(const b of Object.values(blocks))b.active=b.members.some(m=>refs.has(m.key));
 return {inputs,outputs,uniforms,blocks,flatInputs,flatOutputs,locations,stmts,result};
}
function numeric(t,value){const n=widths[t],base=t==='mat3'?'float':baseType(t);if(n===1){if(!validScalar(value,base))fail('scalar input');return value;}if(!Array.isArray(value)&&!ArrayBuffer.isView(value)||value.length!==n)fail('input width');const a=Array.from(value);if(a.some(x=>!validScalar(x,base)))fail('input value');return a;}
function computeBinary(op,a,b,at,bt){
 if(op==='==')return a===b;if(op==='!=')return a!==b;if(op==='<')return a<b;if(op==='<=')return a<=b;if(op==='>')return a>b;if(op==='>=')return a>=b;
 if(op==='*'&&at==='mat3'&&(bt==='mat3'||bt==='vec3')){
  const cols=bt==='mat3'?3:1,out=[];for(let c=0;c<cols;c++)for(let r=0;r<3;r++)out.push(a[r]*b[c*3]+a[3+r]*b[c*3+1]+a[6+r]*b[c*3+2]);return out;
 }
 const intBase=integerType(at)?baseType(at):null;
 const fn=intBase?(x,y)=>{let z;
  if(op==='+')z=x+y;else if(op==='-')z=x-y;else if(op==='*')z=Math.imul(x,y);
  else if(op==='/'||op==='%'){if(y===0)fail('integer division by zero');z=op==='/'?Math.trunc(x/y):x%y;}
  else if(op==='&')z=x&y;else if(op==='|')z=x|y;else if(op==='^')z=x^y;
  else if(op==='<<'||op==='>>'){if(y<0||y>31)fail('integer shift range');z=op==='<<'?x<<y:intBase==='uint'?x>>>y:x>>y;}
  else fail('integer operator');
  return castScalar(z,intBase);
 }:(x,y)=>op==='+'?x+y:op==='-'?x-y:op==='*'?x*y:x/y;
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
  else if(n.k==='unary'){const a=build(n.a);cost+=a.cost;deps=a.deps;pure=a.pure;fn=n.op==='+'?a.fn:(env,sample)=>{const v=a.fn(env,sample),base=baseType(n.t),op=x=>integerType(n.t)?castScalar(n.op==='~'?~x:-x,base):-x;return typeof v==='number'?op(v):v.map(op);};}
  else if(n.k==='convert'){const a=build(n.a);cost+=a.cost;deps=a.deps;pure=a.pure;fn=(env,sample)=>{const v=a.fn(env,sample);return typeof v==='number'?Math.fround(v):v.map(Math.fround);};}
  else if(n.k==='binary'){const a=build(n.a),b=build(n.b),op=n.op,at=n.a.t,bt=n.b.t;cost+=a.cost+b.cost;deps=union([a,b]);pure=a.pure&&b.pure;
   if(at==='float'&&bt==='float'){const operation=op==='+'?(x,y)=>x+y:op==='-'?(x,y)=>x-y:op==='*'?(x,y)=>x*y:op==='/'?(x,y)=>x/y:op==='=='?(x,y)=>x===y:op==='!='?(x,y)=>x!==y:op==='<'?(x,y)=>x<y:op==='<='?(x,y)=>x<=y:op==='>'?(x,y)=>x>y:(x,y)=>x>=y;fn=(env,sample)=>operation(a.fn(env,sample),b.fn(env,sample));}
   else fn=(env,sample)=>computeBinary(op,a.fn(env,sample),b.fn(env,sample),at,bt);
  }
  else if(n.k==='swizzle'){const a=build(n.a),ix=n.ix;cost+=a.cost;deps=a.deps;pure=a.pure;fn=ix.length===1?(env,sample)=>a.fn(env,sample)[ix[0]]:(env,sample)=>{const v=a.fn(env,sample);return ix.map(i=>v[i]);};}
  else if(n.k==='construct'){const args=n.args.map(build),t=n.t,base=t==='mat3'?'float':baseType(t);cost+=args.reduce((x,a)=>x+a.cost,0);deps=union(args);pure=args.every(a=>a.pure);
   const convert=(x,from)=>base==='float'&&integerType(from)?Math.fround(x):castScalar(x,base);
   if(widths[t]===1){const a=args[0];fn=(env,sample)=>convert(a.fn(env,sample),n.args[0].t);}
   else if(args.length===1&&widths[n.args[0].t]===1){const a=args[0];fn=(env,sample)=>{const x=convert(a.fn(env,sample),n.args[0].t);return t==='mat3'?[x,0,0,0,x,0,0,0,x]:Array(widths[t]).fill(x);};}
   else fn=(env,sample)=>{const out=[];for(let j=0;j<args.length;j++){const v=args[j].fn(env,sample),from=n.args[j].t;if(typeof v==='number')out.push(convert(v,from));else for(let i=0;i<v.length;i++)out.push(convert(v[i],from));}return out;};
  }
  else if(n.k==='math'){const a=build(n.a),op=n.op==='sin'?Math.sin:n.op==='cos'?Math.cos:Math.floor;cost+=a.cost;deps=a.deps;pure=a.pure;fn=(env,sample)=>{const v=a.fn(env,sample);return typeof v==='number'?op(v):v.map(op);};}
  else if(n.k==='call'){const args=n.args.map(build);let helper=helpers.get(n.fn);if(!helper){helper=build(n.fn.a);helpers.set(n.fn,helper);}cost+=helper.cost+args.reduce((x,a)=>x+a.cost,0);deps=union(args);pure=helper.pure&&args.every(a=>a.pure);const params=n.fn.params;fn=(env,sample)=>{const local=Object.create(null);for(let i=0;i<params.length;i++)local[params[i].name]=checkedValue(params[i].t,args[i].fn(env,sample));return helper.fn(local,sample);};}
  else if(n.k==='index'){const a=build(n.a),index=n.index;cost+=a.cost;deps=a.deps;pure=a.pure;fn=(env,sample)=>a.fn(env,sample)[index];}
  else if(n.k==='sample'||n.k==='sample-lod'){const a=build(n.args[0]),b=build(n.args[1]),c=n.k==='sample-lod'?build(n.args[2]):null,coord=n.args[1].k==='variable'?n.args[1].name:null;cost+=a.cost+b.cost+(c?.cost||0);deps=union(c?[a,b,c]:[a,b]);pure=false;fn=(env,sample)=>sample(a.fn(env,sample),b.fn(env,sample),coord,c?.fn(env,sample));}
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
function checkedValue(t,value){const n=widths[t],base=t==='mat3'?'float':baseType(t);if(n===1){if(!validScalar(value,base))fail('invalid scalar shader result');return value;}if(!Array.isArray(value)||value.length!==n)fail('invalid vector shader result');for(let i=0;i<n;i++)if(!validScalar(value[i],base))fail('invalid vector shader result');return value;}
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
 const tex=fe[plan.sampler];if(!Array.isArray(tex)||tex.some(t=>t===target||t.options.minFilter!==t.options.filter))return false;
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
 const baseFilters=['nearest','linear'],mipFilters=['nearest-mipmap-nearest','linear-mipmap-nearest','nearest-mipmap-linear','linear-mipmap-linear'];
 const sanitizeOptions=o=>{const filter=o?.filter??'nearest',minFilter=o?.minFilter??filter,wrapS=o?.wrapS??'clamp',wrapT=o?.wrapT??'clamp',maxLevel=o?.maxLevel??1000;if(!baseFilters.includes(filter)||![...baseFilters,...mipFilters].includes(minFilter)||!['clamp','repeat','mirror'].includes(wrapS)||!['clamp','repeat','mirror'].includes(wrapT))fail('texture sample parameters');return {filter,minFilter,wrapS,wrapT,maxLevel:bound(maxLevel,0,1000)};};
 const mipCount=t=>Math.floor(Math.log2(Math.max(t.w,t.h)));
 const mipSize=(t,level)=>[Math.max(1,Math.floor(t.w/2**level)),Math.max(1,Math.floor(t.h/2**level))];
 const extraBytes=t=>t.levels.reduce((sum,m)=>sum+(m?.data.length||0),0);
 function mipLevel(t,l){if(l===0)return t;const m=t.levels[l];if(!m)fail('undefined mip level');return m;}
 function replaceLevels(t,levels){const old=extraBytes(t),next=levels.reduce((sum,m)=>sum+(m?.data.length||0),0);if(textureBytes-old+next>MAX_TEXTURE_BYTES)quota('shader texture mip quota');t.levels=levels;textureBytes+=next-old;}
 // Area-filter source texels. Power-of-two pairs use the same deterministic
 // box average; odd extents weight partial texels over the actual footprint.
 function reduceMip(src,w,h){
  const data=new Uint8Array(w*h*4),sx=src.w/w,sy=src.h/h;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const x0=x*sx,x1=(x+1)*sx,y0=y*sy,y1=(y+1)*sy,sum=[0,0,0,0];
   for(let yy=Math.floor(y0);yy<Math.min(src.h,Math.ceil(y1));yy++)for(let xx=Math.floor(x0);xx<Math.min(src.w,Math.ceil(x1));xx++){
    const wt=(Math.min(x1,xx+1)-Math.max(x0,xx))*(Math.min(y1,yy+1)-Math.max(y0,yy)),i=4*(yy*src.w+xx);
    for(let k=0;k<4;k++)sum[k]+=wt*src.data[i+k];
   }
   const i=4*(y*w+x);for(let k=0;k<4;k++)data[i+k]=Math.round(sum[k]/(sx*sy));
  }return {w,h,data};
 }
 function mipDefSize(t,l,w,h){const [ew,eh]=mipSize(t,l);return w===ew&&h===eh;}

 const api={
  resize(w,h,apply=true){w=bound(w,0,MAX_SIDE);h=bound(h,0,MAX_SIDE);if(w*h>MAX_PIXELS)quota('shader framebuffer pixels');if(apply){width=w;height=h;pixels=new Uint8Array(w*h*4);}},
  compile(vertex,fragment){if(programs.size>=MAX_PROGRAMS)quota('shader program count');const v=compile(vertex,'vertex'),f=compile(fragment,'fragment');for(const [name,type] of Object.entries(f.inputs))if(v.outputs[name]!==type||f.flatInputs.includes(name)!==v.flatOutputs.includes(name))fail('varying link '+name);for(const [name,type] of Object.entries(f.uniforms))if(has(v.uniforms,name)&&v.uniforms[name]!==type)fail('uniform link '+name);for(const [name,b] of Object.entries(f.blocks))if(has(v.blocks,name)){const a=v.blocks[name];if(a.instance!==b.instance||a.size!==b.size||JSON.stringify(a.members)!==JSON.stringify(b.members))fail('std140 block link '+name);}v.executor=buildExecutor(v);f.executor=buildExecutor(f);f.nativePlan=f.flatInputs.length?null:samplerColorPlan(f);const id=Object.freeze({});programs.set(id,{v,f});return id;},
  deleteProgram(id){own(programs,id);programs.delete(id);},
  uploadRGBA(w,h,data,options){w=bound(w,1,MAX_SIDE);h=bound(h,1,MAX_SIDE);const len=w*h*4;if(textures.size>=MAX_TEXTURES||textureBytes+len>MAX_TEXTURE_BYTES)quota('shader texture quota');if(!(data instanceof Uint8Array)||data.length!==len)throw new TypeError('expected exact RGBA byte view');const id=Object.freeze({});textures.set(id,{w,h,data:data.slice(),levels:[],options:sanitizeOptions(options)});textureBytes+=len;return id;},
  updateRGBA(id,data){const t=own(textures,id);if(!(data instanceof Uint8Array)||data.length!==t.data.length)throw new TypeError('expected exact RGBA byte view');t.data=data.slice();},
  replaceRGBA(id,w,h,data){const t=own(textures,id);w=bound(w,1,MAX_SIDE);h=bound(h,1,MAX_SIDE);const len=w*h*4;if(textureBytes-t.data.length+len>MAX_TEXTURE_BYTES)quota('shader texture quota');if(!(data instanceof Uint8Array)||data.length!==len)throw new TypeError('expected exact RGBA byte view');const copy=data.slice();textureBytes+=len-t.data.length;t.w=w;t.h=h;t.data=copy;},
  patchRGBA(id,x,y,w,h,data,level=0){const t=mipLevel(own(textures,id),bound(level,0,11));x=bound(x,0,t.w);y=bound(y,0,t.h);w=bound(w,0,t.w-x);h=bound(h,0,t.h-y);if(!(data instanceof Uint8Array)||data.length!==w*h*4)throw new TypeError('expected exact RGBA byte view');for(let row=0;row<h;row++)t.data.set(data.subarray(row*w*4,(row+1)*w*4),4*((y+row)*t.w+x));},
  defineMipRGBA(id,level,w,h,data){const t=own(textures,id);level=bound(level,1,11);w=bound(w,1,MAX_SIDE);h=bound(h,1,MAX_SIDE);const len=w*h*4;if(!(data instanceof Uint8Array)||data.length!==len)throw new TypeError('expected exact RGBA byte view');if(textureBytes-(t.levels[level]?.data.length||0)+len>MAX_TEXTURE_BYTES)quota('shader texture mip quota');const levels=t.levels.slice();levels[level]={w,h,data:data.slice()};replaceLevels(t,levels);},
  allocateMipRGBA(id,highest){const t=own(textures,id);highest=bound(highest,0,mipCount(t));const sizes=[];let size=0;for(let l=1;l<=highest;l++){const [w,h]=mipSize(t,l);sizes.push([w,h]);size+=w*h*4;}if(textureBytes-extraBytes(t)+size>MAX_TEXTURE_BYTES)quota('shader texture mip quota');const levels=[];for(let l=1;l<=highest;l++){const [w,h]=sizes[l-1];levels[l]={w,h,data:new Uint8Array(w*h*4)};}replaceLevels(t,levels);},
  generateMipRGBA(id,highest){const t=own(textures,id);highest=bound(highest,0,mipCount(t));let bytes=extraBytes(t);for(let l=1;l<=highest;l++){const [w,h]=mipSize(t,l);bytes+=w*h*4-(t.levels[l]?.data.length||0);}if(textureBytes-extraBytes(t)+bytes>MAX_TEXTURE_BYTES)quota('shader texture mip quota');const levels=t.levels.slice();let src=t;for(let l=1;l<=highest;l++){const [w,h]=mipSize(t,l);src=reduceMip(src,w,h);levels[l]=src;}replaceLevels(t,levels);},
  textureOptions(id,options){own(textures,id).options=sanitizeOptions(options);},
  deleteTexture(id){const t=own(textures,id);textureBytes-=t.data.length+extraBytes(t);textures.delete(id);},
  clear(r=0,g=0,b=0,a=0,state={}){const rgba=[r,g,b,a].map(x=>{if(typeof x!=='number'||!Number.isFinite(x))throw new TypeError('invalid color');return Math.round(Math.max(0,Math.min(1,x))*255);});const target=targetInfo(state.target),clip=rectState(state.scissor,target.w,target.h);for(let y=Math.max(0,clip[1]);y<Math.min(target.h,clip[1]+clip[3]);y++)for(let x=Math.max(0,clip[0]);x<Math.min(target.w,clip[0]+clip[2]);x++){const i=4*(y*target.w+x);for(let c=0;c<4;c++)if(state.colorMask?.[c]!==false)target.data[i+c]=rgba[c];if(state.opaque)target.data[i+3]=255;}},
  drawTriangles(id,attributes,uniforms={},samplers={},state={}){
   const {v,f}=own(programs,id),target=targetInfo(state.target),W=target.w,H=target.h,viewport=rectState(state.viewport,W,H),scissor=rectState(state.scissor,W,H);if(W*H>MAX_PIXELS)quota('shader render target pixels');if(state.blend!==undefined&&(!Array.isArray(state.blend)||state.blend.length!==4))fail('blend state');const blendColor=state.blendColor??[0,0,0,0];if(!Array.isArray(blendColor)||blendColor.length!==4||blendColor.some(x=>typeof x!=='number'||!Number.isFinite(x)||x<0||x>1))fail('blend color');let budget=MAX_WORK;const consume=(amount=1)=>{budget-=amount;if(budget<0)quota('shader execution quota');};
   // Keep texture sampling arithmetic identical, but do not instantiate
   // wrap/texel closures or four temporary texel arrays for every sample.
   const wrap=(i,n,mode)=>{if(mode==='clamp')return Math.max(0,Math.min(n-1,i));if(mode==='repeat')return ((i%n)+n)%n;const m=((i%(2*n))+2*n)%(2*n);return m<n?m:2*n-1-m;};
   function sampleLevel(t,uv,filter,wrapS,wrapT){
    const data=t.data,w=t.w,h=t.h;
    if(filter==='nearest'){const i=4*(wrap(Math.floor(uv[1]*h),h,wrapT)*w+wrap(Math.floor(uv[0]*w),w,wrapS));return [data[i]/255,data[i+1]/255,data[i+2]/255,data[i+3]/255];}
    const x=uv[0]*w-.5,y=uv[1]*h-.5,x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0,wx=1-fx,wy=1-fy;
    const l=wrap(x0,w,wrapS),r=wrap(x0+1,w,wrapS),b=wrap(y0,h,wrapT)*w,c=wrap(y0+1,h,wrapT)*w;
    const ia=4*(b+l),ib=4*(b+r),ic=4*(c+l),id=4*(c+r),out=[0,0,0,0];
    for(let i=0;i<4;i++)out[i]=(data[ia+i]/255*wx+data[ib+i]/255*fx)*wy+(data[ic+i]/255*wx+data[id+i]/255*fx)*fy;
    return out;
   }
   let uvDerivatives=null;
   const sample=(texture,uv,coord,explicitLod)=>{
    const t=texture;if(!t||t===target||!Number.isFinite(uv[0])||!Number.isFinite(uv[1]))fail('texture coordinates or framebuffer feedback');
    const o=t.options,{filter,minFilter,wrapS,wrapT}=o;
    // Same base filters are identical at every LOD. Keep existing exact path.
    if(filter===minFilter)return sampleLevel(t,uv,filter,wrapS,wrapT);
    let lod=explicitLod;
    if(lod===undefined){
     const d=uvDerivatives?.[coord];
     if(d)lod=Math.log2(Math.max(Math.hypot(d.dx[0]*t.w,d.dx[1]*t.h),Math.hypot(d.dy[0]*t.w,d.dy[1]*t.h)));
     else if(coord&&has(f.uniforms,coord))lod=-Infinity;
     else fail('implicit mip/minification derivatives require affine varying or uniform UV');
    }
    if(Number.isNaN(lod))fail('texture LOD');
    const mip=mipFilters.includes(minFilter),highest=Math.min(o.maxLevel,mipCount(t));
    // For mipmapped minification, validate the full required chain; a
    // missing valid image is an incomplete texture, which samples black
    // with opaque alpha under WebGL. It is not a synthesized source image.
    if(mip)for(let l=1;l<=highest;l++){const m=t.levels[l];if(!m||!mipDefSize(t,l,m.w,m.h))return [0,0,0,1];}
    const threshold=filter==='linear'&&['nearest-mipmap-nearest','nearest-mipmap-linear'].includes(minFilter)?.5:0;
    if(lod<=threshold)return sampleLevel(t,uv,filter,wrapS,wrapT);
    if(!mip)return sampleLevel(t,uv,minFilter,wrapS,wrapT);
    const clamped=Math.max(0,Math.min(highest,lod)),spatial=minFilter.startsWith('nearest')?'nearest':'linear';
    if(minFilter.endsWith('-nearest'))return sampleLevel(mipLevel(t,Math.floor(clamped+.5)),uv,spatial,wrapS,wrapT);
    const l=Math.floor(clamped),h=Math.min(l+1,highest),a=sampleLevel(mipLevel(t,l),uv,spatial,wrapS,wrapT);if(l===h)return a;
    const b=sampleLevel(mipLevel(t,h),uv,spatial,wrapS,wrapT),w=clamped-l;return a.map((v,i)=>v*(1-w)+b[i]*w);
   };
   function common(shader){const env=Object.create(null);for(const [name,t] of Object.entries(shader.uniforms)){if(t==='sampler2D'||samplerArrayLength(t)){if(!has(samplers,name))fail('missing sampler '+name);const count=samplerArrayLength(t);if(count){const ids=samplers[name];if(!Array.isArray(ids)||ids.length!==count)fail('sampler array bindings');env[name]=Array.from(ids,id=>own(textures,id));}else env[name]=own(textures,samplers[name]);}else{if(!has(uniforms,name))fail('missing uniform '+name);env[name]=numeric(t,uniforms[name]);}}return env;}
   const ve=common(v),fe=common(f),needsLod=Object.values(fe).some(x=>Array.isArray(x)?x.some(t=>t?.options&&t.options.minFilter!==t.options.filter):x?.options&&x.options.minFilter!==x.options.filter),data=Object.create(null),vertexInputs=Object.entries(v.inputs),fragmentInputs=Object.entries(f.inputs);let count=null;
   for(const [name,t] of vertexInputs){const a=attributes[name];if(!has(attributes,name)||!(a instanceof (baseType(t)==='int'?Int32Array:baseType(t)==='uint'?Uint32Array:Float32Array))||a.length%widths[t])fail('attribute data '+name);const c=a.length/widths[t];if(count!==null&&count!==c)fail('attribute count');count=c;data[name]=a;}
   count=bound(count??0,0,MAX_VERTICES);if(count%3)fail('triangle vertex count');
   const points=[];for(let i=0;i<count;i++){const env={...ve};for(const [name,t] of vertexInputs){const offset=i*widths[t],a=data[name];env[name]=numeric(t,widths[t]===1?a[offset]:a.subarray(offset,offset+widths[t]));}const p=run(v,env,consume,sample);if(p[3]!==1||Math.abs(p[2])>1||Math.abs(p[0])>16||Math.abs(p[1])>16)fail('only bounded affine clip coordinates, w=1 and in-volume z');const varying=Object.create(null);for(const [name] of fragmentInputs)varying[name]=env[name];points.push({x:viewport[0]+(p[0]+1)*viewport[2]/2,y:viewport[1]+(p[1]+1)*viewport[3]/2,z:(p[2]+1)/2,varying});}
   const next=target.data.slice(),stencil=state.stencil,depthState=state.depth;
   if(drawNativeSampleColor(f.nativePlan,points,fe,target,next,W,H,viewport,scissor,state,budget)){if(state.target===undefined||state.target===null)pixels=next;else target.data=next;return;}
   if(stencil&&(!(stencil.bytes instanceof Uint8Array)||stencil.bytes.length!==W*H))fail('stencil attachment');if(depthState&&(!(depthState.bytes instanceof Uint32Array)||depthState.bytes.length!==W*H))fail('depth attachment');
   const nextStencil=stencil?.bytes.slice(),nextDepth=depthState?.bytes.slice();
   const compare=(func,a,b)=>func==='always'?true:func==='never'?false:func==='equal'?a===b:func==='not-equal'?a!==b:func==='less'?a<b:func==='less-equal'?a<=b:func==='greater'?a>b:func==='greater-equal'?a>=b:fail('comparison function');
   const applyStencil=(i,face,op)=>{const old=nextStencil[i],v=op==='keep'?old:op==='zero'?0:op==='replace'?face.ref:op==='invert'?255-old:op==='incr'?Math.min(255,old+1):op==='decr'?Math.max(0,old-1):op==='incr-wrap'?(old+1)&255:op==='decr-wrap'?(old-1)&255:fail('stencil operation');nextStencil[i]=(old&~face.writeMask)|(v&face.writeMask);};
   let raster=0;const edge=(a,b,x,y)=>(x-a.x)*(b.y-a.y)-(y-a.y)*(b.x-a.x);
   const ownsEdge=(a,b,area)=>{if(area>0)[a,b]=[b,a];const dx=b.x-a.x,dy=b.y-a.y;return dy>0||(dy===0&&dx<0);};
   // Shader inputs/uniforms are immutable and run() writes only declared
   // locals and outputs. Reuse the fragment env with explicit clearing of
   // every possible written name, including either arm of a conditional.
   const mutable=new Set([f.result]);function mutableNames(stmts){for(const s of stmts){if(s.condition){mutableNames(s.body);mutableNames(s.otherwise);}else if(s.name)mutable.add(s.name);else if(s.declare)mutable.add(s.declare);}}mutableNames(f.stmts);
   const writes=Array.from(mutable),env={...fe},src=[0,0,0,0],dst=[0,0,0,0],mixed=[0,0,0,0];
   const blendState=state.blend,colorMask=state.colorMask,opaque=state.opaque;
   const factor=(name,i)=>name==='zero'?0:name==='one'?1:name==='src-alpha'?src[3]:name==='one-minus-src-alpha'?1-src[3]:name==='dst-alpha'?dst[3]:name==='one-minus-dst-alpha'?1-dst[3]:name==='src-color'?src[i]:name==='one-minus-src-color'?1-src[i]:name==='dst-color'?dst[i]:name==='one-minus-dst-color'?1-dst[i]:name==='constant-color'?blendColor[i]:name==='one-minus-constant-color'?1-blendColor[i]:name==='constant-alpha'?blendColor[3]:name==='one-minus-constant-alpha'?1-blendColor[3]:fail('blend factor');
   for(let i=0;i<count;i+=3){
    const a=points[i],b=points[i+1],c=points[i+2],area=edge(a,b,c.x,c.y);if(!area)continue;
    // edge() has opposite sign from the usual CCW signed area. Select
    // actual triangle face before coverage; legacy stage clients keep one face.
    const stencilFace=stencil?(stencil.front&&stencil.back?((stencil.frontFace==='cw'?area>0:area<0)?stencil.front:stencil.back):stencil):null;
    const loX=Math.max(0,viewport[0],scissor[0],Math.floor(Math.min(a.x,b.x,c.x))),hiX=Math.min(W,viewport[0]+viewport[2],scissor[0]+scissor[2],Math.ceil(Math.max(a.x,b.x,c.x))),loY=Math.max(0,viewport[1],scissor[1],Math.floor(Math.min(a.y,b.y,c.y))),hiY=Math.min(H,viewport[1]+viewport[3],scissor[1]+scissor[3],Math.ceil(Math.max(a.y,b.y,c.y)));
    raster+=Math.max(0,hiX-loX)*Math.max(0,hiY-loY);if(raster>MAX_PIXELS*4)quota('shader fragment candidate quota');
    // Keep edge arithmetic in its original multiplication/subtraction
    // order. No incremental floating-point stepping: shared-edge coverage
    // and half-pixel tie handling must remain bit-for-bit the same.
    const abx=b.x-a.x,aby=b.y-a.y,bcx=c.x-b.x,bcy=c.y-b.y,cax=a.x-c.x,cay=a.y-c.y,ea=ownsEdge(b,c,area),eb=ownsEdge(c,a,area),ec=ownsEdge(a,b,area);
    const varyings=fragmentInputs.map(([name,t])=>({name,width:widths[t],a:a.varying[name],b:b.varying[name],c:c.varying[name],flat:f.flatInputs.includes(name),value:widths[t]===1?null:Array(widths[t]).fill(0)}));
    if(needsLod){uvDerivatives=Object.create(null);for(const item of varyings)if(item.width===2){if(item.flat){uvDerivatives[item.name]={dx:[0,0],dy:[0,0]};continue;}const av=item.a,bv=item.b,cv=item.c;uvDerivatives[item.name]={dx:[(av[0]*bcy+bv[0]*cay+cv[0]*aby)/area,(av[1]*bcy+bv[1]*cay+cv[1]*aby)/area],dy:[-(av[0]*bcx+bv[0]*cax+cv[0]*abx)/area,-(av[1]*bcx+bv[1]*cax+cv[1]*abx)/area]};}}
    for(let y=loY;y<hiY;y++){
     const py=y+.5,ay=(py-b.y)*bcx,by=(py-c.y)*cax,cy=(py-a.y)*abx,row=y*W;
     for(let x=loX;x<hiX;x++){
      consume();const px=x+.5,wa=((px-b.x)*bcy-ay)/area,wb=((px-c.x)*cay-by)/area,wc=((px-a.x)*aby-cy)/area;
      if(wa<-1e-12||wb<-1e-12||wc<-1e-12||Math.abs(wa)<=1e-12&&!ea||Math.abs(wb)<=1e-12&&!eb||Math.abs(wc)<=1e-12&&!ec)continue;
      const at=row+x;
      if(stencilFace&&!compare(stencilFace.func,stencilFace.ref&stencilFace.readMask,nextStencil[at]&stencilFace.readMask)){applyStencil(at,stencilFace,stencilFace.fail);continue;}
      const z=depthState?Math.round((a.z*wa+b.z*wb+c.z*wc)*depthState.max):0;
      if(depthState&&!compare(depthState.func,z,nextDepth[at])){if(stencilFace)applyStencil(at,stencilFace,stencilFace.depthFail);continue;}
      for(let j=0;j<writes.length;j++)env[writes[j]]=undefined;
      for(let j=0;j<varyings.length;j++){
       const item=varyings[j],av=item.a,bv=item.b,cv=item.c;
       if(item.flat)env[item.name]=cv;
       else if(item.width===1)env[item.name]=av*wa+bv*wb+cv*wc;
       else{const value=item.value;for(let k=0;k<item.width;k++)value[k]=av[k]*wa+bv[k]*wb+cv[k]*wc;env[item.name]=value;}
      }
      let color=run(f,env,consume,sample);if(stencilFace)applyStencil(at,stencilFace,stencilFace.pass);if(depthState?.write)nextDepth[at]=z;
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
Object.defineProperty(globalThis,'__stasisInspectSoftwareShader',{value:(source,stage)=>{if(stage!=='vertex'&&stage!=='fragment')fail('stage type');const c=compile(source,stage);return Object.freeze({inputs:Object.freeze({...c.inputs}),outputs:Object.freeze({...c.outputs}),uniforms:Object.freeze({...c.uniforms}),locations:Object.freeze({...c.locations}),flatInputs:Object.freeze(c.flatInputs.slice()),flatOutputs:Object.freeze(c.flatOutputs.slice()),blocks:Object.freeze(Object.fromEntries(Object.entries(c.blocks).map(([k,b])=>[k,Object.freeze({...b,members:Object.freeze(b.members.map(m=>Object.freeze({...m})))})])))});}});
})();
