// 手書きの文字を探す（shared/ink-text.js・main/search.js の ink_text）
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openDatabase} from '../src/main/db/db.js';
import {Repo} from '../src/main/db/repo.js';
import {createSearch} from '../src/main/search.js';
import {createInkText, inkPages, inkTextId, pageRows, strokesOf} from '../src/shared/ink-text.js';
import {normalizeAnnotation} from '../src/shared/annotation.js';

async function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dn-inktext-'));
  const {db} = await openDatabase(path.join(dir, 'a.sqlite'));
  const repo = new Repo(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare(
    `INSERT INTO course (id, term_id, name, folder_name, kind, hidden, created_at, updated_at)
     VALUES ('C1', 'T', '管理会計', '管理会計', 'lms', 0, '2026-11-01', '2026-11-01')`
  ).run();
  db.prepare(
    `INSERT INTO material (id, course_id, round_id, name, path, sha256, size, source, status, downloaded_at, base_sha256)
     VALUES ('M1', 'C1', NULL, '第3回.pdf', '/x/a.pdf', 'h1', 1, 'lms', 'ok', '2026-11-01', 'h1base')`
  ).run();
  return {db, repo};
}

const ink = (page, pts, width = 2) =>
  normalizeAnnotation({kind: 'ink', page, rect: {x: 0, y: 0, w: 1, h: 1}, body: JSON.stringify(pts), style: {width}});

test('ページごとの線・しるし・読み取りに渡す線', async () => {
  const {repo, db} = await setup();
  const a = repo.saveAnnotation('h1base', null, ink(2, [10, 20, 0.5, 30.04, 40, 0.5]));
  repo.saveAnnotation('h1base', null, ink(2, [50, 60, 0.5], 3));
  repo.saveAnnotation('h1base', null, ink(3, [1, 2, 0.5]));
  const pages = inkPages(db);
  assert.deepEqual(
    pages.map((p) => [p.id, pageRows(db, p.sha256, p.page).length]),
    [
      [inkTextId('h1base', 2), 2],
      [inkTextId('h1base', 3), 1]
    ]
  );
  assert.match(pages[0].sig, /^[0-9a-f]{8}$/);
  // 並びは id 順（同じ時刻に作った線の順は決まらないので、太さで並べて比べる）
  assert.deepEqual(
    strokesOf(pageRows(db, 'h1base', 2)).sort((x, y) => x.w - y.w),
    [
      {w: 2, p: [10, 20, 30, 40]},
      {w: 3, p: [50, 60]}
    ]
  );
  // 線を書き換えるとしるしが変わる
  const before = pages[0].sig;
  db.prepare("UPDATE annotation SET updated_at = '2099-01-01' WHERE id = ?").run(a.id);
  assert.notEqual(inkPages(db)[0].sig, before);
});

test('しるしは覚えた中身を使っても同じ。線の中身は足りない分だけ読む', async () => {
  const {repo, db} = await setup();
  for (let i = 0; i < 5; i++) repo.saveAnnotation('h1base', null, ink(1 + (i % 2), [i, i, 0.5]));
  const cache = new Map();
  const first = inkPages(db, cache);
  assert.equal(cache.size, 5);
  assert.deepEqual(inkPages(db, cache), first);
  assert.deepEqual(inkPages(db), first);
  // 中身を読む問い合わせを数える：覚えていれば読まない
  const prepare = db.prepare.bind(db);
  let reads = 0;
  db.prepare = (sql) => {
    if (/[\s,]body\s+FROM/.test(sql)) reads++; // length(body) は中身を読まない
    return prepare(sql);
  };
  inkPages(db, cache);
  assert.equal(reads, 0);
  repo.saveAnnotation('h1base', null, ink(1, [9, 9, 0.5]));
  const next = inkPages(db, cache);
  assert.equal(reads, 1);
  db.prepare = prepare;
  assert.deepEqual(next, inkPages(db));
  // 同じ時刻（同じミリ秒）に書き直した線も、しるしが変わる
  const one = db.prepare("SELECT id FROM annotation WHERE kind = 'ink' AND page = 2 LIMIT 1").get().id;
  db.prepare('UPDATE annotation SET body = ? WHERE id = ?').run(
    JSON.stringify([
      [1, 2, 0.5],
      [3, 4, 0.5]
    ]),
    one
  );
  assert.notDeepEqual(inkPages(db, cache), next);
  assert.deepEqual(inkPages(db, cache), inkPages(db));
});

