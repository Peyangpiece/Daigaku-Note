// 秘密の保管（src/main/secrets.js）：壊れたファイルでほかの秘密を消さない・書き終えてから入れ替える（v0.32.9）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createSecrets} from '../src/main/secrets.js';

const fake = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`x${s}`),
  decryptString: (b) => {
    const s = b.toString();
    if (!s.startsWith('x')) throw new Error('復号できない');
    return s.slice(1);
  }
};

test('書いて読む。書きかけのファイルは残さない', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  const file = path.join(dir, 'secrets.json');
  const s = createSecrets(file, null, fake);
  await s.set('a', {v: 1});
  await s.set('b', 2);
  assert.deepEqual(await s.get('a'), {v: 1});
  assert.equal(await s.get('b'), 2);
  assert.deepEqual(fs.readdirSync(dir), ['secrets.json']);
});

test('壊れたファイル：書き直す前に写しを残す', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  const file = path.join(dir, 'secrets.json');
  fs.writeFileSync(file, '{"a": "eHt9');
  const warns = [];
  const s = createSecrets(file, {warn: (m) => warns.push(m)}, fake);
  assert.equal(await s.get('a'), null);
  await s.set('b', 1);
  assert.equal(fs.readFileSync(`${file}.broken`, 'utf8'), '{"a": "eHt9');
  assert.equal(await s.get('b'), 1);
  assert.equal(warns.length, 1);
});

test('復号できない鍵は「読めない」と分かる', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-'));
  const file = path.join(dir, 'secrets.json');
  fs.writeFileSync(file, JSON.stringify({'cloud.key': Buffer.from('yyy').toString('base64')}));
  const s = createSecrets(file, null, fake);
  assert.equal(await s.get('cloud.key'), null);
  assert.equal(s.isLocked('cloud.key'), true);
});
