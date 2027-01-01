// Separate OS process containing only the Stasis guest, never any transport.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createEngine,restoreEngine,WebSocketPolicy} from '../../src/index.js';
let engine,policy;
process.on('message',async ({request,kind,args=[]})=>{
 try{
   let value;
   switch(kind){
     case 'init':
       policy=new WebSocketPolicy(args[0],'local-fixture-scope').allowURL(args[1]);engine=await createEngine({pool:false});engine.configureWebSocket(policy);value=process.pid;break;
     case 'restore':
       policy=new WebSocketPolicy(args[0],'local-fixture-scope').allowURL(args[1]);engine=await restoreEngine(fs.readFileSync(args[2]),{pool:false});value=process.pid;break;
     case 'eval':value=engine.eval(args[0]);break;
     case 'drain':value=engine.drainWebSocket(policy);break;
     case 'pending':value=engine.pendingWebSocket(policy);break;
     case 'event':value=engine.deliverWebSocket(policy,args[0],args[1]);break;
     case 'ack':value=engine.acknowledgeWebSocket(policy,args[0]);break;
     case 'interrupt':value=engine.interruptWebSocket(policy,args[0]);break;
     case 'snapshot':{const b=engine.snapshotFull();fs.writeFileSync(args[0],b);value={bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')};break;}
     case 'dispose':engine.dispose();engine=null;value=true;break;
     default:throw new Error('Unknown test command');
   }
   process.send({request,value});
 }catch(err){process.send({request,error:String(err),stack:String(err.stack)});}
});
