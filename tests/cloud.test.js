// 同期のサーバーでそろえる（docs/SYNC.md）：包み方・鍵・ログイン・置き場・送り出し
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openBlob, openJson, sealBlob, sealJson} from '../src/shared/vault.js';
import {blobName, deriveKeys, fingerprint, newMasterKey} from '../src/main/cloud/keys.js';
import {DB_NAME, MANIFEST, createPusher} from '../src/main/cloud/sync.js';
import {createCloud} from '../src/main/cloud/index.js';
import {createSyncServer, fetchHttp} from '../src/shared/cloud-server.js';
import {memSyncServer} from './sync-server-mem.js';

const enc = new TextEncoder();

// ---- 包み方・鍵 ----
test('vault：包んで開ける。名前・鍵が違う・書き換えは開けない', () => {
  const {enc: key} = deriveKeys(newMasterKey());
  const blob = sealBlob(key, enc.encode('ノート'), 'f-abc');
  assert.equal(String.fromCharCode(...blob.subarray(0, 4)), 'PNV1');
  assert.equal(new TextDecoder().decode(openBlob(key, blob, 'f-abc')), 'ノート');
  assert.throws(() => openBlob(key, blob, 'f-xyz'), /鍵が違う/);
  assert.throws(() => openBlob(deriveKeys(newMasterKey()).enc, blob, 'f-abc'), /鍵が違う/);
  const bad = blob.slice();
  bad[bad.length - 1] ^= 1;
  assert.throws(() => openBlob(key, bad, 'f-abc'), /壊れて/);
  assert.throws(() => openBlob(key, enc.encode('x'.repeat(60)), 'f-abc'), /暗号化した中身ではありません/);
  // 同じ中身でも毎回違う（使い捨ての番号）
  assert.notDeepEqual(sealBlob(key, enc.encode('a'), 'n'), sealBlob(key, enc.encode('a'), 'n'));
  assert.deepEqual(openJson(key, sealJson(key, {a: [1]}, MANIFEST), MANIFEST), {a: [1]});
});

test('鍵：用途ごとの鍵は元の鍵から決まる。資料の名前は中身と鍵から決まり、中身のハッシュは分からない', () => {
  const m = newMasterKey();
  assert.deepEqual(deriveKeys(m), deriveKeys(m));
  assert.notDeepEqual(deriveKeys(m).enc, deriveKeys(m).name);
  const a = blobName(deriveKeys(m).name, enc.encode('PDF'));
  assert.match(a, /^f-[0-9a-f]{40}$/);
  assert.equal(a, blobName(deriveKeys(m).name, enc.encode('PDF')));
  assert.notEqual(a, blobName(deriveKeys(newMasterKey()).name, enc.encode('PDF')));
  assert.match(fingerprint(m), /^[0-9A-F]{8}$/);
  assert.throws(() => deriveKeys(new Uint8Array(3)), /鍵が不正/);
});

// ---- 置き場（同期のサーバー）----
/** 同期のサーバーの偽物（server/plan-worker の sync.js をメモリで動かす）。1 つのアカウント */
function fakeDrive() {
  const srv = memSyncServer();
  let token = null;
  const login = async () =>
    (token ??= (
      await (
        await srv.fetch('https://api.daigakunote.com/sync/login', {
          method: 'POST',
          body: JSON.stringify({email: 'a@example.com', auth: 'T'.repeat(43), create: true})
        })
      ).json()
    ).token);
  const files = {
    values: () => [...srv.objects].map(([k, bytes]) => ({name: k.slice(k.indexOf('/') + 1), bytes})),
    get size() {
      return srv.objects.size;
    }
  };
  const drive = () => createSyncServer({http: fetchHttp(srv.fetch), getToken: login, sleep: async () => {}});
  return {srv, files, fetch: srv.fetch, drive, token: login};
}

// ---- 送り出し ----
function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dn-cloud-'));
  const userData = path.join(dir, 'ud');
  mkdirSync(path.join(userData, 'photos'), {recursive: true});
  writeFileSync(path.join(userData, 'photos', 'p1.jpg'), 'PHOTO');
  const f1 = path.join(dir, 'a.pdf');
  const f2 = path.join(dir, 'b.docx');
  writeFileSync(f1, 'PDF-A');
  writeFileSync(f2, 'DOC-B');
  const mats = [
    {id: 'M1', name: 'a.pdf', path: f1, status: 'ok', sha256: 'h1'},
    {id: 'M2', name: 'b.docx', path: f2, status: 'ok', sha256: 'h2'},
    {id: 'M3', name: 'gone.pdf', path: path.join(dir, 'gone.pdf'), status: 'missing'}
  ];
  let dbText = 'DB-1';
  const reads = [];
  const fake = fakeDrive();
  const drive = fake.drive();
  const master = newMasterKey();
  const pusher = (m = master) =>
    createPusher({
      drive,
      master: m,
      exportDb: (file) => writeFileSync(file, dbText),
      materials: () => mats,
      readMaterial: async (m) => {
        reads.push(m.id);
        return new Uint8Array(Buffer.from(m.id === 'M1' ? 'PDF-A' : 'DOC-B'));
      },
      userData,
      device: 'pc'
    });
  return {fake, drive, master, pusher, mats, reads, setDb: (t) => (dbText = t)};
}

