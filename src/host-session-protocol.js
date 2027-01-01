// Internal, bounded length-framed process protocol. The bound limits each
// serialized message and receiver allocation, not total process RSS or the
// temporary memory consumed by the trusted caller's serializer.
import { serialize, deserialize } from 'node:v8';
import { StasisSnapshotError } from './format.js';

export const MIN_HOST_MESSAGE_BYTES=1024*1024;
export const MAX_HOST_MESSAGE_BYTES=512*1024*1024;
export function validateMessageLimit(value){
  if(!Number.isSafeInteger(value)||value<MIN_HOST_MESSAGE_BYTES||value>MAX_HOST_MESSAGE_BYTES)
    throw new RangeError('maxMessageBytes must be an integer from 1 MiB to 512 MiB');
  return value;
}
export function encodeHostFrame(value,limit){
  let body;
  try{body=serialize(value);}catch(err){
    throw new StasisSnapshotError('host-message-encoding','host message is not serializable: '+String(err?.message||err));
  }
  if(body.length===0||body.length>limit)
    throw new StasisSnapshotError('host-message-limit','serialized host message exceeds configured byte limit');
  const header=Buffer.allocUnsafe(4);header.writeUInt32BE(body.length);
  return {header,body};
}
export function writeHostFrame(stream,frame,callback){
  stream.cork();
  stream.write(frame.header);
  stream.write(frame.body,callback);
  stream.uncork();
}
// No concatenation of an unbounded incoming stream and no allocation for an
// invalid length. Calls onMessage once per complete frame in wire order.
export class HostFrameReader{
  #limit;#message;#header=Buffer.allocUnsafe(4);#headerUsed=0;#body=null;#bodyUsed=0;
  constructor(limit,onMessage){this.#limit=validateMessageLimit(limit);this.#message=onMessage;}
  push(chunk){
    let pos=0;
    while(pos<chunk.length){
      if(!this.#body){
        const n=Math.min(4-this.#headerUsed,chunk.length-pos);
        chunk.copy(this.#header,this.#headerUsed,pos,pos+n);pos+=n;this.#headerUsed+=n;
        if(this.#headerUsed<4)continue;
        const len=this.#header.readUInt32BE();
        if(!len||len>this.#limit)throw new StasisSnapshotError('host-message-limit','invalid incoming host message length');
        this.#body=Buffer.allocUnsafe(len);this.#bodyUsed=0;this.#headerUsed=0;
      }
      const n=Math.min(this.#body.length-this.#bodyUsed,chunk.length-pos);
      chunk.copy(this.#body,this.#bodyUsed,pos,pos+n);pos+=n;this.#bodyUsed+=n;
      if(this.#bodyUsed===this.#body.length){
        const body=this.#body;this.#body=null;this.#bodyUsed=0;
        let value;
        try{value=deserialize(body);}catch{
          throw new StasisSnapshotError('host-protocol','invalid serialized host message');
        }
        this.#message(value);
      }
    }
  }
}
