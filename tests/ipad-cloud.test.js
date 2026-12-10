// iPad アプリの「パソコンなしで使う」（docs/SYNC.md 段階 2）：鍵の印、
// パソコンが送ったものを同期のサーバーから読み込む（パソコンの送り出し createPusher で実際に作ったものを読む）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createPusher} from '../src/main/cloud/sync.js';
import {newMasterKey, fingerprint as pcFingerprint} from '../src/main/cloud/keys.js';
import {openBlob} from '../src/shared/vault.js';
import {deriveKeys, fingerprint} from '../src/shared/vault-keys.js';
import {pull, wanted} from '../ipad/src/cloud/pull.js';
import {fromB64, toB64} from '../ipad/src/cloud/native.js';

/** ドライブの代わり（パソコンの送り出しと iPad の読み込みの両方が使う） */
function memDrive() {
  const files = new Map(); // id → {name, bytes}
  let n = 0;
  const gets = [];
  return {
    files,
    gets,
    async list() {
      return [...files].map(([id, f]) => ({id, name: f.name, size: f.bytes.length}));
    },
    async put(name, bytes, id = null) {
      const key = id ?? `id${++n}`;
      files.set(key, {name: id ? files.get(id).name : name, bytes});
      return {id: key};
    },
    async get(id) {
      gets.push(files.get(id)?.name);
      return files.get(id).bytes;
    },
    async remove(id) {
      files.delete(id);
    }
  };
}

const memStore = () => {
  const m = new Map();
  return {
    m,
    list: async () => [...m.keys()],
    get: async (n) => m.get(n) ?? null,
    put: async (n, b) => void m.set(n, b),
    remove: async (n) => void m.delete(n)
  };
};

function setup() {
  const userData = mkdtempSync(path.join(tmpdir(), 'dn-ipad-cloud-'));
  mkdirSync(path.join(userData, 'photos'));
  writeFileSync(path.join(userData, 'photos', 'p1.jpg'), 'JPG');
  const mats = [
    {id: 'M1', status: 'ok', path: '/x/a.pdf', sha256: 'h1', name: 'a.pdf'},
    {id: 'M2', status: 'ok', path: '/x/b.docx', sha256: 'h2', name: 'b.docx'}
  ];
  let dbText = 'DB-1';
  const drive = memDrive();
  const master = newMasterKey();
  const pusher = () =>
    createPusher({
      drive,
      master,
      exportDb: (file) => writeFileSync(file, dbText),
      materials: () => mats,
      readMaterial: async (m) => new Uint8Array(Buffer.from(m.id === 'M1' ? 'PDF-A' : 'DOC-B')),
      userData,
      device: 'pc'
    });
  return {drive, master, pusher, mats, setDb: (t) => (dbText = t)};
}

test('鍵の指紋：パソコンと iPad で同じ（同じ鍵か確かめるときに見比べる）', () => {
  const master = newMasterKey();
  assert.equal(fingerprint(master), pcFingerprint(master));
});

test('読み込み：パソコンが送ったデータベース・資料・アプリのファイルを、暗号化したまま iPad に置く', async () => {
  const {drive, master, pusher} = setup();
  await pusher().push();
  const store = memStore();
  const steps = [];
  const r = await pull({drive, store, master, onProgress: (p) => steps.push(p.done)});
  assert.equal(r.materials, 2);
  assert.equal(r.downloaded, 4); // データベース・資料 2・写真 1
  assert.deepEqual(steps, [0, 1, 2, 3, 4]);
  assert.ok(store.m.has('manifest') && store.m.has('db'));
  // 置いたものは暗号化したまま（平文はない）。鍵で開ける
  const keys = deriveKeys(master);
  const name = r.manifest.materials.M1.name;
  assert.ok(!Buffer.from(store.m.get(name)).toString().includes('PDF-A'));
  assert.equal(Buffer.from(openBlob(keys.enc, store.m.get(name), name)).toString(), 'PDF-A');
  assert.equal(Buffer.from(openBlob(keys.enc, store.m.get('db'), 'db')).toString(), 'DB-1');
  assert.deepEqual(
    wanted(r.manifest)
      .map((x) => x.kind)
      .sort(),
    ['db', 'file', 'material', 'material']
  );
});

test('読み込み：2 回目は何も読まない。データベースが変わったら読み直し、外れた資料は iPad からも消す', async () => {
  const {drive, master, pusher, mats, setDb} = setup();
  await pusher().push();
  const store = memStore();
  await pull({drive, store, master});
  drive.gets.length = 0;
  let r = await pull({drive, store, master});
  assert.deepEqual([r.downloaded, r.removed], [0, 0]);
  assert.deepEqual(drive.gets, ['manifest']); // 目録だけ
  // データベースが変わった（名前は同じ db）・資料が 1 つ外れた
  setDb('DB-2');
  const gone = (await pull({drive, store, master})).manifest.materials.M2.name;
  mats.pop();
  await pusher().push();
  r = await pull({drive, store, master});
  assert.deepEqual([r.downloaded, r.removed, r.materials], [1, 1, 1]);
  assert.ok(!store.m.has(gone));
  assert.equal(Buffer.from(openBlob(deriveKeys(master).enc, store.m.get('db'), 'db')).toString(), 'DB-2');
});

test('読み込み：ドライブに何もない・鍵が違うときは、分かる言葉で止める（iPad のものは消さない）', async () => {
  const store = memStore();
  await assert.rejects(pull({drive: memDrive(), store, master: newMasterKey()}), /まだデータがありません/);
  const {drive, pusher} = setup();
  await pusher().push();
  store.m.set('keep', new Uint8Array([1]));
  await assert.rejects(pull({drive, store, master: newMasterKey()}), /鍵が合いません/);
  assert.ok(store.m.has('keep'));
});

test('読み込み：ドライブの中身がすり替えられていたら置かない', async () => {
  const {drive, master, pusher} = setup();
  await pusher().push();
  // 資料の中身を、ほかの名前の中身に入れ替える（同じ鍵で包んだものでも、名前が違うので開けない）
  const all = [...drive.files.values()];
  const a = all.find((f) => f.name.startsWith('f-'));
  const b = all.find((f) => f.name.startsWith('f-') && f !== a);
  a.bytes = b.bytes;
  const store = memStore();
  await assert.rejects(pull({drive, store, master}));
  assert.ok(!store.m.has('manifest')); // 目録は置かない（途中のものは次に読み直す）
});

test('base64（アプリの中のファイルとのやりとり）：大きなものも行き来する', () => {
  const b = new Uint8Array(300_000).map((_, i) => i % 256);
  assert.deepEqual(fromB64(toB64(b)), b);
});

test('読み込み：iPad が自分で作ったもの（iPad で変えたデータベース・iPad で書いたファイル）は消さない', async () => {
  const {drive, master, pusher} = setup();
  await pusher().push();
  const store = memStore();
  for (const n of ['local-db', 'local-files', 'w-0123', 'f-old']) store.m.set(n, new Uint8Array([1]));
  const r = await pull({drive, store, master});
  assert.equal(r.removed, 1); // f-old だけ
  for (const n of ['local-db', 'local-files', 'w-0123']) assert.ok(store.m.has(n), n);
});