test('送り出し：資料・アプリのファイル・データベース・目録を暗号化して送る。目録から中身を開ける', async () => {
  const {fake, master, pusher, reads} = setup();
  const r = await pusher().push();
  assert.equal(r.uploaded, 5); // 資料 2・写真 1・データベース・目録
  const names = [...fake.files.values()].map((f) => f.name);
  assert.ok(names.includes(MANIFEST) && names.includes(DB_NAME));
  // ドライブには平文が無い
  for (const f of fake.files.values()) assert.ok(!Buffer.from(f.bytes).toString().includes('PDF-A'));
  const keys = deriveKeys(master);
  const mf = [...fake.files.values()].find((f) => f.name === MANIFEST);
  const m = openJson(keys.enc, mf.bytes, MANIFEST);
  assert.deepEqual(Object.keys(m.materials).sort(), ['M1', 'M2']);
  assert.ok(m.files['photos/p1.jpg']);
  const blob = [...fake.files.values()].find((f) => f.name === m.materials.M1.name);
  assert.equal(Buffer.from(openBlob(keys.enc, blob.bytes, blob.name)).toString(), 'PDF-A');
  assert.deepEqual(reads.sort(), ['M1', 'M2']);
});

test('送り出し：変わっていなければ読まずに何も送らない。変わった資料・データベースだけ送り、外れたものは消す', async () => {
  const {fake, pusher, mats, reads, setDb} = setup();
  await pusher().push();
  reads.length = 0;
  let r = await pusher().push();
  assert.deepEqual([r.uploaded, r.removed, r.skipped], [0, 0, true]);
  assert.deepEqual(reads, [], '変わっていない資料は読まない');
  // 資料を 1 つ外し、データベースを変える
  mats.splice(1, 1);
  setDb('DB-2');
  // 行ごとの変更のかたまり（c-。docs/SYNC.md §16）は目録になくても消さない
  await fake.drive().put('c-ipad-001700000000000-0000000001', new Uint8Array([1]));
  r = await pusher().push();
  assert.equal(r.uploaded, 2); // データベース・目録
  assert.equal(r.removed, 1); // 外した資料
  assert.equal(fake.files.size, 5);
  assert.ok([...fake.files.values()].some((f) => f.name.startsWith('c-ipad-')));
});

test('送り出し：ほかの鍵で作ったものがドライブにあれば止まり、消さない', async () => {
  const {fake, pusher} = setup();
  await pusher().push();
  const before = fake.files.size;
  await assert.rejects(pusher(newMasterKey()).push(), /鍵が違う/);
  assert.equal(fake.files.size, before);
});

// ---- 連携 ----
/** 1 台のパソコン（設定とキーチェーンはメモリ） */
function pcDevice(fake, {key = null, settings = new Map()} = {}) {
  const store = new Map();
  if (key) store.set('cloud.key', Buffer.from(key).toString('base64'));
  const repo = {
    getSetting: (k, d) => settings.get(k) ?? d,
    setSetting: (k, v) => settings.set(k, v),
    removeSetting: (k) => settings.delete(k)
  };
  const secrets = {
    get: async (k) => store.get(k) ?? null,
    set: async (k, v) => void store.set(k, v),
    remove: async (k) => void store.delete(k)
  };
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-cloud-dev-'));
  const cloud = createCloud({
    repo,
    secrets,
    fetch: fake.fetch,
    exportDb: (f) => writeFileSync(f, 'DB'),
    materials: () => [],
    readMaterial: async () => new Uint8Array(),
    userData
  });
  return {cloud, store, settings};
}

