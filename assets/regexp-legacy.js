(function(){
'use strict';
// Annex B RegExp statics are still used by widely deployed libraries.
// QuickJS exposes native exec but does not expose these legacy properties.
const C=globalThis.RegExp;
// A native legacy static getter may throw until a successful match.
// Probe the descriptor rather than invoking it during bootstrap.
if(Object.getOwnPropertyDescriptor(C,'$1'))return;
const nativeExec=C.prototype.exec,apply=Reflect.apply,slice=Array.prototype.slice;
let input='',matchedInput='',match='',lastParen='',matchIndex=0;
let captures=[];
function exec(value){
  const result=apply(nativeExec,this,arguments);
  if(result!==null){
    // Read the actual native match result; don't run the expression twice or
    // coerce the argument again. Unmatched or absent captures are empty strings.
    input=matchedInput=result.input;match=result[0];matchIndex=result.index;
    captures=apply(slice,result,[1,10]);
    lastParen=result.length>1?(result[result.length-1]??''):'';
  }
  return result;
}
Object.defineProperty(C.prototype,'exec',{...Object.getOwnPropertyDescriptor(C.prototype,'exec'),value:exec});
function accessor(name,get,set=()=>{}){
  Object.defineProperty(C,name,{get,set,enumerable:false,configurable:true});
}
for(let i=0;i<9;i++)accessor('$'+(i+1),()=>captures[i]??'');
for(const name of ['input','$_'])accessor(name,()=>input,v=>{input=String(v)});
for(const name of ['lastMatch','$&'])accessor(name,()=>match);
for(const name of ['lastParen','$+'])accessor(name,()=>lastParen);
for(const name of ['leftContext','$`'])accessor(name,()=>matchedInput.slice(0,matchIndex));
for(const name of ['rightContext',"$'"])accessor(name,()=>matchedInput.slice(matchIndex+match.length));
})();
