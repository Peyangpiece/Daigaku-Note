// 同期で送る中身の名前と包むことを別のスレッドで行う（src/main/cloud/crypto-thread.js）：その場で作るものと同じになる
import test from 'node:test';
import assert from 'node:assert/strict';
import {offThreadCrypto} from '../src/main/cloud/crypto-thread.js';
import {blobName} from '../src/shared/vault-keys.js';
import {openBlob} from '../src/shared/vault.js';

test('別のスレッドで作った名前はその場のものと同じ、包んだものは開ける。渡した中身は変わらない', async () => {
  const nameKey = new Uint8Array(32).fill(5);
  const encKey = new Uint8Array(32).fill(9);
  const plain = Buffer.from('PDF の中身'.repeat(5000)); // Buffer（ほかと中身を分け合うことがある）
  const copy = Buffer.from(plain);
  const name = await offThreadCrypto.name(nameKey, plain);
  assert.equal(name, blobName(nameKey, plain));
  const blob = await offThreadCrypto.seal(encKey, plain, name);
  assert.deepEqual(Buffer.from(openBlob(encKey, blob, name)), copy);
  assert.deepEqual(plain, copy, '渡した中身はそのまま');
  const u8 = new Uint8Array(copy); // ちょうどの大きさの Uint8Array も
  assert.equal(await offThreadCrypto.name(nameKey, u8), name);
  assert.equal(u8.length, copy.length, '渡したあとも使える');
});
