// 同じ大学の授業の候補（src/shared/course-catalog.js・server/plan-worker/src/catalog.js。SPEC §8.9）
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createCatalog, ENTRY_LIMIT} from '../server/plan-worker/src/catalog.js';
import {
  MIN_PEOPLE,
  cleanEntry,
  entryKey,
  norm,
  rankSuggestions,
  validClient,
  validDomain
} from '../src/shared/course-catalog.js';

const memSql = () => {
  const db = new DatabaseSync(':memory:');
  return {db, exec: (q, ...a) => ({toArray: () => db.prepare(q).all(...a)})};
};
const C1 = '0123456789abcdef0123456789abcdef';
const C2 = 'fedcba9876543210fedcba9876543210';
const C3 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

test('決まり：比べる形・組・ドメイン・端末の番号', () => {
  assert.equal(norm(' 管理　会計Ａ '), '管理会計a');
  assert.equal(cleanEntry({name: '管理会計'}), null, '名前だけは候補にしない');
  assert.equal(cleanEntry({name: '', teacher: '山田'}), null);
  assert.deepEqual(cleanEntry({name: ' 管理  会計 ', teacher: '山田\u0007 太郎', room: 'Ａ101'}), {
    name: '管理 会計',
    teacher: '山田 太郎',
    room: 'A101'
  });
  assert.equal(cleanEntry({name: 'x'.repeat(200), room: '1'}).name.length, 80);
  assert.equal(
    entryKey({name: '管理 会計', teacher: '山田', room: ''}),
    entryKey({name: '管理会計', teacher: '山田 ', room: ''})
  );
  assert.ok(validDomain('aichi-edu.ac.jp'));
  assert.ok(!validDomain('Aichi-edu.ac.jp'));
  assert.ok(!validDomain('localhost'));
  assert.ok(!validDomain('a b.jp'));
  assert.ok(validClient(C1));
  assert.ok(!validClient('xyz'));
});

test('候補の並び：名前の頭が合うもの → 人数の多いもの。同じ組は 1 つ', () => {
  const list = [
    {name: '国際会計', teacher: '佐藤', room: '', n: 9},
    {name: '会計学', teacher: '鈴木', room: '', n: 2},
    {name: '会計学', teacher: '鈴木 ', room: '', n: 1},
    {name: '管理会計', teacher: '山田', room: '', n: 5},
    {name: '統計学', teacher: '田中', room: '', n: 7}
  ];
  assert.deepEqual(
    rankSuggestions('会計', list).map((e) => e.name),
    ['会計学', '国際会計', '管理会計']
  );
  assert.deepEqual(rankSuggestions('  ', list), []);
});

test('サーバー：2 人以上が入れた組だけを候補に出す。同じ端末は何度送っても 1 人', async () => {
  const sql = memSql();
  const cat = createCatalog({sql});
  const e = {name: '管理会計', teacher: '山田 太郎', room: '3号館 201'};
  assert.deepEqual(await cat.submit({client: C1, entries: [e, {name: '名前だけ'}]}), {counted: 1});
  assert.deepEqual(await cat.submit({client: C1, entries: [e]}), {counted: 0}, '同じ端末は数え直さない');
  assert.deepEqual(cat.suggest('管理'), {items: []}, `${MIN_PEOPLE} 人に満たない`);
  await cat.submit({client: C2, entries: [{name: '管理 会計', teacher: '山田太郎', room: '3号館201'}]});
  assert.deepEqual(cat.suggest('かんり').items, []);
  assert.deepEqual(cat.suggest('会計').items, [{name: '管理会計', teacher: '山田 太郎', room: '3号館 201', n: 2}]);
  // だれが入れたかは持たない：表に端末の番号は残らない
  const dump =
    JSON.stringify(sql.db.prepare('SELECT * FROM vote').all()) +
    JSON.stringify(sql.db.prepare('SELECT * FROM entry').all());
  assert.ok(!dump.includes(C1) && !dump.includes(C2));
  // 塩は作り直しても同じ（同じ端末の 2 度目は数えない）
  const again = createCatalog({sql});
  assert.deepEqual(await again.submit({client: C1, entries: [e]}), {counted: 0});
  assert.deepEqual(await again.submit({client: C3, entries: [e]}), {counted: 1});
  assert.equal(again.suggest('管理会計').items[0].n, 3);
});