test('ログイン：ログインしていなければ送らない。ないアカウントは unknown。作ると鍵を合言葉で包んで置き、ほかの端末は同じ合言葉で同じ鍵を使う', async () => {
  const fake = fakeDrive();
  const pc = pcDevice(fake);
  const st = await pc.cloud.status();
  assert.deepEqual(
    {...st},
    {
      ready: true,
      linked: false,
      locked: false,
      passphrase: false,
      email: null,
      linkedAt: null,
      last: null,
      busy: false,
      fingerprint: null
    }
  );
  await assert.rejects(pc.cloud.push(), /ログインしていません/);
  await assert.rejects(pc.cloud.link({email: 'nope', passphrase: 'x'}), /メールアドレスの形/);
  const pass = 'ながいあいことばです2026';
  assert.deepEqual(await pc.cloud.link({email: 'Hanako@Example.com', passphrase: pass}), {
    ok: false,
    unknown: true,
    email: 'hanako@example.com'
  });
  await assert.rejects(pc.cloud.link({email: 'hanako@example.com', passphrase: 'short', create: true}), /10 文字以上/);
  const r = await pc.cloud.link({email: 'hanako@example.com', passphrase: pass, create: true});
  assert.deepEqual([r.ok, r.created, r.email], [true, true, 'hanako@example.com']);
  const s = await pc.cloud.status();
  assert.deepEqual([s.linked, s.locked, s.passphrase, s.email], [true, false, true, 'hanako@example.com']);
  // サーバーにあるのは包んだ鍵だけ（鍵・合言葉そのものは置かない）
  const ring = [...fake.files.values()].find((f) => f.name === 'keyring');
  assert.ok(ring);
  assert.ok(!Buffer.from(ring.bytes).toString().includes(pc.store.get('cloud.key')));
  assert.ok(!Buffer.from(ring.bytes).toString().includes(pass));
  await pc.cloud.push();
  // 2 台目：同じメールアドレスと合言葉でログインすると、同じ鍵になる（合言葉をもう 1 度聞かない）
  const pc2 = pcDevice(fake);
  await assert.rejects(pc2.cloud.link({email: 'hanako@example.com', passphrase: 'ちがうあいことばです'}), /違います/);
  const r2 = await pc2.cloud.link({email: 'hanako@example.com', passphrase: pass});
  assert.equal(r2.created, false);
  assert.equal(pc2.store.get('cloud.key'), pc.store.get('cloud.key'));
  // 合言葉を変える：ログインの合言葉も変わり、ほかの端末はログアウトする
  await pc.cloud.setPassphrase('あたらしいあいことば2027');
  await assert.rejects(pc2.cloud.push(), /ログインし直して/);
  const pc3 = pcDevice(fake);
  await assert.rejects(pc3.cloud.link({email: 'hanako@example.com', passphrase: pass}), /違います/);
  await pc3.cloud.link({email: 'hanako@example.com', passphrase: 'あたらしいあいことば2027'});
  assert.equal(pc3.store.get('cloud.key'), pc.store.get('cloud.key'));
  // ログアウト：サーバーのデータは残る
  await pc3.cloud.unlink();
  assert.equal((await pc3.cloud.status()).linked, false);
  assert.ok(fake.files.size > 0);
  // アカウントを消す：サーバーのデータもすべて消える
  await pc.cloud.deleteAccount();
  assert.equal(fake.files.size, 0);
  assert.equal((await pc.cloud.status()).linked, false);
});

test('ログイン：前の版で鍵の合言葉をログインと別に決めていたら、鍵の合言葉を聞く（locked）', async () => {
  const {makeKeyring, keyringBytes} = await import('../src/shared/keyring.js');
  const fake = fakeDrive();
  const pc = pcDevice(fake);
  await pc.cloud.link({email: 'a@b.jp', passphrase: 'ろぐいんのあいことば1', create: true});
  // 別の合言葉で包んだ別の鍵を置く（前の版の iPad が決めたもの）
  const other = newMasterKey();
  const drive = createSyncServer({
    http: fetchHttp(fake.fetch),
    getToken: async () => pc.store.get('cloud.session').token
  });
  await drive.put('keyring', keyringBytes(await makeKeyring(other, 'かぎのあいことば22')));
  const pc2 = pcDevice(fake);
  const r = await pc2.cloud.link({email: 'a@b.jp', passphrase: 'ろぐいんのあいことば1'});
  assert.equal(r.needPassphrase, true);
  assert.equal((await pc2.cloud.status()).locked, true);
  await pc2.cloud.unlock('かぎのあいことば22');
  assert.equal((await pc2.cloud.status()).fingerprint, fingerprint(other));
});