test('手書きを読み取って探せる。線が変われば読み直し、消えれば文字も消す。失敗は読み直さない', async () => {
  const {db, repo} = await setup();
  const asked = [];
  let answer = '原価計算';
  let changes = 0;
  const inkText = createInkText({
    db,
    recognize: async ({strokes}) => {
      asked.push(strokes.length);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    onChange: () => changes++,
    delay: 10_000
  });
  const search = createSearch({repo, extract: async () => ({method: 'fake', pages: []})});
  await search.index();

  const a = repo.saveAnnotation('h1base', null, ink(4, [10, 20, 0.5, 30, 40, 0.5]));
  assert.equal(inkText.pending(), 1);
  // ペンの線の座標は、書き込んだ文字としては探さない
  assert.deepEqual(search.query('10').materials, [], '線の座標の数字で見つからない');

  assert.deepEqual(await inkText.run(), {read: 1, removed: 0, more: false});
  assert.equal(changes, 1);
  assert.equal(inkText.pending(), 0);
  assert.deepEqual(search.query('原価').materials[0].hits, [
    {page: 4, where: 'ink', before: '', match: '原価', after: '計算'}
  ]);
  assert.equal((await inkText.run()).read, 0, '変わっていないページは読まない');

  // 同期で送る（change_log に残る）
  const logged = db.prepare("SELECT COUNT(*) n FROM change_log WHERE tbl = 'ink_text'").get().n;
  assert.ok(logged >= 1, 'ink_text は同期する');

  // 線が変わった → 読み直す
  answer = '標準原価';
  repo.saveAnnotation('h1base', a.id, ink(4, [10, 20, 0.5, 35, 45, 0.5]));
  assert.equal((await inkText.run()).read, 1);
  assert.deepEqual(search.query('原価計算').materials, []);
  assert.equal(search.query('標準').materials[0].hits[0].where, 'ink');

  // 失敗したページは、線が変わるまで読み直さない
  answer = new Error('だめ');
  const b = repo.saveAnnotation('h1base', null, ink(5, [1, 2, 0.5]));
  const n = asked.length;
  assert.equal((await inkText.run()).read, 0);
  assert.equal(asked.length, n + 1);
  assert.equal(inkText.pending(), 0);
  await inkText.run();
  assert.equal(asked.length, n + 1, '失敗したページをまた読まない');
  answer = '直接費';
  repo.saveAnnotation('h1base', b.id, ink(5, [1, 2, 0.5, 3, 4, 0.5]));
  assert.equal((await inkText.run()).read, 1);

  // 線を消すと文字も消える
  repo.removeAnnotation('h1base', a.id);
  assert.deepEqual(await inkText.run(), {read: 0, removed: 1, more: false});
  assert.deepEqual(search.query('標準').materials, []);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ink_text').get().n, 1);
});

test('読んでいるあいだに線が変わったら、古い文字は残さない', async () => {
  const {db, repo} = await setup();
  let a = null;
  const inkText = createInkText({
    db,
    recognize: async () => {
      repo.saveAnnotation('h1base', a.id, ink(1, [9, 9, 0.5]));
      db.prepare("UPDATE annotation SET updated_at = '2099-01-01' WHERE id = ?").run(a.id);
      return '古い';
    }
  });
  a = repo.saveAnnotation('h1base', null, ink(1, [1, 1, 0.5]));
  assert.equal((await inkText.run()).read, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ink_text').get().n, 0);
});

test('読み取れない端末（Windows）：読まず、同期で届いた文字で探す', async () => {
  const {db, repo} = await setup();
  const inkText = createInkText({db, recognize: {available: () => false, run: () => assert.fail('読まない')}});
  repo.saveAnnotation('h1base', null, ink(1, [1, 1, 0.5]));
  assert.equal(inkText.pending(), 0);
  assert.deepEqual(await inkText.run(), {read: 0, removed: 0, more: false});
  db.prepare(
    "INSERT INTO ink_text (id, sha256, page, sig, body, updated_at) VALUES ('h1base:1', 'h1base', 1, 'x', '損益分岐点', '2026-11-01')"
  ).run();
  const search = createSearch({repo, extract: async () => ({method: 'fake', pages: []})});
  assert.equal(search.query('分岐').materials[0].hits[0].where, 'ink');
});