test('サーバー：おかしな頼みは受けない・上限', async () => {
  const sql = memSql();
  const cat = createCatalog({sql});
  await assert.rejects(cat.submit({client: 'x', entries: []}), /端末の番号/);
  await assert.rejects(
    cat.submit({client: C1, entries: Array.from({length: 21}, () => ({name: 'a', room: '1'}))}),
    /多すぎ/
  );
  sql.db.exec(`WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ${ENTRY_LIMIT})
    INSERT INTO entry SELECT 'k' || i, 'n', 't', '', 'n', 1, 0 FROM s`);
  assert.deepEqual(
    await cat.submit({client: C1, entries: [{name: '新しい授業', room: '1'}]}),
    {counted: 0},
    '上限を超える組は受けない'
  );
});

test('アプリ：大学のサイトがあり、オンのときだけ送り・聞く。自分の授業を先に出す', async () => {
  const {mkdtempSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const path = (await import('node:path')).default;
  const {openDatabase} = await import('../src/main/db/db.js');
  const {Repo} = await import('../src/main/db/repo.js');
  const {createCatalogClient} = await import('../src/main/course-catalog.js');
  const {db} = await openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'dn-cat-')), 'a.sqlite'));
  const repo = new Repo(db);
  db.prepare(
    `INSERT INTO term (id, label, year, folder, start_date, end_date, rounds)
     VALUES ('T0', '後期', 2026, '2026後期', '2026-10-01', '2027-01-31', 15)`
  ).run();
  db.prepare(
    `INSERT INTO course (id, term_id, name, folder_name, kind, hidden, teacher, room, created_at, updated_at)
     VALUES ('C1', 'T0', '管理会計論', '管理会計論', 'folder', 0, '山田', '3-201', '2026-01-01', '2026-01-01')`
  ).run();
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({url, body: init.body ? JSON.parse(init.body) : null});
    if (url.includes('/catalog/suggest'))
      return {
        ok: true,
        json: async () => ({
          items: [
            {name: '管理会計', teacher: '佐藤', room: '', n: 4},
            {name: '管理会計論', teacher: '山田', room: '3-201', n: 2}
          ]
        })
      };
    return {ok: true, json: async () => ({counted: 1})};
  };
  const cat = createCatalogClient({repo, fetch, url: 'https://example.test'});
  // 大学のサイトがない：送らず聞かない（自分の授業だけ）
  assert.equal(await cat.submit({name: '統計学', teacher: '田中', room: ''}), false);
  assert.deepEqual(
    (await cat.suggest('管理')).items.map((e) => [e.name, e.mine ?? false]),
    [['管理会計論', true]]
  );
  assert.equal(calls.length, 0);
  // 共通のサービスのドメインは使わない
  repo.setSetting('profile.universityDomain', 'google.com');
  assert.equal(await cat.submit({name: '統計学', teacher: '田中', room: ''}), false);
  repo.setSetting('profile.universityDomain', 'example-u.ac.jp');
  assert.equal(await cat.submit({name: '統計学', teacher: '田中', room: ''}), true);
  assert.equal(await cat.submit({name: '名前だけ'}), false, '担当教員も教室もないものは送らない');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.test/catalog/submit');
  assert.equal(calls[0].body.domain, 'example-u.ac.jp');
  assert.ok(validClient(calls[0].body.client));
  assert.deepEqual(calls[0].body.entries, [{name: '統計学', teacher: '田中', room: ''}]);
  assert.equal(JSON.stringify(calls[0].body).includes('@'), false, 'メールアドレスなどは送らない');
  const client = calls[0].body.client;
  await cat.submit({name: '統計学', teacher: '田中', room: 'A'});
  assert.equal(calls[1].body.client, client, '端末の番号は同じものを使う');
  // 候補：自分の授業 → 同じ大学（自分の授業と同じ組は 1 つに）
  const r = await cat.suggest('管理');
  assert.deepEqual(
    r.items.map((e) => [e.name, e.teacher, e.mine ?? false, e.n]),
    [
      ['管理会計論', '山田', true, null],
      ['管理会計', '佐藤', false, 4]
    ]
  );
  const n = calls.length;
  await cat.suggest('管理');
  assert.equal(calls.length, n, '同じ文字はしばらく聞き直さない');
  // オフ：送らず聞かない
  repo.setSetting('catalog.share', false);
  assert.equal(await cat.submit({name: '統計学', teacher: '田中', room: ''}), false);
  assert.deepEqual((await cat.suggest('会計')).items.length, 1);
  assert.equal(calls.length, n);
  // サーバーに届かなくても、自分の授業は出す
  repo.setSetting('catalog.share', true);
  const down = createCatalogClient({
    repo,
    fetch: async () => {
      throw new Error('offline');
    }
  });
  assert.equal((await down.suggest('会計')).items.length, 1);
  assert.equal(await down.submit({name: '統計学', teacher: '田中', room: ''}), false);
});