test('有料版：証明（招待コード・サブスクリプションの証明）をアカウントに渡す（同じものは 1 度だけ）', async () => {
  const seen = [];
  const srv = memSyncServer({
    verifyPlan: async (c) => (
      seen.push(c),
      c === 'PN1-GOOD' ? {ok: true, id: 1, until: Date.now() + 86_400_000} : {ok: false}
    )
  });
  const proofs = ['PN1-GOOD', null, 'PN1-BAD'];
  const settings = new Map();
  const store = new Map();
  const cloud = createCloud({
    repo: {
      getSetting: (k, d) => settings.get(k) ?? d,
      setSetting: (k, v) => settings.set(k, v),
      removeSetting: (k) => settings.delete(k)
    },
    secrets: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k)
    },
    fetch: srv.fetch,
    planProofs: () => proofs,
    exportDb: (f) => writeFileSync(f, 'DB'),
    materials: () => [],
    readMaterial: async () => new Uint8Array(),
    userData: mkdtempSync(path.join(tmpdir(), 'dn-cloud-plan-'))
  });
  await cloud.syncPlan(); // ログインしていなければ何もしない
  assert.deepEqual(seen, []);
  await cloud.link({email: 'p@b.jp', passphrase: 'ゆうりょうばんのあいことば', create: true});
  assert.deepEqual(seen.slice(0, 2), ['PN1-GOOD', 'PN1-BAD']);
  assert.equal((await cloud.usage()).paid, true);
  await cloud.syncPlan();
  assert.equal(seen.filter((c) => c === 'PN1-GOOD').length, 1, '渡せたものは 2 度は渡さない');
  assert.ok(seen.filter((c) => c === 'PN1-BAD').length >= 2, '渡せなかったものは次にまた渡す');
});

test('有料版：管理者がアカウントに付けたコード（grant）を受け取る（1 時間に 1 度聞く。v0.37.0）', async () => {
  const srv = memSyncServer({verifyPlan: async () => ({ok: true, id: 3, until: Date.now() + 86_400_000})});
  const settings = new Map();
  const store = new Map();
  const got = [];
  let t = Date.now();
  const cloud = createCloud({
    repo: {
      getSetting: (k, d) => settings.get(k) ?? d,
      setSetting: (k, v) => settings.set(k, v),
      removeSetting: (k) => settings.delete(k)
    },
    secrets: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k)
    },
    fetch: srv.fetch,
    onGrant: (code) => got.push(code),
    now: () => new Date(t),
    exportDb: (f) => writeFileSync(f, 'DB'),
    materials: () => [],
    readMaterial: async () => new Uint8Array(),
    userData: mkdtempSync(path.join(tmpdir(), 'dn-cloud-grant-'))
  });
  await cloud.link({email: 'g@b.jp', passphrase: 'かんりしゃがつけるあいことば', create: true});
  assert.deepEqual(got, []);
  // 管理者ページで付ける
  await [...srv.accounts.values()][0].grant('PN1-GRANTED', {id: 3, until: Date.now() + 86_400_000});
  await cloud.syncPlan();
  assert.deepEqual(got, [], '1 時間のうちは聞き直さない');
  t += 3600_001;
  await cloud.syncPlan();
  assert.deepEqual(got, ['PN1-GRANTED']);
});

test('送り出し：資料を授業ごとにまとめた形（repo.listMaterialsAll）で渡されても送る（v0.23.1 で直した）', async () => {
  const {fake, drive, master} = setup();
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-cloud-grouped-'));
  const grouped = {C1: [{id: 'M1', status: 'ok', path: '/x/a.pdf', sha256: 'h1', name: 'a.pdf'}]};
  const r = await createPusher({
    drive,
    master,
    exportDb: (file) => writeFileSync(file, 'DB'),
    materials: () => grouped,
    readMaterial: async () => new Uint8Array(Buffer.from('PDF')),
    userData,
    device: 'pc'
  }).push();
  assert.equal(r.uploaded, 3); // 資料 1・データベース・目録
  const mf = [...fake.files.values()].find((f) => f.name === MANIFEST);
  assert.deepEqual(Object.keys(openJson(deriveKeys(master).enc, mf.bytes, MANIFEST).materials), ['M1']);
});

test('つなぎ方：main.js は資料を授業ごとの形から並びにして送り出しに渡す', () => {
  const main = readFileSync(new URL('../src/main/main.js', import.meta.url), 'utf8');
  assert.match(main, /materials: \(\) => Object\.values\(repo\.listMaterialsAll\(\)\)\.flat\(\)/);
});

