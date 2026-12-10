#!/usr/bin/env node
// 有料版のコードを作る（開発者が自分の Mac で使う。docs/PLAN.md）。
//
//   node scripts/plan-code.mjs init                 鍵を作る（秘密鍵は ~/.daigaku-note/plan-key.pem。公開鍵を表示する）
//   node scripts/plan-code.mjs issue --days 30      30 日使えるコードを作る（--until 2027-03-31 で日付も指定できる）
//   node scripts/plan-code.mjs check <コード>       コードを確かめる（公開鍵は src/main/plan.js の PLAN_PUBLIC_KEY）
//
// 秘密鍵は、リポジトリにも Actions にも入れない（このリポジトリは公開）。なくすと、新しいコードを作れなくなる
// （そのときは init し直して公開鍵を差し替える。前の鍵で作ったコードは使えなくなる）
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {CODE_PREFIX, encodePayload, toBase32} from '../src/shared/plan.js';
import {PLAN_PUBLIC_KEY, publicKeyFrom, verifyCode} from '../src/main/plan.js';

const KEY_FILE = process.env.PLAN_KEY_FILE || path.join(os.homedir(), '.daigaku-note', 'plan-key.pem');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const fail = (m) => {
  console.error(m);
  process.exit(1);
};
const rawPublic = (key) => crypto.createPublicKey(key).export({format: 'der', type: 'spki'}).subarray(-32);

if (cmd === 'init') {
  if (fs.existsSync(KEY_FILE))
    fail(`もう鍵があります：${KEY_FILE}（作り直すなら、先にこのファイルを別の場所へ移してください）`);
  const {privateKey} = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(KEY_FILE), {recursive: true, mode: 0o700});
  fs.writeFileSync(KEY_FILE, privateKey.export({format: 'pem', type: 'pkcs8'}), {mode: 0o600});
  console.log(`秘密鍵を保存しました：${KEY_FILE}（人に渡さない。リポジトリに入れない）`);
  console.log(`公開鍵（src/main/plan.js の PLAN_PUBLIC_KEY に入れる。人に見せてよい）：`);
  console.log(rawPublic(privateKey).toString('base64'));
} else if (cmd === 'issue') {
  if (!fs.existsSync(KEY_FILE)) fail(`鍵がありません：${KEY_FILE}（先に init してください）`);
  const privateKey = crypto.createPrivateKey(fs.readFileSync(KEY_FILE));
  let expDays;
  if (opt('until')) {
    const t = Date.parse(`${opt('until')}T00:00:00Z`);
    if (Number.isNaN(t)) fail('--until は 2027-03-31 の形で入れてください');
    expDays = Math.floor(t / 86_400_000);
  } else {
    const days = Number(opt('days'));
    if (!Number.isInteger(days) || days < 1 || days > 3660) fail('--days に 1〜3660 の日数を入れてください');
    expDays = Math.floor(Date.now() / 86_400_000) + days;
  }
  const id = crypto.randomBytes(4).readUInt32BE(0);
  const payload = encodePayload({id, expDays});
  const sig = crypto.sign(null, payload, privateKey);
  const body = toBase32(Buffer.concat([payload, sig]));
  const code = CODE_PREFIX + body.match(/.{1,5}/g).join('-');
  console.log(code);
  console.error(`番号 ${id}・${new Date(expDays * 86_400_000).toISOString().slice(0, 10)} の終わり（UTC）まで使えます`);
  if (PLAN_PUBLIC_KEY && rawPublic(privateKey).toString('base64') !== PLAN_PUBLIC_KEY)
    console.error('注意：この秘密鍵は、アプリに入っている公開鍵と組になっていません');
} else if (cmd === 'check') {
  const key = publicKeyFrom(opt('key') ?? PLAN_PUBLIC_KEY);
  if (!key) fail('公開鍵がありません（src/main/plan.js の PLAN_PUBLIC_KEY か --key）');
  const v = verifyCode(rest.filter((a, i) => !a.startsWith('--') && rest[i - 1] !== '--key').join(''), {
    publicKey: key
  });
  console.log(
    v.ok
      ? `正しいコード：番号 ${v.id}・${v.expired ? '期限切れ' : '使える'}（${v.expiresAt.toISOString()} まで）`
      : v.message
  );
  process.exit(v.ok && !v.expired ? 0 : 1);
} else {
  fail('使い方：node scripts/plan-code.mjs init | issue --days 30 | issue --until 2027-03-31 | check <コード>');
}
