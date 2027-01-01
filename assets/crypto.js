// Only the random source is host-provided. No PRNG state is checkpointed:
// new calls after a restore/fork must obtain fresh operating-system entropy.
(() => {
  const source = globalThis.__stasisRandomBytes;
  const integerNames = new Set([
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array',
    'Uint16Array', 'Int32Array', 'Uint32Array', 'BigInt64Array', 'BigUint64Array'
  ]);
  const typedArrayTag = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag
  ).get;
  const token = {};
  const instances = new WeakSet();
  function domError(message, name) {
    if (typeof DOMException === 'function') return new DOMException(message, name);
    const error = new Error(message); error.name = name; return error;
  }
  class Crypto {
    constructor(key) {
      if (key !== token) throw new TypeError('Illegal constructor');
      instances.add(this);
    }
    getRandomValues(array) {
      if (!instances.has(this)) throw new TypeError('Illegal invocation');
      if (!ArrayBuffer.isView(array) || !integerNames.has(typedArrayTag.call(array))) {
        throw domError('Expected an integer TypedArray', 'TypeMismatchError');
      }
      if (array.byteLength > 65536) {
        throw domError('The requested byte length exceeds 65536', 'QuotaExceededError');
      }
      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      if (!view.length) return array;
      if (typeof source !== 'function') throw domError('Secure entropy is unavailable', 'OperationError');
      const bytes = source(view.length);
      if (!Array.isArray(bytes) || bytes.length !== view.length ||
          bytes.some(b => !Number.isInteger(b) || b < 0 || b > 255)) {
        throw domError('Invalid secure entropy response', 'OperationError');
      }
      view.set(bytes);
      return array;
    }
    randomUUID() {
      if (!instances.has(this)) throw new TypeError('Illegal invocation');
      const b = this.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const hex = Array.from(b, v => v.toString(16).padStart(2, '0')).join('');
      return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
    }
  }
  // SubtleCrypto is intentionally not exposed; this provides only genuine
  // Web Crypto CSPRNG functionality, no fake digest/encryption operations.
  Object.defineProperty(globalThis, 'Crypto', {value:Crypto,writable:true,configurable:true});
  Object.defineProperty(globalThis, 'crypto', {value:new Crypto(token),configurable:true,enumerable:true});
})();