test('合言葉：鍵を合言葉で包んでドライブに置き、ほかの端末は合言葉で同じ鍵を開く。送っても合言葉の鍵は消さない', async () => {
  const {toB64, fromB64} = await import('../src/shared/mobile-wire.js');
  const fake = fakeDrive();
  const fetch = fake.fetch;
  const session = {token: await fake.token()};
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-cloud-pass-'));
  const device = (key) => {
    const settings = new Map([['cloud.account', {email: 'a@example.com'}]]);
    const store = new Map([['cloud.session', session]]);
    if (key) store.set('cloud.key', toB64(key));
    const repo = {
      getSetting: (k, d) => settings.get(k) ?? d,
      setSetting: (k, v) => settings.set(k, v),
      removeSetting: (k) => settings.delete(k)
    };
    const secrets = {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k)
    };
    const cloud = createCloud({
      repo,
      secrets,
      fetch,
      exportDb: (f) => writeFileSync(f, 'DB'),
      materials: () => [],
      readMaterial: async () => new Uint8Array(),
      userData
    });
    return {cloud, store};
  };
  const master = newMasterKey();
  const pc = device(master);
  await assert.rejects(pc.cloud.setPassphrase('short'), /10 文字以上/);
  await pc.cloud.setPassphrase('ながいあいことばです');
  assert.equal((await pc.cloud.status()).passphrase, true);
  const names = () => [...fake.files.values()].map((f) => f.name);
  assert.ok(names().includes('keyring'));
  // ドライブにあるのは包んだ鍵だけ（鍵そのものは置かない）
  const ring = [...fake.files.values()].find((f) => f.name === 'keyring');
  assert.ok(!Buffer.from(ring.bytes).toString().includes(toB64(master)));
  await pc.cloud.push();
  assert.ok(names().includes('keyring'), '送っても消さない');
  // 鍵のない端末：合言葉で開く
  const other = device(null);
  assert.equal((await other.cloud.status()).locked, true);
  await assert.rejects(other.cloud.unlock('ちがうあいことばです'), /合言葉が違います/);
  await other.cloud.unlock('ながいあいことばです');
  assert.deepEqual(fromB64(other.store.get('cloud.key')), master);
  assert.equal((await other.cloud.status()).fingerprint, fingerprint(master));
});

test('送り出し：送った端末の種類を目録に書く。ほかの端末のデータがあれば送らない（上書きして消さない）', async () => {
  const {fake, drive, master} = setup();
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-cloud-origin-'));
  const make = (origin, allow) =>
    createPusher({
      drive,
      master,
      exportDb: (file) => writeFileSync(file, `DB-${origin}`),
      materials: () => [],
      readMaterial: async () => new Uint8Array(),
      userData,
      device: origin === 'ipad' ? 'iPad-1' : 'pc',
      origin,
      allow
    });
  // iPad だけで始めて送った
  const r = await make('ipad').push();
  assert.equal(r.manifest.origin, 'ipad');
  // パソコンは iPad のデータを上書きしない（main/cloud/index.js と同じ決まり）
  const pcAllow = (prev) => (prev?.origin === 'ipad' ? 'iPad のデータがあります' : null);
  await assert.rejects(make('pc', pcAllow).push(), /iPad のデータがあります/);
  const mf = [...fake.files.values()].find((f) => f.name === MANIFEST);
  assert.equal(openJson(deriveKeys(master).enc, mf.bytes, MANIFEST).origin, 'ipad', '目録はそのまま');
});

test('パソコン：iPad が送ったデータは、取り込むまで上書きしない（画面に「取り込む」を出す）。取り込んだあとは送る', async () => {
  const {toB64} = await import('../src/shared/mobile-wire.js');
  const {IPAD_HELD} = await import('../src/main/cloud/index.js');
  const {ADOPTED} = await import('../src/main/cloud/adopt.js');
  const fake = fakeDrive();
  const fetch = fake.fetch;
  const session = {token: await fake.token()};
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-cloud-held-'));
  const master = newMasterKey();
  // iPad が送った
  const ipad = await createPusher({
    drive: fake.drive(),
    master,
    exportDb: (f) => writeFileSync(f, 'DB-ipad'),
    materials: () => [],
    readMaterial: async () => new Uint8Array(),
    userData,
    device: 'iPad-1',
    origin: 'ipad'
  }).push();
  const settings = new Map([['cloud.account', {email: 'a@example.com'}]]);
  const store = new Map([
    ['cloud.session', session],
    ['cloud.key', toB64(master)]
  ]);
  const cloud = createCloud({
    repo: {
      getSetting: (k, d) => settings.get(k) ?? d,
      setSetting: (k, v) => settings.set(k, v),
      removeSetting: (k) => settings.delete(k)
    },
    secrets: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k)
    },
    fetch,
    exportDb: (f) => writeFileSync(f, 'DB-pc'),
    materials: () => [],
    readMaterial: async () => new Uint8Array(),
    userData
  });
  await assert.rejects(cloud.push(), (e) => e.message === IPAD_HELD);
  assert.equal((await cloud.status()).last.ipad, true, '画面に「iPad のデータを取り込む」を出す');
  // 取り込んだ（次の起動で入れ替わったデータベースに、取り込んだ目録の時刻が入っている）
  settings.set(ADOPTED, ipad.manifest.at);
  const r = await cloud.push();
  assert.equal(r.manifest.origin, 'pc');
  assert.equal((await cloud.status()).last.ok, true);
});

