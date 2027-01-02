// Shared realm-local Crypto implementation. The digest backend is generated
// from pinned @noble/hashes; no host request, entropy or key capability is
// needed to compute public hashes. The bounded task queue is guest heap data.
function __stasisInstallCryptoRealm(ownerTrusted = null) {
  const source = globalThis.__stasisRandomBytes;
  const nativeURL = globalThis.URL;
  const locationObject = globalThis.location;
  const networkContext = globalThis.__stasisNetworkContext;
  const NativePromise = Promise, NativeBytes = Uint8Array;
  const promiseReject = NativePromise.reject.bind(NativePromise);
  const viewCheck = ArrayBuffer.isView.bind(ArrayBuffer);
  const get = (target,key) => Function.prototype.call.bind(Object.getOwnPropertyDescriptor(target,key).get);
  const typedPrototype = Object.getPrototypeOf(NativeBytes.prototype);
  const typedArrayTag = get(typedPrototype,Symbol.toStringTag);
  const typedBuffer = get(typedPrototype,'buffer'), typedLength = get(typedPrototype,'byteLength'), typedOffset = get(typedPrototype,'byteOffset');
  const dataBuffer = get(DataView.prototype,'buffer'), dataLength = get(DataView.prototype,'byteLength'), dataOffset = get(DataView.prototype,'byteOffset');
  const bufferLength = get(ArrayBuffer.prototype,'byteLength');
  const bufferResizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'resizable')?.get;
  const bufferDetached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'detached')?.get;
  const byteSet = Function.prototype.call.bind(NativeBytes.prototype.set);
  const integerNames = new Set([
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array',
    'Uint16Array', 'Int32Array', 'Uint32Array', 'BigInt64Array', 'BigUint64Array'
  ]);
  // Host-selected documents use HTTPS or explicit ordinary loopback URLs.
  // No ambient browser trust, file-origin privileges or network authority
  // is derived from this compatibility check. Workers/frames inherit the
  // owner document judgment at their actual realm creation.
  let inheritedTrust = typeof ownerTrusted === 'boolean' ? ownerTrusted : null;
  function trustworthyURL(address) {
    try {
      const u=new nativeURL(address);
      if(u.protocol==='https:' && u.hostname && !u.host.includes('@'))return true;
      if(u.protocol!=='http:')return false;
      const h=u.hostname.toLowerCase();
      if(h==='localhost'||h.endsWith('.localhost')||h==='[::1]'||h==='::1')return true;
      const parts=h.split('.');
      return parts.length===4&&parts[0]==='127'&&parts.every(x=>/^\d{1,3}$/.test(x)&&+x<=255);
    } catch(_){return false;}
  }
  function isTrusted() {
    if(inheritedTrust!==null)return inheritedTrust;
    const configured=typeof networkContext==='function'?networkContext():null;
    return trustworthyURL(configured?.scope?configured.document:locationObject?.href);
  }
  // Page/isolated-frame bootstrap has a separate trust decision. Frame
  // setup calls this before any captured author scripts; never promotes a
  // worker or frame after the first context assignment.
  function setOwnerTrust(value) {
    if(inheritedTrust!==null)throw new TypeError('Crypto owner context already assigned');
    if(typeof value!=='boolean')throw new TypeError('Invalid Crypto owner context');
    inheritedTrust=value;
  }
  const token = {}, instances = new WeakSet(), subtleInstances = new WeakSet();
  function domError(message, name) {
    if (typeof DOMException === 'function') return new DOMException(message, name);
    const error = new Error(message); error.name = name; return error;
  }
  let hashes=null;
  function digestBytes(name, input) {
    if(!hashes) {
      /*__STASIS_NOBLE_BUNDLE__*/
      hashes=__StasisDigestHashes;
    }
    const fn = hashes[name];
    return fn(input);
  }
  const algorithms=Object.freeze({'SHA-1':'sha1','SHA-256':'sha256','SHA-384':'sha384','SHA-512':'sha512'});
  const MAX_DIGEST_BYTES=256*1024,MAX_PENDING_DIGESTS=16,MAX_PENDING_BYTES=1024*1024;
  let pendingBytes=0;
  const pending=[];
  function bufferRef(input) {
    if(viewCheck(input)) {
      let buffer, data=false;
      try{buffer=typedBuffer(input);}catch(_){buffer=dataBuffer(input);data=true;}
      validateBuffer(buffer);
      return {buffer,input,data,view:true};
    }
    validateBuffer(input);
    return {buffer:input,input:null,data:false,view:false};
  }
  function validateBuffer(buffer) {
    // The ordinary ArrayBuffer getter rejects SharedArrayBuffer, including
    // a SharedArrayBuffer underlying an otherwise legitimate typed view.
    bufferLength(buffer);
    if(bufferResizable&&bufferResizable.call(buffer))throw new TypeError('Resizable buffers are not allowed by BufferSource');
  }
  function bytesView(ref) {
    const buffer=ref.buffer;
    // Web IDL's "get a copy of the bytes held by" algorithm gives an empty
    // sequence for detached fixed-length buffers, even detached DataViews.
    if(bufferDetached&&bufferDetached.call(buffer))return new NativeBytes(0);
    const length=ref.view?(ref.data?dataLength(ref.input):typedLength(ref.input)):bufferLength(buffer);
    const offset=ref.view?(ref.data?dataOffset(ref.input):typedOffset(ref.input)):0;
    if(length>MAX_DIGEST_BYTES)throw domError('Digest input exceeds 262144 bytes','QuotaExceededError');
    return new NativeBytes(buffer,offset,length);
  }
  function normalizeAlgorithm(value) {
    const isDictionary=value!==null&&(typeof value==='object'||typeof value==='function');
    const raw=isDictionary?value.name:value;
    if(isDictionary&&raw===undefined)throw new TypeError('Algorithm.name is required');
    if(typeof raw==='symbol')throw new TypeError('Invalid Algorithm.name');
    const canonical=String(raw).replace(/[a-z]/g,c=>c.toUpperCase());
    if(!Object.prototype.hasOwnProperty.call(algorithms,canonical))throw domError('Unrecognized digest algorithm','NotSupportedError');
    return algorithms[canonical];
  }
  class SubtleCrypto {
    constructor(key) {
      if(key!==token)throw new TypeError('Illegal constructor');
      subtleInstances.add(this);
    }
    digest(algorithm,data) {
      // Promise-returning WebIDL failures reject, including invalid receiver.
      try{
        if(!subtleInstances.has(this))throw new TypeError('Illegal invocation');
        if(!isTrusted())throw domError('SubtleCrypto requires a secure context','SecurityError');
        if(arguments.length<2)throw new TypeError('SubtleCrypto.digest requires two arguments');
        const ref=bufferRef(data);
        const name=normalizeAlgorithm(algorithm);
        const input=bytesView(ref);
        if(pending.length>=MAX_PENDING_DIGESTS||pendingBytes+input.length>MAX_PENDING_BYTES)throw domError('Digest queue capacity exceeded','QuotaExceededError');
        // The relevant BufferSource bytes are copied during the method call,
        // before returning the Promise. A later transfer/mutation cannot
        // change the saved input consumed by the pending task.
        const copy=new NativeBytes(input.length);
        byteSet(copy,input);
        return new NativePromise((resolve,reject)=>{
          pending.push({name,copy,resolve,reject});pendingBytes+=copy.length;
        });
      } catch(error){return promiseReject(error);}
    }
  }
  Object.defineProperty(SubtleCrypto.prototype,Symbol.toStringTag,{value:'SubtleCrypto',configurable:true});
  Object.defineProperty(SubtleCrypto.prototype,'digest',{enumerable:true});
  const subtle=new SubtleCrypto(token);
  class Crypto {
    constructor(key) {
      if (key !== token) throw new TypeError('Illegal constructor');
      instances.add(this);
    }
    get subtle(){
      if(!instances.has(this))throw new TypeError('Illegal invocation');
      return isTrusted()?subtle:undefined;
    }
    getRandomValues(array) {
      if (!instances.has(this)) throw new TypeError('Illegal invocation');
      if (!viewCheck(array) || !integerNames.has(typedArrayTag(array))) {
        throw domError('Expected an integer TypedArray', 'TypeMismatchError');
      }
      const length=typedLength(array);
      if (length > 65536) {
        throw domError('The requested byte length exceeds 65536', 'QuotaExceededError');
      }
      const view = new NativeBytes(typedBuffer(array), typedOffset(array), length);
      if (!view.length) return array;
      if (typeof source !== 'function') throw domError('Secure entropy is unavailable', 'OperationError');
      const bytes = source(view.length);
      if (!Array.isArray(bytes) || bytes.length !== view.length ||
          bytes.some(b => !Number.isInteger(b) || b < 0 || b > 255)) {
        throw domError('Invalid secure entropy response', 'OperationError');
      }
      byteSet(view,bytes);
      return array;
    }
    randomUUID() {
      if (!instances.has(this)) throw new TypeError('Illegal invocation');
      const b = this.getRandomValues(new NativeBytes(16));
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const hex = Array.from(b, v => v.toString(16).padStart(2, '0')).join('');
      return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
    }
  }
  Object.defineProperty(Crypto.prototype,Symbol.toStringTag,{value:'Crypto',configurable:true});
  Object.defineProperty(Crypto.prototype,'subtle',{enumerable:true});
  Object.defineProperty(globalThis, 'Crypto', {value:Crypto,writable:true,configurable:true});
  Object.defineProperty(globalThis, 'crypto', {value:new Crypto(token),configurable:true,enumerable:true});
  // Dynamic document compatibility in the same guest, and a fixed inherited
  // context for worker/frame, rather than declaring every guest secure.
  Object.defineProperty(globalThis,'SubtleCrypto',{get(){return isTrusted()?SubtleCrypto:undefined;},configurable:true});
  Object.defineProperty(globalThis,'isSecureContext',{get:isTrusted,enumerable:true,configurable:false});
  // Dedicated crypto tasks are not author-setTimeout IDs: user code cannot
  // cancel a pending digest via clearTimeout. Consume at most one per turn.
  function pump(){
    if(!pending.length)return 0;
    const job=pending.shift();pendingBytes-=job.copy.length;
    try{
      const hash=digestBytes(job.name,job.copy);
      const result=new NativeBytes(hash.length);byteSet(result,hash);
      job.resolve(result.buffer);
    }catch(error){job.reject(domError('Digest computation failed','OperationError'));}
    return 1;
  }
  return Object.freeze({pump,isTrusted,setOwnerTrust});
}
const __stasisCryptoRealm=__stasisInstallCryptoRealm();
{
  const run=globalThis.__stasisRunTimers;
  globalThis.__stasisRunTimers=turn=>run(turn)+__stasisCryptoRealm.pump();
}
