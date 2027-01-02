// Real public Figma original Wasm. This is a local hash-authorized validation
// diagnostic, not a fetch bypass; we never fabricate imports or instantiate.
import fs from 'node:fs';import {createHash} from 'node:crypto';
import {createEngine} from '../../src/index.js';
const file=process.argv[2];if(!file)throw Error('Use the previously authorized original decoded capture path');
const bytes=fs.readFileSync(file),sha=createHash('sha256').update(bytes).digest('hex');
if(bytes.length!==30_411_604||sha!=='825d70ac2362a4942c6cb2dea7c4eda1bc0df2b46f2f01702f51b5fccfcc9e7d')throw Error('Unexpected Figma capture identity');
const executionAdmission=process.argv.includes("--legacy-execution-admission");
const realResponse=process.argv.includes("--stream-response");
const memArg=process.argv.find(x=>x.startsWith("--outer-memory-mib="));
const guestArg=process.argv.find(x=>x.startsWith("--guest-wasm-path="));
const memMiB=memArg?Number(memArg.split("=")[1]):(executionAdmission?768:512);
const legacy=executionAdmission||process.argv.includes("--legacy-validation");
const e=await createEngine({pool:false,...(guestArg?{wasmPath:guestArg.slice("--guest-wasm-path=".length)}:{}),experimentalLargeNestedWasm:true,experimentalLegacyNestedWasm:legacy,experimentalLegacyNestedWasmExecution:executionAdmission,maxGuestMemoryBytes:memMiB*1024*1024,nestedWasmMemoryBytes:64*1024*1024});
try{
 const t=performance.now();e.eval(`globalThis.__capturedWasm=new Uint8Array(${bytes.length})`);
 // Avoid a giant JSON source bridge and transient duplicated guest source.
 // Each actual byte is transferred once from the authorized local capture.
 for(let off=0;off<bytes.length;off+=512*1024){const b=bytes.subarray(off,off+512*1024);e.eval(`__capturedWasm.set(Uint8Array.fromBase64(${JSON.stringify(b.toString('base64'))}),${off})`);}
 const transferMs=Math.round(performance.now()-t),compileStart=performance.now();
 console.error('authorized capture transferred',bytes.length,transferMs,'ms');
 // The upstream Wasmi default LazyTranslation still eagerly validates every
 // function. Successful Module construction is genuine validation + compile
 // (lazy bytecode translation); it is not full module execution.
 if(realResponse){
   // The real bounded stream implementation accepts the unchanged capture
   // (<32 MiB); do not use Response(Uint8Array), whose generic constructor
   // path converts to a numeric array and has the request-body size cap.
   e.eval(`globalThis.__figmaModule=null;globalThis.__figmaError=null;globalThis.__figmaResponse=new Response(new ReadableStream({start(c){c.enqueue(__capturedWasm);c.close()}}),{headers:{'content-type':'application/wasm'}});__capturedWasm=null;WebAssembly.compileStreaming(Promise.resolve(__figmaResponse)).then(m=>__figmaModule=m,e=>__figmaError=String(e))`);
   for(let n=0;n<12&&!e.eval('__figmaModule!==null||__figmaError!==null');n++)e.tick();
   const error=e.eval('__figmaError');if(error||!e.eval('__figmaModule!==null&&__figmaResponse.bodyUsed'))throw Error(error||'real Response was not consumed/compiled');
 }else e.eval('globalThis.__figmaModule=new WebAssembly.Module(__capturedWasm);__capturedWasm=null');
 const metadata=e.eval(`(()=>{const im=WebAssembly.Module.imports(__figmaModule),ex=WebAssembly.Module.exports(__figmaModule);return {imports:im.length,funcImports:im.filter(x=>x.kind==='function').length,memoryImports:im.filter(x=>x.kind==='memory'),exports:ex.length,funcExports:ex.filter(x=>x.kind==='function').length,tableExports:ex.filter(x=>x.kind==='table').length}})()`);
 const compileMs=Math.round(performance.now()-compileStart);
 console.log(JSON.stringify({outcome:legacy?'ACTUAL_FIGMA_WABT_VALIDATED_MODULE_NOT_INSTANTIATED':'ACTUAL_FIGMA_WASMI_VALIDATED_MODULE_NOT_INSTANTIATED',bytes:bytes.length,sha,transferMs,compileMs,metadata,realResponse,outerMemoryMiB:memMiB,outerBytes:e._inst.memory.buffer.byteLength}));
}finally{e.dispose()}