test('パソコン：ほかのパソコンが送ったデータは上書きしない（入れ直した空のパソコンでドライブの資料を消さない）。置き換えると決めたら送る', async () => {
  const {toB64} = await import('../src/shared/mobile-wire.js');
  const {OTHER_HELD, BASE} = await import('../src/main/cloud/index.js');
  const fake = fakeDrive();
  const fetch = fake.fetch;
  const session = {token: await fake.token()};
  const master = newMasterKey();
  /** 1 台のパソコン（同じアカウント・同じ鍵）。mats：そのパソコンにある資料 */
  const pc = (name, mats, legacy = null) => {
    const settings = new Map([['cloud.account', {email: 'a@example.com'}]]);
    if (legacy) settings.set('cloud.last', legacy);
    const store = new Map([
      ['cloud.session', session],
      ['cloud.key', toB64(master)]
    ]);
    const cloud = createCloud({
      repo: {
        getSetting: (k, d) => settings.get(k) ?? d,
        setSetting: (k, v) => settings.set(k, v),
        removeSetting: (k) => settings.delete(k)
      },
      secrets: {
        get: async (k) => store.get(k) ?? null,
        set: async (k, v) => void store.set(k, v),
        remove: async (k) => void store.delete(k)
      },
      fetch,
      exportDb: (f) => writeFileSync(f, `DB-${name}`),
      materials: () => mats,
      readMaterial: async (m) => new Uint8Array(Buffer.from(`中身-${m.id}`)),
      userData: mkdtempSync(path.join(tmpdir(), `dn-cloud-${name}-`))
    });
    return {cloud, settings};
  };
  const names = () => [...fake.files.values()].map((f) => f.name).sort();

  // 1 台目が資料を送る。同じパソコンは、そのあとも送れる
  const pc1 = pc('pc1', [{id: 'M1', status: 'ok', path: 'a.pdf', sha256: 'h1'}]);
  await pc1.cloud.push();
  assert.ok(pc1.settings.get(BASE), '送った目録の時刻を覚える');
  assert.equal((await pc1.cloud.push()).skipped, true);
  const before = names();
  assert.equal(before.length, 3, '資料・データベース・目録');

  // 入れ直した空のパソコン（同じ鍵）：送らない。ドライブはそのまま
  const pc2 = pc('pc2', []);
  await assert.rejects(pc2.cloud.push(), (e) => e.message === OTHER_HELD);
  assert.deepEqual(names(), before, 'ドライブの資料は消えない');
  assert.equal((await pc2.cloud.status()).last.other, true, '画面に「取り込む」「置き換える」を出す');
  // 1 台目は続けて送れる
  await pc1.cloud.push();

  // 前の版（送った印を残していなかった）で送ったことのあるパソコンは、そのまま送れる
  const old = pc('pc1', [{id: 'M1', status: 'ok', path: 'a.pdf', sha256: 'h1'}], {ok: true, at: '2026-11-01'});
  await old.cloud.push();
  assert.ok(old.settings.get(BASE));

  // 置き換えると決めたときだけ、空のパソコンのデータで置き換わる
  const r = await pc2.cloud.replace();
  assert.equal(r.removed, 1);
  assert.equal(names().length, 2);
  assert.equal((await pc2.cloud.status()).last.ok, true);
  // 置き換えられた 1 台目は、もう黙っては送らない
  await assert.rejects(pc1.cloud.push(), (e) => e.message === OTHER_HELD);
});

