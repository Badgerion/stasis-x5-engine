// Compile with the actual installed Svelte compiler and bundle the real
// runtime. This deliberately does not pretend to be the deployed site's
// Rollup/wasm-bindgen bundler; it exercises the same frame message boundary.
import {compile} from 'svelte/compiler';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('..',import.meta.url));
export async function bundlePreview(label){
 const source=`<script>
 let name=$state(${JSON.stringify(label)});
 let count=$state(0);
 </script>
 <h1>Greetings {name}</h1>
 <input bind:value={name} />
 <button onclick={()=>count++}>Pressed {count}</button>`;
 const compiled=compile(source,{filename:'Fixture.svelte',generate:'client'}).js.code;
 const result=await build({
  absWorkingDir:cwd,bundle:true,write:false,format:'iife',globalName:'__compiled_preview',
  platform:'browser',conditions:['browser'],
  stdin:{contents:"import App from './Fixture.svelte';import {mount,unmount} from 'svelte';export {App,mount,unmount};",resolveDir:cwd},
  plugins:[{name:'svelte-output',setup(b){
    b.onResolve({filter:/^\.\/Fixture\.svelte$/},()=>({path:'Fixture.svelte',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:compiled,loader:'js',resolveDir:cwd}));
  }}]
 });
 return result.outputFiles[0].text;
}
export const frameSource=`<!doctype html><html><head><script>
  let previous;
  addEventListener('message',e=>{
    if(e.source!==parent||e.origin!=='https://preview.example'||e.data?.action!=='compile')return;
    try {
      if(previous)previous.unmount(previous.instance);
      document.body.textContent='';
      (0,eval)(e.data.bundle);
      const runtime=globalThis.__compiled_preview;
      previous={unmount:runtime.unmount,instance:runtime.mount(runtime.App,{target:document.body})};
      parent.postMessage({action:'compiled'},e.origin);
    } catch(error){parent.postMessage({action:'error',message:String(error),stack:String(error.stack)},e.origin);}
  });
  </script></head><body></body></html>`;
