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

test('アプリ：大学を一覧から選び、オンのときだけ送り・聞く。自分の授業を先に出す', async () => {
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
  // 大学のサイトの URL では分けない（v0.43.0）。一覧にない大学名でも使わない
  repo.setSetting('profile.universityDomain', 'example-u.ac.jp');
  repo.setSetting('profile.university', '架空の大学');
  assert.equal(await cat.submit({name: '統計学', teacher: '田中', room: ''}), false);
  // 一覧から選んだ大学（学校コード）で分ける
  repo.setSetting('profile.universityCode', 'F101110100010');
  assert.equal(await cat.submit({name: '統計学', teacher: '田中', room: ''}), true);
  assert.equal(await cat.submit({name: '名前だけ'}), false, '担当教員も教室もないものは送らない');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.test/catalog/submit');
  assert.equal(calls[0].body.school, 'F101110100010');
  assert.equal(calls[0].body.domain, undefined, '大学のサイトのドメインは送らない');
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

test('大学を名前で探す：文部科学省の学校コードの一覧から。旧字体・全角でも見つかり、名前の頭が合うものが先', async () => {
  const {searchUniversities, universityByCode, universityByName, validSchoolCode} = await import(
    '../src/shared/university-search.js'
  );
  const {UNIVERSITIES} = await import('../src/shared/universities.js');
  assert.ok(UNIVERSITIES.length > 1000, '大学・短大・高専がそろっている');
  assert.ok(UNIVERSITIES.every((u) => validSchoolCode(u[0]) && u[1]));
  assert.equal(new Set(UNIVERSITIES.map((u) => u[1])).size, UNIVERSITIES.length, '名前は重ならない');
  assert.deepEqual(universityByCode('F101110100010'), {
    code: 'F101110100010',
    name: '北海道大学',
    kind: 'F1',
    pref: '北海道'
  });
  assert.equal(searchUniversities('東京')[0].name, '東京大学', '名前の頭が合い、短いものが先');
  assert.deepEqual(
    searchUniversities('慶応').map((u) => u.name),
    ['慶應義塾大学'],
    '旧字体（應）も新字体で探せる'
  );
  assert.equal(searchUniversities('ほっかいどう').length, 0);
  assert.equal(searchUniversities('  ').length, 0);
  assert.equal(universityByName(' 北海道大学 ')?.code, 'F101110100010');
  assert.equal(universityByName('架空大学'), null);
  assert.ok(!validSchoolCode('F10111010001'));
});

test('時間割の型：同じ端末は 1 つの型に数え、2 人以上が使う型だけを返す', async () => {
  const {cleanLayout} = await import('../src/shared/course-catalog.js');
  const cat = createCatalog({sql: memSql()});
  const a = {days: 5, count: 6, starts: {1: '09:00', 2: '10:45', 7: '20:00'}, ends: {1: '10:30', 2: '09:00'}};
  // 何限までより後・始まりより前の終わりは捨てる
  assert.deepEqual(cleanLayout(a), {days: 5, count: 6, starts: {1: '09:00', 2: '10:45'}, ends: {1: '10:30'}});
  assert.equal(cleanLayout({days: 7, count: 5, starts: {1: '09:00'}}), null);
  assert.equal(cleanLayout({days: 5, count: 5, starts: {}}), null);
  assert.deepEqual(cat.layout(), {layout: null});
  assert.deepEqual(await cat.submitLayout({client: C1, layout: a}), {counted: true});
  assert.deepEqual(await cat.submitLayout({client: C1, layout: a}), {counted: false}, '同じ端末の同じ型は 1 人');
  assert.deepEqual(cat.layout(), {layout: null}, '1 人だけでは出さない');
  await cat.submitLayout({client: C2, layout: a});
  assert.deepEqual(cat.layout(), {layout: cleanLayout(a), n: 2});
  // 型を変えたら、前の型から引く
  const b = {...a, days: 6};
  await cat.submitLayout({client: C2, layout: b});
  await cat.submitLayout({client: C3, layout: b});
  assert.deepEqual(cat.layout(), {layout: cleanLayout(b), n: 2});
});

test('アプリ：時間割の型を学校コードで送り、同じ大学の型を受け取る', async () => {
  const {openDatabase} = await import('../src/main/db/db.js');
  const {Repo} = await import('../src/main/db/repo.js');
  const {createCatalogClient} = await import('../src/main/course-catalog.js');
  const {db} = await openDatabase(':memory:');
  const repo = new Repo(db);
  const calls = [];
  const layout = {days: 6, count: 5, starts: {1: '09:00'}, ends: {1: '10:40'}};
  const fetch = async (url, init = {}) => {
    calls.push({url, body: init.body ? JSON.parse(init.body) : null});
    return {ok: true, json: async () => (init.body ? {counted: true} : {layout, n: 3})};
  };
  const cat = createCatalogClient({repo, fetch, url: 'https://example.test'});
  assert.equal(await cat.sharedLayout(), null, '大学を選んでいなければ聞かない');
  assert.equal(await cat.submitLayout(layout), false);
  assert.equal(calls.length, 0);
  // 前の版で入れた大学名が一覧の名前と同じなら、その学校コードで
  repo.setSetting('profile.university', '北海道大学');
  assert.equal(await cat.submitLayout(layout), true);
  assert.deepEqual(calls[0].body.school, 'F101110100010');
  assert.deepEqual(calls[0].body.layout, layout);
  assert.deepEqual(await cat.sharedLayout(), {layout, n: 3});
  assert.equal(calls[1].url, 'https://example.test/catalog/layout?school=F101110100010');
  await cat.sharedLayout();
  assert.equal(calls.length, 2, 'しばらく聞き直さない');
});