test('交代で戻す（§14）：パソコンが送ったものに iPad で書き足したら、パソコンは何も消えないときだけ「取り込む」、両方で書いたら「どちらを残すか」', async () => {
  const {toB64} = await import('../src/shared/mobile-wire.js');
  const {IPAD_HELD} = await import('../src/main/cloud/index.js');
  const {canPush} = await import('../src/main/cloud/sync.js');
  const fake = fakeDrive();
  const fetch = fake.fetch;
  const session = {token: await fake.token()};
  const drive = fake.drive();
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-cloud-handoff-'));
  const master = newMasterKey();
  const keys = deriveKeys(master);
  const readManifest = () =>
    openJson(keys.enc, [...fake.files.values()].find((f) => f.name === MANIFEST).bytes, MANIFEST);
  const settings = new Map([['cloud.account', {email: 'a@example.com'}]]);
  const store = new Map([
    ['cloud.session', session],
    ['cloud.key', toB64(master)]
  ]);
  let pcDb = 'PC-1';
  let pcContent = 'C1'; // パソコンの中身の印（content.js）
  const asked = [];
  const pc = createCloud({
    repo: {
      getSetting: (k, d) => settings.get(k) ?? d,
      setSetting: (k, v) => settings.set(k, v),
      removeSetting: (k) => settings.delete(k)
    },
    secrets: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k)
    },
    fetch,
    exportDb: (f) => writeFileSync(f, pcDb),
    materials: () => [],
    readMaterial: async () => new Uint8Array(),
    userData,
    contentHash: () => pcContent,
    onIpad: (h) => asked.push(h.kind)
  });
  await pc.push();
  const fromPc = readManifest();
  assert.equal(fromPc.content, 'C1', 'パソコンは中身の印を目録に書く');
  // パソコンが使っただけ（同期の記録など）でデータベースが変わっても、中身の印が同じなら iPad は送ってよい
  pcDb = 'PC-1+log';
  await pc.push();
  assert.notEqual(readManifest().at, fromPc.at);
  assert.equal(canPush(readManifest(), fromPc), true);
  // iPad：読み込んだもの（fromPc）から書き足して送る
  const ipad = (from, force = false) =>
    createPusher({
      drive,
      master,
      exportDb: (f) => writeFileSync(f, 'IPAD-1'),
      materials: () => [],
      readMaterial: async () => new Uint8Array(),
      userData,
      device: 'iPad-1',
      origin: 'ipad',
      allow: (prev) => (force || canPush(prev, from) ? null : 'DRIVE_CHANGED'),
      baseOf: (prev) => {
        const b = force ? prev : from;
        return b ? {base: b.at, baseContent: b.content ?? null} : null;
      }
    });
  await ipad(fromPc).push();
  assert.equal(readManifest().origin, 'ipad');
  assert.equal(readManifest().baseContent, 'C1');
  // パソコンではそのあと何も書いていない → 取り込める（1 度だけ聞く）
  await assert.rejects(pc.push(), (e) => e.message === IPAD_HELD);
  assert.equal((await pc.status()).last.kind, 'safe');
  await assert.rejects(pc.push());
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(asked, ['safe'], '同じものは 1 度だけ聞く');
  // パソコンでも書いた → どちらを残すか
  pcContent = 'C2';
  await assert.rejects(pc.push());
  assert.equal((await pc.status()).last.kind, 'both');
  // パソコンのもので置き換える（本人が選んだ）→ パソコンのものが送られ、iPad は古いものから送れない
  pcDb = 'PC-2';
  const r = await pc.replace();
  assert.equal(r.manifest.origin, 'pc');
  assert.equal(canPush(readManifest(), fromPc), false, 'パソコンで書いたものを上書きしない');
  await assert.rejects(ipad(fromPc).push(), /DRIVE_CHANGED/);
  // iPad が「この iPad のもので置き換える」を選んだ：置き換えたドライブの目録から始めたことにする
  const over = await ipad(fromPc, true).push();
  assert.equal(over.manifest.baseContent, 'C2');
  await assert.rejects(pc.push());
  assert.equal((await pc.status()).last.kind, 'safe', 'パソコンがそのあと書いていなければ、何も消えずに取り込める');
});

