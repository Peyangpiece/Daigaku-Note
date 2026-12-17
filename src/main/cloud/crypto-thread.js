// 同期で送る中身の名前（ハッシュ）と包むこと（XChaCha20-Poly1305）を、メインとは別のスレッド（worker_threads）で行う（v0.43.4）。
// どちらも JavaScript で書いた暗号（@noble）で、20 MB の PDF で合わせて 0.25 秒ほど（Surface などではその数倍）メインが止まる。
// メインはペンの入力も受け渡すので、上書き保存のあと（書き込んだ PDF を同期で送るとき）に、書いている線が引っかかっていた。
// - スレッドは 1 つを作り置きして使い回す。作れない・止まったときはメインで行う（前と同じ）
// - このファイルを worker として開いたときは、頼まれたものを順に作って返す
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {sealBlob} from '../../shared/vault.js';
import {blobName} from '../../shared/vault-keys.js';

/** 写し（スレッドへ渡す。ほかと中身を分け合っている Buffer も、そのまま渡せる形にする） */
const own = (u8) => {
  if (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength && !(u8 instanceof Buffer)) return u8;
  const out = new Uint8Array(u8.byteLength);
  out.set(u8);
  return out;
};

let worker = null;
let failed = false;
let seq = 0;
const waiting = new Map();
const hold = (w) => (waiting.size ? w.ref() : w.unref());

function failAll(e) {
  for (const p of waiting.values()) p.reject(e);
  waiting.clear();
}

function thread() {
  if (worker || failed) return worker;
  try {
    const w = new Worker(new URL(import.meta.url), {workerData: {cryptoThread: true}});
    w.unref();
    w.on('message', ({id, value, error}) => {
      const p = waiting.get(id);
      if (!p) return;
      waiting.delete(id);
      hold(w);
      if (error) p.reject(new Error(error));
      else p.resolve(value);
    });
    w.on('error', (e) => {
      if (worker === w) worker = null;
      failAll(e);
    });
    w.on('exit', (code) => {
      if (worker === w) worker = null;
      failAll(new Error(`暗号のスレッドが止まりました（${code}）`));
    });
    worker = w;
  } catch (e) {
    console.warn('暗号のスレッドを始められませんでした。メインで行います', e);
    failed = true;
  }
  return worker;
}

function ask(op, key, bytes, name) {
  const w = thread();
  if (!w) return null;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    waiting.set(id, {resolve, reject});
    hold(w);
    const b = own(bytes);
    w.postMessage({id, op, key: own(key), bytes: b, name}, b === bytes ? [] : [b.buffer]);
  });
}

/** 別のスレッドで（だめならメインで）。relay.js・sync.js の crypto に渡す */
export const offThreadCrypto = {
  async name(nameKey, bytes) {
    try {
      const r = ask('name', nameKey, bytes);
      if (r) return await r;
    } catch (e) {
      console.warn('暗号のスレッドで名前を作れませんでした。メインで作ります', e.message);
    }
    return blobName(nameKey, bytes);
  },
  async seal(encKey, bytes, name) {
    try {
      const r = ask('seal', encKey, bytes, name);
      if (r) return await r;
    } catch (e) {
      console.warn('暗号のスレッドで包めませんでした。メインで包みます', e.message);
    }
    return sealBlob(encKey, bytes, name);
  }
};

if (!isMainThread && workerData?.cryptoThread) {
  parentPort.on('message', ({id, op, key, bytes, name}) => {
    try {
      if (op === 'name') parentPort.postMessage({id, value: blobName(key, bytes)});
      else {
        const out = sealBlob(key, bytes, name);
        parentPort.postMessage({id, value: out}, [out.buffer]);
      }
    } catch (e) {
      parentPort.postMessage({id, error: e?.message ?? String(e)});
    }
  });
}
