// Synthetic source only. The long comments force UTF-8 checkpoint
// boundaries at arbitrary bytes and long backwards debug-position jumps.
export const positionUrl='https://positions.example/oracle.js';
export function sourcePositionFixture(){
 const astral='é猫😀',comments=[
   astral.repeat(12000),
   'x'.repeat(513)+astral.repeat(30000),
   'a'.repeat(513)+astral.repeat(4500)
 ];
 return [
   'globalThis.positionFns=[];',
   '/*'+comments[0]+'*/function outer(flag){ function inner(){ throw new Error("inner"); } if(flag) return inner(); return 0; }',
   'globalThis.positionFns.push(()=>outer(true));',
   '/*'+comments[1]+'*/function across(){const a=()=>{throw new Error("across")};return a();}',
   'globalThis.positionFns.push(across);',
   '/*'+comments[2]+'\rinside CR\u2028inside LS\u2029inside PS*/function mixed(){ return (function nested(){\nthrow new Error("mixed");})(); }',
   'globalThis.positionFns.push(mixed);',
   'function far(){if(true){\nthrow new Error("far");\n}}',
   'globalThis.positionFns.push(far);',
 ].join('\r\n');
}
export function positionState(e){
 return e.eval(`positionFns.map(fn=>{try{fn()}catch(err){return {error:err.message,frames:err.stack.split("\\n").filter(line=>line.includes("positions.example/oracle.js")),string:fn.toString().slice(-140)}}})`);
}
export function runPositionFixture(e){
 const source=sourcePositionFixture();
 const result=e.runScripts([{index:0,kind:'classic',src:positionUrl,code:source}], 'https://positions.example/');
 if(result[0].status!=='ok')throw Error(JSON.stringify(result));
 return positionState(e);
}