test('行ごとに受け渡している iPad が写しを送っても、パソコンは止まらず受け渡しを続ける（v0.30.2）。「置き換える」と決めた写しだけは聞く', async () => {
  const {toB64} = await import('../src/shared/mobile-wire.js');
  const {IPAD_HELD} = await import('../src/main/cloud/index.js');
  const {openDatabase} = await import('../src/main/db/db.js');
  const {Repo} = await import('../src/main/db/repo.js');
  const {createRelay} = await import('../src/shared/relay.js');
  const fake = fakeDrive();
  const fetch = fake.fetch;
  const session = {token: await fake.token()};
  const drive = fake.drive();
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-cloud-relayheld-'));
  const master = newMasterKey();
  const readManifest = () =>
    openJson(deriveKeys(master).enc, [...fake.files.values()].find((f) => f.name === MANIFEST).bytes, MANIFEST);
  const settings = new Map([['cloud.account', {email: 'a@example.com'}]]);
  const store = new Map([
    ['cloud.session', session],
    ['cloud.key', toB64(master)]
  ]);
  const {db: pcDb} = await openDatabase(':memory:');
  const pcRepo = new Repo(pcDb);
  const asked = [];
  const pc = createCloud({
    repo: {
      getSetting: (k, d) => settings.get(k) ?? d,
      setSetting: (k, v) => settings.set(k, v),
      removeSetting: (k) => settings.delete(k)
    },
    secrets: {
      get: async (k) => store.get(k) ?? null,
      set: async (k, v) => void store.set(k, v),
      remove: async (k) => void store.delete(k)
    },
    fetch,
    exportDb: (f) => writeFileSync(f, 'PC'),
    materials: () => [],
    readMaterial: async () => new Uint8Array(),
    userData,
    contentHash: () => 'C1',
    onIpad: (h) => asked.push(h.kind),
    relayDeps: {db: pcDb, device: 'pc-1'}
  });
  await pc.push();
  await pc.relay();
  // iPad：パソコンの写しから始めて、行ごとに受け渡す
  const {db: padDb} = await openDatabase(':memory:');
  const padRepo = new Repo(padDb);
  const padRelay = createRelay({db: padDb, device: 'iPad-1', drive, keys: deriveKeys(master)});
  await padRelay.startFrom();
  const from = readManifest();
  padRepo.upsertTerm({
    id: 't1',
    label: '秋学期',
    year: 2026,
    folder: 'f',
    start_date: '2026-10-01',
    end_date: '2027-03-31',
    rounds: 15
  });
  await padRelay.send();
  const ipadSnapshot = (extra = {}) =>
    createPusher({
      drive,
      master,
      exportDb: (f) => writeFileSync(f, `IPAD-${Math.random()}`),
      materials: () => [],
      readMaterial: async () => new Uint8Array(),
      userData,
      device: 'iPad-1',
      origin: 'ipad',
      baseOf: () => ({base: from.at, baseContent: from.content, ...extra})
    }).push();
  await ipadSnapshot();
  assert.equal(readManifest().origin, 'ipad');
  // パソコン：止まらずに受けて、写しを送る
  await pc.push();
  assert.equal(pcRepo.get('term', 't1')?.label, '秋学期', 'iPad で書いたものが届く');
  assert.equal(readManifest().origin, 'pc');
  assert.equal((await pc.status()).last.ok, true);
  assert.deepEqual(asked, [], '取り込むかは聞かない');
  // 「この iPad のもので置き換える」と決めた写しは、これまでどおり止めて聞く。止めていても、受け渡しは続ける
  await ipadSnapshot({replace: true});
  await assert.rejects(pc.push(), (e) => e.message === IPAD_HELD);
  padRepo.update('term', 't1', {label: '後期'});
  await padRelay.send();
  await pc.relay();
  assert.equal(pcRepo.get('term', 't1').label, '後期', '止めていても、受け渡している iPad の変更は届く');
});

test('前の版（Google ドライブ）の連携の記録が残っていて、ログインの印がない：ログインしていないことにする', async () => {
  const fake = fakeDrive();
  const settings = new Map([
    ['cloud.account', {email: 'old@gmail.com', linkedAt: '2026-11-01T00:00:00Z'}],
    [
      'cloud.last',
      {at: '2026-12-10T15:09:00Z', ok: false, message: '同期のサーバーにつながりませんでした（ログインしていません）'}
    ]
  ]);
  const pc = pcDevice(fake, {key: newMasterKey(), settings});
  const st = await pc.cloud.status();
  assert.equal(st.linked, false);
  assert.equal(st.email, null);
  assert.equal(st.last, null);
  assert.equal(settings.has('cloud.account'), false);
});

test('サーバーがログインを外した（401）：送れなかったら、ログインしていないことにする', async () => {
  const fake = fakeDrive();
  const pc = pcDevice(fake);
  await pc.cloud.link({email: 'hanako@example.com', passphrase: 'ながいあいことばです2026', create: true});
  await pc.cloud.push().catch(() => {});
  pc.store.set('cloud.session', {token: `${'0'.repeat(32)}.${'Z'.repeat(43)}`});
  await assert.rejects(pc.cloud.push(), (e) => e.status === 401);
  assert.equal((await pc.cloud.status()).linked, false);
  assert.equal(pc.settings.has('cloud.account'), false);
});
