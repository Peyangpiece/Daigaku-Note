// iPad のアプリ（docs/SYNC.md §7・§8・§15）の通しテスト：開くとすぐホーム（この iPad の中のデータ）。設定 → データ で Google と
// 連携して合言葉を入れると、パソコンが Google ドライブへ送ったもの（送り出しの createPusher で実際に作る）を読み込める。
// iPad のアプリの画面（ipad/www）は Chromium で開き、Capacitor と Google は代わりのもの。iPad で変えたものは、開き直しても残る。
// Chromium がなければ飛ばす
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {createPusher} from '../../src/main/cloud/sync.js';
import {createRelay} from '../../src/shared/relay.js';
import {pcRelayDeps} from '../../src/main/cloud/relay-pc.js';
import {FileManager} from '../../src/main/sync/files.js';
import {createFolders} from '../../src/main/folders.js';
import {deriveKeys, newMasterKey} from '../../src/main/cloud/keys.js';
import {KEYRING, keyringBytes, makeKeyring} from '../../src/shared/keyring.js';
import {authKey} from '../../src/shared/cloud-server.js';
import {openJson} from '../../src/shared/vault.js';
import {openDatabase} from '../../src/main/db/db.js';
import {Repo} from '../../src/main/db/repo.js';
import {exportBackup} from '../../src/main/backup.js';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let chromium = null;
try {
  ({chromium} = require('playwright'));
} catch {
  /* Playwright がない */
}

/**
 * 同期のサーバー（https://api.daigakunote.com/sync/…。docs/SYNC.md §18）の代わり。置き場は files（id → {name, bytes}）、
 * サーバーの id は名前。account：{auth}（null ならまだアカウントがない。作ると入る）
 */
async function routeSync(pg, files, account) {
  const h = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*'
  };
  const TOKEN = `${'0'.repeat(32)}.${'A'.repeat(43)}`;
  await pg.route('https://api.daigakunote.com/**', async (r) => {
    const req = r.request();
    const u = new URL(req.url());
    const m = req.method();
    const json = (body, status = 200) =>
      r.fulfill({status, contentType: 'application/json', headers: h, body: JSON.stringify(body)});
    if (m === 'OPTIONS') return r.fulfill({status: 204, headers: h});
    if (u.pathname === '/sync/login') {
      const b = JSON.parse(req.postData() || '{}');
      if (!account.auth) {
        if (!b.create) return json({error: 'このメールアドレスのアカウントはありません', unknown: true}, 404);
        account.auth = b.auth;
        return json({token: TOKEN, created: true});
      }
      return b.auth === account.auth
        ? json({token: TOKEN, created: false})
        : json({error: 'メールアドレスか合言葉が違います'}, 401);
    }
    if (u.pathname === '/sync/me') return json({paid: false, until: null, quota: 2e8, count: files.size, used: 0});
    if (u.pathname === '/sync/files')
      return json({files: [...files.values()].map((f) => ({id: f.name, name: f.name, size: f.bytes.length}))});
    const name = decodeURIComponent(u.pathname.replace('/sync/files/', ''));
    const hit = [...files].find(([, f]) => f.name === name);
    if (m === 'GET')
      return hit
        ? r.fulfill({status: 200, headers: h, body: Buffer.from(hit[1].bytes)})
        : json({error: 'ありません'}, 404);
    if (m === 'PUT') {
      files.set(hit ? hit[0] : name, {name, bytes: req.postDataBuffer() ?? Buffer.alloc(0)});
      return json({id: name});
    }
    if (m === 'DELETE') {
      if (hit) files.delete(hit[0]);
      return json({ok: true});
    }
    return json({error: 'not found'}, 404);
  });
}

/** Capacitor の代わり（Filesystem はページを開き直しても残るように sessionStorage に置く） */
function capacitorStub() {
  const listeners = {};
  const mem = JSON.parse(sessionStorage.getItem('__fs') ?? '{}');
  const persist = () => sessionStorage.setItem('__fs', JSON.stringify(mem));
  window.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      // 書いている途中の線（ipad/ios/App/App/LiveInk.swift の代わり）：頼まれた順を覚える
      LiveInk: {
        confirm: async (o) => {
          (window.__live ??= []).push(['confirm', o]);
          return {shown: true};
        },
        done: async () => {
          (window.__live ??= []).push(['done']);
        },
        // スクリブルを外す・戻す（覚えるだけ）
        scribble: async ({on}) => {
          window.__scribble = on;
        },
        // ペンが触れた・離れたの知らせ（テストから __pen('began') で送る）
        addListener: (ev, cb) => {
          ((window.__penL ??= {})[ev] ??= []).push(cb);
          return Promise.resolve({remove() {}});
        }
      },
      // 印刷（ipad/ios/App/App/PrintPlugin.swift の代わり）：渡された PDF を覚える
      Print: {
        printPdf: async ({data, name}) => {
          window.__printed = {name, bytes: atob(data).length, head: atob(data).slice(0, 5)};
          return {printed: true};
        }
      },
      App: {
        addListener: (ev, cb) => {
          (listeners[ev] ??= []).push(cb);
          return Promise.resolve({remove() {}});
        }
      },
      Browser: {
        addListener: () => Promise.resolve({remove() {}}),
        close: async () => {},
        open: async ({url}) => {
          const u = new URL(url);
          const back = `${u.searchParams.get('redirect_uri')}?state=${u.searchParams.get('state')}&code=C`;
          setTimeout(() => (listeners.appUrlOpen ?? []).forEach((cb) => cb({url: back})), 50);
        }
      },
      Filesystem: {
        readdir: async ({path: p}) => {
          const names = Object.keys(mem)
            .filter((k) => k.startsWith(`${p}/`))
            .map((k) => k.slice(p.length + 1));
          if (!names.length) throw new Error('なし');
          return {files: names.map((name) => ({name}))};
        },
        readFile: async ({path: p}) => {
          if (!(p in mem)) throw new Error('なし');
          return {data: mem[p]};
        },
        writeFile: async ({path: p, data}) => {
          mem[p] = data;
          persist();
          return {};
        },
        stat: async ({path: p}) => {
          if (!(p in mem)) throw new Error('なし');
          return {type: 'file'};
        },
        rename: async ({from, to}) => {
          if (!(from in mem)) throw new Error('なし');
          mem[to] = mem[from];
          delete mem[from];
          persist();
        },
        deleteFile: async ({path: p}) => {
          delete mem[p];
          persist();
        },
        rmdir: async ({path: p}) => {
          for (const k of Object.keys(mem)) if (k.startsWith(`${p}/`)) delete mem[k];
          persist();
        }
      }
    }
  };
}

test(
  'iPad のアプリ：開くとすぐホーム。設定で連携して合言葉を入れ、ドライブから読み込んでパソコンのデータで開く。iPad で変えたものは残る',
  {skip: !chromium && 'Playwright がない', timeout: 240000},
  async () => {
    // 組み立て（ipad/www）
    const built = spawnSync(process.execPath, ['ipad/build-www.mjs'], {cwd: ROOT, encoding: 'utf8'});
    assert.equal(built.status, 0, built.stderr);
    // パソコンのデータ
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dn-ipad-local-'));
    const {db} = await openDatabase(path.join(tmp, 'db.sqlite'));
    const repo = new Repo(db);
    const conn = repo.createConnection({
      kind: 'api',
      connector_id: 'moodle',
      label: 'Moodle',
      base_url: 'https://lms.example.ac.jp'
    });
    const term = repo.upsertTerm({
      id: '2026-fall',
      label: '秋学期',
      year: 2026,
      folder: '2026_秋学期',
      start_date: '2026-10-01',
      end_date: '2027-03-31',
      rounds: 15
    });
    repo.setSetting('term.current', term.id);
    const c1 = repo.createCourse({
      term_id: term.id,
      connection_id: conn.id,
      lms_id: '1',
      name: '管理会計Ⅱ',
      folder_name: '管理会計Ⅱ'
    });
    const r3 = repo.createRound({course_id: c1.id, number: 3, title: '原価企画', folder_name: '第03回_原価企画'});
    const {PDFDocument, StandardFonts} = require('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([595, 842]).drawText('Local PDF on iPad', {x: 56, y: 780, size: 24, font});
    const pdf = new Uint8Array(await doc.save());
    const mat = repo.createMaterial({
      course_id: c1.id,
      round_id: r3.id,
      url: 'https://x/1',
      name: 'a.pdf',
      path: '/Users/me/Desktop/パレットノート/a.pdf',
      sha256: 'h1',
      size: pdf.length,
      source: 'lms'
    });
    repo.updateMaterial(mat.id, {status: 'ok'});
    // パソコンがドライブへ送る（ドライブはメモリの代わり）
    const files = new Map();
    let n = 0;
    const drive = {
      list: async () => [...files].map(([id, f]) => ({id, name: f.name, size: f.bytes.length})),
      put: async (name, bytes, id) => {
        const k = id ?? `id${++n}`;
        files.set(k, {name: id ? files.get(id).name : name, bytes});
        return {id: k};
      },
      get: async (id) => files.get(id).bytes,
      remove: async (id) => files.delete(id)
    };
    const master = newMasterKey();
    await createPusher({
      drive,
      master,
      exportDb: (f) => exportBackup(db, f),
      materials: () => Object.values(repo.listMaterialsAll()).flat(),
      readMaterial: async () => pdf,
      userData: tmp,
      device: 'pc',
      contentOf: () => 'C1' // パソコンの中身の印（docs/SYNC.md §14）
    }).push();
    // パソコンで合言葉を決めた（ドライブに合言葉で包んだ鍵を置く）
    const PASS = 'ぱそこんのあいことば';
    files.set(`id${++n}`, {name: KEYRING, bytes: Buffer.from(keyringBytes(await makeKeyring(master, PASS)))});
    const account = {auth: await authKey('a@example.com', PASS)}; // パソコンが作ったアカウント
    // iPad のアプリの画面を配る
    const www = path.join(ROOT, 'ipad', 'www');
    const TYPES = {
      '.js': 'text/javascript',
      '.mjs': 'text/javascript',
      '.css': 'text/css',
      '.html': 'text/html',
      '.json': 'application/json',
      '.wasm': 'application/wasm',
      '.svg': 'image/svg+xml',
      '.png': 'image/png'
    };
    const srv = http
      .createServer((q, r) => {
        let u = decodeURIComponent(q.url.split('?')[0]);
        if (u === '/') u = '/index.html';
        const p = path.join(www, u);
        if (!p.startsWith(www)) return r.writeHead(404).end();
        fs.readFile(p, (e, b) => {
          if (e) return r.writeHead(404).end();
          r.setHeader('content-type', TYPES[path.extname(p)] ?? 'application/octet-stream');
          r.end(b);
        });
      })
      .listen(0);
    const browser = await chromium.launch(process.env.PW_CHROMIUM ? {executablePath: process.env.PW_CHROMIUM} : {});
    try {
      const ctx = await browser.newContext({viewport: {width: 1180, height: 820}, hasTouch: true});
      await ctx.addInitScript(capacitorStub);
      const pg = await ctx.newPage();
      const errors = [];
      pg.on('pageerror', (e) => errors.push(e.message));
      if (process.env.DEBUG_LOCAL) pg.on('console', (m) => console.error('console', m.type(), m.text().slice(0, 300)));
      await routeSync(pg, files, account);
      // 開くとすぐホーム（最初の選ぶ画面はない）。まだデータはない
      await pg.goto(`http://127.0.0.1:${srv.address().port}/`);
      await pg.waitForFunction(() => !!window.daigaku && !!document.querySelector('#view')?.children.length, null, {
        timeout: 60000
      });
      assert.match(pg.url(), /\/m\/p\/src\/renderer\/index\.html/);
      // 設定 → データ：メールアドレスと合言葉でログイン（同じ合言葉で鍵も開く）→ サーバーから読み込む（開き直す）
      const linked = await pg.evaluate(
        (p) => window.daigaku['cloud.link']({email: 'a@example.com', passphrase: p}),
        PASS
      );
      assert.equal(linked.hasData, true, JSON.stringify(linked));
      assert.ok(!linked.needPassphrase, JSON.stringify(linked));
      const pulled = await pg.evaluate(() => window.daigaku['cloud.pull']());
      assert.equal(pulled.materials, 1, JSON.stringify(pulled));
      await pg.reload();
      // パソコンのデータで開く：ホームに授業が出る
      await pg.waitForFunction(() => document.body.textContent.includes('管理会計Ⅱ'), null, {timeout: 60000});
      // PDF を開く
      await pg.evaluate((id) => (location.hash = `#/viewer/${id}`), mat.id);
      await pg.waitForSelector('.pdf-page canvas', {timeout: 60000});
      // 印刷：iPad のアプリでは、注釈付きの PDF を iOS の印刷の画面（PrintPlugin）へ PDF のまま渡す（すぐ出る。確かめの窓をはさまない）
      await pg.click('[data-v="export"]');
      await pg.waitForFunction(() => window.__printed, null, {timeout: 30000});
      const printed = await pg.evaluate(() => window.__printed);
      assert.equal(printed.head, '%PDF-');
      assert.ok(printed.bytes > 500, `PDF の大きさ ${printed.bytes}`);
      assert.equal(printed.name, 'a');
      // iPad で変えたもの（文字入れの書式）は、開き直しても残る
      const saved = await pg.evaluate(
        (id) =>
          window.daigaku['pdf.textStyle']({
            materialId: id,
            style: {size: 20, bold: true, color: '#dd3333', align: 'left'}
          }),
        mat.id
      );
      assert.deepEqual(saved, {ok: true});
      await pg.waitForTimeout(2500); // 保存は少し待ってから
      await pg.reload();
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      const again = await pg.evaluate(
        async (id) => (await window.daigaku['pdf.open']({materialId: id})).textStyle,
        mat.id
      );
      assert.deepEqual(again, {size: 20, bold: true, color: '#dd3333', align: 'left'});
      // iPad で書いたものをドライブへ送れる（パソコンが送ったものから始めた。docs/SYNC.md §14）。パソコンが取り込めるように、始めた目録を書く
      const pcManifest = openJson(
        deriveKeys(master).enc,
        [...files.values()].find((f) => f.name === 'manifest').bytes,
        'manifest'
      );
      const pushed = await pg.evaluate(async () => window.daigaku['cloud.push']());
      assert.ok(!pushed?.error, pushed?.error);
      const sent = openJson(
        deriveKeys(master).enc,
        [...files.values()].find((f) => f.name === 'manifest').bytes,
        'manifest'
      );
      assert.equal(sent.origin, 'ipad');
      assert.equal(sent.base, pcManifest.at);
      assert.equal(sent.baseContent, 'C1');
      // 行ごとの変更の受け渡し（docs/SYNC.md §16）：パソコンで書いた授業が iPad に届き、iPad で書いた注釈がパソコンに届く
      // パソコンの側は、本物の受け渡しの部品（資料の置き場所・置く・画面への知らせ）で動かす
      const pcFiles = new FileManager({repo, root: path.join(tmp, 'root')});
      const pcCtx = {db, repo, files: pcFiles, rootDir: () => path.join(tmp, 'root'), notifyOthers: () => {}};
      const pcDeps = pcRelayDeps({ctx: pcCtx, userData: tmp});
      const pcRelay = createRelay({...pcDeps, drive, keys: deriveKeys(master), device: 'pc'});
      await pcRelay.startFrom();
      const c2 = repo.createCourse({term_id: term.id, name: '統計学', folder_name: '統計学'});
      assert.ok((await pcRelay.send()).sent >= 1);
      const pushedR = await pg.evaluate(() => window.daigaku['cloud.push']()); // 受け渡しをすぐ（ふだんは 15 秒ごと）
      assert.ok(!pushedR?.error, JSON.stringify(pushedR));
      const names = await pg.evaluate(async () =>
        Object.values((await window.daigaku['state.get']()).courses ?? {})
          .flat()
          .map((c) => c.name)
      );
      assert.ok(names.includes('統計学'), `パソコンで作った授業が iPad に届く：${names}`);
      const note = await pg.evaluate(async (id) => {
        const opened = await window.daigaku['pdf.open']({materialId: id});
        return window.daigaku['annotation.save']({
          materialId: id,
          sha256: opened.sha256,
          annotation: {page: 1, kind: 'text', rect: {x: 10, y: 10, w: 100, h: 20}, body: 'iPad のメモ'}
        });
      }, mat.id);
      assert.ok(!note?.error, JSON.stringify(note));
      await pg.evaluate(() => window.daigaku['cloud.push']());
      await pcRelay.receive();
      assert.ok(
        db.prepare("SELECT body FROM annotation WHERE body = 'iPad のメモ'").get(),
        'iPad の注釈がパソコンに届く'
      );
      assert.ok(repo.get('course', c2.id));
      // iPad でノートを作って書き、ノートの画面を閉じる。パソコンと受け渡しても、iPad のノートは残る
      const made = await pg.evaluate(
        async ({courseId, roundId}) => {
          const d = window.daigaku;
          const r = await d['note.open']({courseId, roundId, sub: '', paper: 'lined'});
          location.hash = `#/viewer/${r.materialId}`;
          return r;
        },
        {courseId: c1.id, roundId: r3.id}
      );
      assert.ok(made.materialId, JSON.stringify(made));
      await pg.waitForSelector('.pdf-page canvas', {timeout: 60000});
      await pg.evaluate(
        (id) =>
          window.daigaku['annotation.save']({
            materialId: id,
            annotation: {page: 1, kind: 'text', rect: {x: 10, y: 10, w: 100, h: 20}, body: 'ノートのメモ'}
          }),
        made.materialId
      );
      await pg.evaluate((cid) => (location.hash = `#/course/${cid}`), c1.id); // ノートの画面を閉じる
      await pg.waitForTimeout(4000);
      for (let i = 0; i < 3; i++) {
        await pg.evaluate(() => window.daigaku['cloud.push']());
        await pcRelay.send();
        await pcRelay.receive();
        await pcRelay.send();
      }
      await pg.evaluate(() => window.daigaku['cloud.push']());
      const kept = await pg.evaluate(async (id) => {
        const st = await window.daigaku['state.get']();
        return Object.values(st.materials ?? {})
          .flat()
          .filter((m) => m.id === id)
          .map((m) => m.status ?? 'ok');
      }, made.materialId);
      const pcRow = repo.get('material', made.materialId);
      assert.deepEqual(
        kept,
        ['ok'],
        `iPad のノートが残る（パソコン：${JSON.stringify(pcRow && {status: pcRow.status, path: pcRow.path})}）`
      );
      // iPad のホーム：LMS の同期・ログイン・規約の知らせは出さない（iPad では同期できない。v0.32.4）
      await pg.evaluate(() => (location.hash = '#/'));
      await pg.waitForSelector('.home');
      assert.deepEqual(
        await pg.evaluate(() => ({
          attention: !!document.querySelector('.attention'),
          sync: !!document.querySelector('.home-sync, [data-action="sync"]')
        })),
        {attention: false, sync: false},
        'iPad のホームに同期・要確認を出さない'
      );
      // 自分のフォルダ：iPad で作ったフォルダに付箋を足し、そこにノートを作って書く。パソコンが受けてフォルダを読み直しても、
      // どちらの端末でもノートは消えない（パソコンでも同じ付箋の下に置く）
      const fnote = await pg.evaluate(async () => {
        const d = window.daigaku;
        const f = await d['folder.create']({name: 'minimarium', scope: 'always', mode: 'new'});
        const s = await d['folder.addSub']({courseId: f.courseId});
        const r = await d['note.open']({courseId: f.courseId, roundId: null, sub: s.sub, paper: 'lined'});
        const opened = await d['pdf.open']({materialId: r.materialId});
        await d['annotation.save']({
          materialId: r.materialId,
          sha256: opened.sha256,
          annotation: {
            page: 1,
            kind: 'ink',
            rect: {x: 0, y: 0, w: 1, h: 1},
            body: (await import('/m/p/src/shared/ink.js')).encodePoints([
              [100, 200, 0.5],
              [140, 190, 0.5],
              [180, 205, 0.5]
            ]),
            style: {color: '#222222', width: 2, pressure: false}
          }
        });
        const saved = await d['pdf.save']({materialId: r.materialId, texts: []});
        await d['folder.scan']({courseId: f.courseId});
        return {courseId: f.courseId, sub: s.sub, id: r.materialId, saved};
      });
      assert.equal(fnote.saved.changed, true);
      const pcFolders = createFolders({repo, rootDir: () => path.join(tmp, 'root')});
      for (let i = 0; i < 3; i++) {
        await pg.evaluate(() => window.daigaku['cloud.push']());
        await pcRelay.receive();
        if (repo.get('course', fnote.courseId)) await pcFolders.scan(fnote.courseId);
        await pcRelay.send();
      }
      await pg.evaluate(async (cid) => {
        await window.daigaku['cloud.push']();
        await window.daigaku['folder.scan']({courseId: cid});
      }, fnote.courseId);
      const fkept = await pg.evaluate(async (id) => {
        const st = await window.daigaku['state.get']();
        const m = Object.values(st.materials ?? {})
          .flat()
          .find((x) => x.id === id);
        return m ? {status: m.status, sub: m.sub} : null;
      }, fnote.id);
      const pcNote = repo.get('material', fnote.id);
      const pcCourse = repo.get('course', fnote.courseId);
      const pcInfo = pcNote && {
        status: pcNote.status,
        rel: path.relative(pcCourse.dir, pcNote.path),
        has: fs.existsSync(pcNote.path)
      };
      assert.deepEqual(
        fkept,
        {status: 'ok', sub: fnote.sub},
        `iPad：足した付箋のノートが残る（パソコン：${JSON.stringify(pcInfo)}）`
      );
      assert.deepEqual(
        pcInfo,
        {status: 'ok', rel: path.join(fnote.sub, 'ノート.pdf'), has: true},
        'パソコン：同じ付箋の下に置く'
      );
      // iPad でノートの名前を変える → パソコンのファイルの名前もそろう（v0.32.2）
      const renamedPad = await pg.evaluate(
        async (id) => (await window.daigaku['note.rename']({materialId: id, name: 'ゼミの記録'})).name,
        fnote.id
      );
      assert.equal(renamedPad, 'ゼミの記録.pdf');
      await pg.evaluate(() => window.daigaku['cloud.push']());
      pcDeps.onRemote(await pcRelay.receive());
      let pcAfter = null;
      for (let i = 0; i < 20; i++) {
        const row = repo.get('material', fnote.id);
        pcAfter = {name: row.name, file: path.basename(row.path), has: fs.existsSync(row.path)};
        if (pcAfter.file === 'ゼミの記録.pdf') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.deepEqual(
        pcAfter,
        {name: 'ゼミの記録.pdf', file: 'ゼミの記録.pdf', has: true},
        'パソコンのファイルの名前もそろう'
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      srv.close();
      db.close();
    }
  }
);

test(
  'iPad だけで始める：開くとすぐホーム。設定で連携して合言葉を決め、新しいデータで使う。取り込んだ PDF は開き直しても残る',
  {skip: !chromium && 'Playwright がない', timeout: 240000},
  async () => {
    const built = spawnSync(process.execPath, ['ipad/build-www.mjs'], {cwd: ROOT, encoding: 'utf8'});
    assert.equal(built.status, 0, built.stderr);
    const files = new Map(); // 同期のサーバーの置き場（空から）
    const www = path.join(ROOT, 'ipad', 'www');
    const TYPES = {
      '.js': 'text/javascript',
      '.mjs': 'text/javascript',
      '.css': 'text/css',
      '.html': 'text/html',
      '.json': 'application/json',
      '.wasm': 'application/wasm',
      '.svg': 'image/svg+xml',
      '.png': 'image/png'
    };
    const srv = http
      .createServer((q, r) => {
        let u = decodeURIComponent(q.url.split('?')[0]);
        if (u === '/') u = '/index.html';
        const p = path.join(www, u);
        if (!p.startsWith(www)) return r.writeHead(404).end();
        fs.readFile(p, (e, b) => {
          if (e) return r.writeHead(404).end();
          r.setHeader('content-type', TYPES[path.extname(p)] ?? 'application/octet-stream');
          r.end(b);
        });
      })
      .listen(0);
    const browser = await chromium.launch(process.env.PW_CHROMIUM ? {executablePath: process.env.PW_CHROMIUM} : {});
    try {
      const ctx = await browser.newContext({viewport: {width: 1180, height: 820}, hasTouch: true});
      await ctx.addInitScript(capacitorStub);
      const pg = await ctx.newPage();
      const errors = [];
      pg.on('pageerror', (e) => errors.push(e.message));
      const account = {auth: null}; // まだアカウントがない
      await routeSync(pg, files, account);
      // 開くとすぐホーム（この iPad だけで新しく始める。ログインはまだ）
      await pg.goto(`http://127.0.0.1:${srv.address().port}/`);
      await pg.waitForFunction(() => !!window.daigaku && document.body.textContent.includes('自分のフォルダ'), null, {
        timeout: 60000
      });
      // 設定 → データ：ログイン → まだアカウントがないので作る（メールアドレス → 合言葉 → 作る → 合言葉をもう一度）
      await pg.evaluate(() => (location.hash = '#/settings?tab=data'));
      await pg.click('[data-icloud="link"]', {timeout: 30000});
      // 窓に答える。答えた窓が消えるのを待つ（次の窓がすぐ開くので、「開いた窓がない」は待たない）
      const answer = async (text) => {
        const d = await pg.waitForSelector('dialog.confirm-dialog[open]', {timeout: 30000});
        if (text != null) await (await d.$('input')).fill(text);
        await (await d.$('[value="ok"]')).click();
        await pg.waitForFunction((el) => !el.isConnected, d, {timeout: 30000});
      };
      await answer('t@example.com');
      await answer('はじめてのあいことば');
      await answer(null);
      await answer('はじめてのあいことば');
      await pg.waitForSelector('[data-icloud="unlink"]', {timeout: 60000});
      assert.ok(account.auth, 'アカウントを作った');
      assert.ok(
        [...files.values()].some((f) => f.name === 'keyring'),
        'サーバーには合言葉で包んだ鍵を置く'
      );
      // 新しいデータで使う：学期・フォルダを作り、PDF を取り込む
      const {PDFDocument, StandardFonts} = require('pdf-lib');
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage([595, 842]).drawText('iPad only', {x: 56, y: 780, size: 24, font});
      const pdf = Buffer.from(await doc.save());
      const made = await pg.evaluate(async (b64) => {
        const d = window.daigaku;
        const at = new Date().toISOString(); // 作る・取り込むと、すぐ残す（v0.29.1）。始めた時刻より後に残ったかを見る
        await d['term.save']({
          term: {label: '秋学期', year: 2026, start_date: '2026-10-01', end_date: '2027-03-31', rounds: 15}
        });
        const f = await d['folder.create']({name: '自分の授業', scope: 'always', mode: 'new'});
        const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const up = await d['material.uploadData']({courseId: f.courseId, files: [{name: 'mine.pdf', data}]});
        const st = await d['state.get']();
        return {up, id: Object.values(st.materials ?? {}).flat()[0]?.id, at};
      }, pdf.toString('base64'));
      assert.equal(made.up.added, 1);
      // iPad に残し終わるのを待ってから開き直す（決まった時間だけ待つと、遅い CI で間に合わない）：
      // 取り込んだあとにデータベースを残した・書いたファイル（w-）とその一覧を置いた
      await pg.waitForFunction(
        (at) => {
          const meta = JSON.parse(localStorage.getItem('palette.localdb') ?? 'null');
          const fs = Object.keys(JSON.parse(sessionStorage.getItem('__fs') ?? '{}'));
          return meta?.at > at && fs.includes('drive/local-files') && fs.some((k) => k.startsWith('drive/w-'));
        },
        made.at,
        {timeout: 30000}
      );
      await pg.reload();
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      const opened = await pg.evaluate(
        async (id) => (await window.daigaku['pdf.open']({materialId: id})).bytes?.length ?? 0,
        made.id
      );
      assert.equal(opened, pdf.length);
      // ノート：iPad で作ったノートは、開き直しても残る（作ってすぐ閉じても）
      const note = await pg.evaluate(async () => {
        const d = window.daigaku;
        const st = await d['state.get']();
        const course = Object.values(st.courses ?? {}).flat()[0];
        const r = await d['note.open']({courseId: course.id, roundId: null, sub: '', paper: 'lined'});
        return {r, course: course.id};
      });
      assert.ok(note.r?.materialId, JSON.stringify(note.r));
      await pg.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // 閉じた（ほかのアプリへ移った）
      await pg.reload();
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      const noteAgain = await pg.evaluate(async (id) => {
        const r = await window.daigaku['pdf.open']({materialId: id});
        return {bytes: r.bytes?.length ?? 0, error: r.error ?? null};
      }, note.r.materialId);
      assert.ok(noteAgain.bytes > 0, `作ったノートが残る：${JSON.stringify(noteAgain)}`);
      // 自分のフォルダの画面に戻る（フォルダを読み直す）：ノートは消えない
      const scanned = await pg.evaluate(
        async ({course, id}) => {
          const r = await window.daigaku['folder.scan']({courseId: course});
          const st = await window.daigaku['state.get']();
          const m = Object.values(st.materials ?? {})
            .flat()
            .find((x) => x.id === id);
          return {r, status: m?.status ?? null};
        },
        {course: note.course, id: note.r.materialId}
      );
      assert.equal(scanned.status, 'ok', `フォルダを読み直してもノートが残る：${JSON.stringify(scanned)}`);
      // 前の版で片付けてしまったノート（trashed。ファイルは iPad に残っている）も、読み直すと戻る
      const back = await pg.evaluate(
        async ({course, id}) => {
          const {localApp} = await import('/m/p/src/local/client.js');
          (await localApp()).local.repo.updateMaterial(id, {status: 'trashed'});
          await window.daigaku['folder.scan']({courseId: course});
          const st = await window.daigaku['state.get']();
          return Object.values(st.materials ?? {})
            .flat()
            .find((x) => x.id === id)?.status;
        },
        {course: note.course, id: note.r.materialId}
      );
      assert.equal(back, 'ok', '片付けてしまったノートも戻る');
      // 足した付箋（下のフォルダ）にノートを作る：作ってフォルダを読み直しても、その付箋に残る
      const subNote = await pg.evaluate(async (course) => {
        const d = window.daigaku;
        const s = await d['folder.addSub']({courseId: course});
        const r = await d['note.open']({courseId: course, roundId: null, sub: s.sub, paper: 'lined'});
        const opened = await d['pdf.open']({materialId: r.materialId});
        const a = await d['annotation.save']({
          materialId: r.materialId,
          sha256: opened.sha256,
          annotation: {
            page: 1,
            kind: 'ink',
            rect: {x: 0, y: 0, w: 1, h: 1},
            body: (await import('/m/p/src/shared/ink.js')).encodePoints([
              [100, 200, 0.5],
              [140, 190, 0.5],
              [180, 205, 0.5]
            ]),
            style: {color: '#222222', width: 2, pressure: false}
          }
        });
        const saved = await d['pdf.save']({materialId: r.materialId, texts: []});
        const scan = await d['folder.scan']({courseId: course});
        const st = await d['state.get']();
        const m = Object.values(st.materials ?? {})
          .flat()
          .find((x) => x.id === r.materialId);
        const notes = Object.values(st.materials ?? {})
          .flat()
          .filter((x) => x.source === 'note')
          .map((x) => [x.id, x.status, x.sub ?? null]);
        return {s, r, a: !!a?.annotation, saved, scan, m: m ? {status: m.status, sub: m.sub ?? null} : null, notes};
      }, note.course);
      assert.equal(subNote.saved.changed, true, '書いた線をノートに描き込んだ');
      assert.deepEqual(
        subNote.m,
        {status: 'ok', sub: subNote.s.sub},
        `足した付箋のノートが残る：${JSON.stringify(subNote)}`
      );
      // 1 つの付箋にノートを何冊でも、名前を付けて作れる（v0.32.0）。同じ名前は (2) を付ける。fresh でなければ今のノートを開く
      const many = await pg.evaluate(
        async ({course, sub}) => {
          const d = window.daigaku;
          const a = await d['note.open']({
            courseId: course,
            roundId: null,
            sub,
            paper: 'lined',
            fresh: true,
            name: '講義メモ'
          });
          const b = await d['note.open']({
            courseId: course,
            roundId: null,
            sub,
            paper: 'lined',
            fresh: true,
            name: '講義メモ.pdf'
          });
          const again = await d['note.open']({courseId: course, roundId: null, sub, paper: 'lined'});
          const st = await d['state.get']();
          const names = (st.materials?.[course] ?? [])
            .filter((m) => m.source === 'note' && m.status === 'ok' && m.sub === sub)
            .map((m) => m.name)
            .sort();
          return {
            created: [a.created, b.created],
            distinct: a.materialId !== b.materialId,
            againNew: again.created,
            names,
            ids: [a.materialId, b.materialId]
          };
        },
        {course: note.course, sub: subNote.s.sub}
      );
      const {ids: manyIds, ...manyRest} = many;
      assert.deepEqual(
        manyRest,
        {
          created: [true, true],
          distinct: true,
          againNew: false,
          names: ['ノート.pdf', '講義メモ (2).pdf', '講義メモ.pdf']
        },
        `名前を付けて何冊でも作れる：${JSON.stringify(many)}`
      );
      // あとから名前を変える（v0.32.1）：ファイルの名前も変わる。同じ名前には (2)。読み直しても同じノートのまま開ける
      const renamed = await pg.evaluate(
        async ({course, ids}) => {
          const d = window.daigaku;
          const r1 = await d['note.rename']({materialId: ids[0], name: '経営学メモ'});
          const r2 = await d['note.rename']({materialId: ids[1], name: '経営学メモ.pdf'});
          const empty = await d['note.rename']({materialId: ids[0], name: '  '});
          await d['folder.scan']({courseId: course});
          const st = await d['state.get']();
          const mine = (st.materials?.[course] ?? []).filter((m) => ids.includes(m.id));
          const opened = await d['pdf.open']({materialId: ids[1]});
          return {
            names: [r1.name, r2.name],
            empty: !!empty.error,
            after: mine.map((m) => [m.name, m.status, m.sub]).sort(),
            bytes: opened.bytes?.length > 0
          };
        },
        {course: note.course, ids: manyIds}
      );
      assert.deepEqual(
        renamed,
        {
          names: ['経営学メモ.pdf', '経営学メモ (2).pdf'],
          empty: true,
          after: [
            ['経営学メモ (2).pdf', 'ok', subNote.s.sub],
            ['経営学メモ.pdf', 'ok', subNote.s.sub]
          ],
          bytes: true
        },
        `ノートの名前をあとから変えられる：${JSON.stringify(renamed)}`
      );
      // 画面で（動画と同じ手順）：足した付箋の「＋ ノート」→ 方眼 → 書く →「保存しました」→ 授業へ戻る。ノートが付箋に出る
      const ui = await pg.evaluate(async () => {
        const d = window.daigaku;
        const at = new Date().toISOString();
        const f = await d['folder.create']({name: 'UI のフォルダ', scope: 'always', mode: 'new'});
        const s = await d['folder.addSub']({courseId: f.courseId});
        return {courseId: f.courseId, sub: s.sub, at};
      });
      await pg.waitForFunction((at) => JSON.parse(localStorage.getItem('palette.localdb') ?? 'null')?.at > at, ui.at, {
        timeout: 30000
      });
      await pg.waitForTimeout(1500);
      await pg.reload();
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      await pg.evaluate((cid) => (location.hash = `#/course/${cid}`), ui.courseId);
      const plus = pg.locator(`[data-action="round-notebook"][data-sub="${ui.sub}"]`);
      await plus.waitFor({timeout: 30000});
      await plus.click();
      await pg.locator('[role="menuitem"]', {hasText: '方眼'}).first().click();
      // 名前を聞かれる（v0.32.0）：はじめの値（ノート）のまま作る
      const ask = pg.locator('dialog.confirm-dialog input');
      await ask.waitFor({timeout: 10000});
      assert.equal(await ask.inputValue(), 'ノート', '名前のはじめの値');
      await pg.locator('dialog.confirm-dialog .btn--primary', {hasText: '作る'}).click();
      await pg.waitForSelector('.pdf-page canvas', {timeout: 60000});
      const box = await pg.locator('.pdf-page').first().boundingBox();
      await pg.mouse.move(box.x + 120, box.y + 200);
      await pg.mouse.down();
      for (let i = 1; i <= 10; i++) await pg.mouse.move(box.x + 120 + i * 15, box.y + 200 + (i % 2) * 10);
      await pg.mouse.up();
      await pg.waitForFunction(() => document.body.textContent.includes('保存しました'), null, {timeout: 30000});
      // ペン（Apple Pencil）で書く：書いている途中の線はアプリに頼み（confirm）、書き終えて線を描いたら消してもらう（done）。
      // ページの下書きは隠さない（v0.38.1。アプリが描けなくても線が消えない）。マウスで書いた線は頼まない
      const live = await pg.evaluate(async () => {
        const el = document.querySelector('.pdf-page');
        const r = el.getBoundingClientRect();
        const before = document.querySelectorAll('.pdf-page__ink path').length;
        const ev = (type, i, buttons) =>
          el.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 7,
              pointerType: 'pen',
              isPrimary: true,
              buttons,
              button: type === 'pointermove' ? -1 : 0,
              pressure: buttons ? 0.5 : 0,
              clientX: r.left + 100 + i * 12,
              clientY: r.top + 320 + (i % 2) * 8
            })
          );
        ev('pointerdown', 0, 1);
        await new Promise((ok) => setTimeout(ok, 50));
        const hidden = document.querySelector('.ink-draft')?.style.visibility;
        for (let i = 1; i <= 8; i++) ev('pointermove', i, 1);
        ev('pointerup', 8, 0);
        await new Promise((ok) => setTimeout(ok, 300));
        return {
          calls: (window.__live ?? []).map(([k, o]) =>
            k === 'confirm' ? [k, o.width > 0, /^#/.test(o.color), o.even, o.thinning >= 0] : [k]
          ),
          hidden,
          drawn: document.querySelectorAll('.pdf-page__ink path').length > before,
          draft: document.querySelectorAll('.ink-draft').length
        };
      });
      assert.deepEqual(
        live,
        {calls: [['confirm', true, true, false, true], ['done']], hidden: '', drawn: true, draft: 0},
        'ペンの線はアプリが途中を描き、ページの線と入れ替える'
      );
      // 点を打ってすぐ離したのが届かず（iPad の WebKit）、次の画の動きが同じペンの線として来た：アプリの「触れた」の知らせで
      // 線を分ける（v0.38.3。前は点と次の画が線でつながった）。ペンで書く道具のときはスクリブルを外している
      const split = await pg.evaluate(async () => {
        const el = document.querySelector('.pdf-page');
        const r = el.getBoundingClientRect();
        const before = document.querySelectorAll('.pdf-page__ink path').length;
        const send = (k) => (window.__penL?.[k] ?? []).forEach((cb) => cb({}));
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const ev = (type, x, y) =>
          el.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 7,
              pointerType: 'pen',
              isPrimary: true,
              buttons: type === 'pointerup' ? 0 : 1,
              button: type === 'pointermove' ? -1 : 0,
              pressure: type === 'pointerup' ? 0 : 0.5,
              clientX: r.left + x,
              clientY: r.top + y
            })
          );
        send('began');
        ev('pointerdown', 100, 420);
        ev('pointermove', 102, 422);
        send('ended'); // 離した（ページには届かない）
        await wait(80);
        send('began'); // 次の画
        for (let i = 0; i <= 6; i++) ev('pointermove', 220 + i * 10, 440);
        ev('pointerup', 280, 440);
        await wait(400);
        const paths = [...document.querySelectorAll('.pdf-page__ink path')].slice(before);
        const boxes = paths.map((p) => p.getBoundingClientRect().width);
        return {strokes: paths.length, narrow: boxes.every((w) => w < 100), scribble: window.__scribble};
      });
      assert.deepEqual(split, {strokes: 2, narrow: true, scribble: false}, '点と次の画は別の線');
      // 拡大：ペンの線の写し（キャンバス）を下に敷き、描き直す間も線が消えない。少しあとで捨てる（v0.38.4）
      const snap = await pg.evaluate(async () => {
        const btn = document.querySelector('[data-v="zoom-in"]');
        btn.click();
        const during = document.querySelectorAll('.pdf-page__snap').length;
        const svg = getComputedStyle(document.querySelector('.pdf-page__ink')).visibility;
        await new Promise((ok) => setTimeout(ok, 3000));
        return {during: during > 0, svg, after: document.querySelectorAll('.pdf-page__snap').length};
      });
      assert.deepEqual(snap, {during: true, svg: 'visible', after: 0}, '拡大の間は線の写しを敷く');
      // ページ番号の欄を空にしても（スクリブルで字が入っても）1 ページ目へ飛ばない。見ている場所は止まるたびに覚える（v0.38.5）
      const stay = await pg.evaluate(async () => {
        window.scrollBy(0, 300);
        const y = window.scrollY;
        const input = document.querySelector('[data-v="page"]');
        input.value = '';
        input.dispatchEvent(new Event('change'));
        await new Promise((ok) => setTimeout(ok, 1000));
        const id = location.hash.split('/viewer/')[1]?.split('?')[0];
        const spot = JSON.parse(localStorage.getItem(`viewer.spot.${id}`) ?? 'null');
        return {moved: y > 0, same: window.scrollY === y, value: input.value, kept: (spot?.y ?? 0) > 0};
      });
      assert.deepEqual(stay, {moved: true, same: true, value: '1', kept: true}, '空の番号では移らない');
      await pg.locator('[data-v="zoom-out"]').click();
      await pg.waitForFunction(() => document.body.textContent.includes('保存しました'), null, {timeout: 30000});
      await pg.locator('[data-v="back"]').click();
      await pg.waitForTimeout(3000);
      const uiState = await pg.evaluate(async (cid) => {
        const st = await window.daigaku['state.get']();
        const notes = (st.materials?.[cid] ?? []).filter((m) => m.source === 'note');
        return {
          hash: location.hash,
          notes: notes.map((m) => ({status: m.status, sub: m.sub})),
          shown: document.querySelectorAll('.file[data-material]').length
        };
      }, ui.courseId);
      assert.deepEqual(
        uiState,
        {hash: `#/course/${ui.courseId}`, notes: [{status: 'ok', sub: ui.sub}], shown: 1},
        '書いて閉じたノートが付箋に出る（v0.30.4。前は 0 バイトになって片付けられていた）'
      );
      // 編集画面の上の並びは、どの幅でも 1 段に収まる（v0.31.0。前は 960〜1280px で右端がはみ出し、「操作」などが切れていた）。
      // iPad の横（1366・1194・1180・1133・1024）・縦（820・744）・2 つ並べた半分（590 ほど）を含む
      const barNote = await pg.evaluate(
        async (cid) => (await window.daigaku['state.get']()).materials[cid].find((m) => m.source === 'note').id,
        ui.courseId
      );
      const over = [];
      for (const w of [
        1366, 1280, 1194, 1180, 1133, 1100, 1060, 1024, 1000, 960, 920, 900, 820, 744, 700, 640, 600, 590, 560
      ]) {
        await pg.setViewportSize({width: w, height: 800});
        await pg.evaluate((h) => (location.hash = h), `#/viewer/${barNote}`);
        await pg.waitForSelector('.viewer-bar');
        await pg.waitForTimeout(w === 1366 ? 2500 : 600);
        const px = await pg.evaluate(() => {
          const b = document.querySelector('.viewer-bar');
          return b.scrollWidth - b.clientWidth;
        });
        if (px > 0) over.push([w, px]);
      }
      // 資料（PDF）を開いたとき：ノートから来たときだけの「‹ 資料」と、資料の名前は出さない（v0.31.1）
      await pg.setViewportSize({width: 1366, height: 800});
      await pg.evaluate((h) => (location.hash = h), `#/viewer/${made.id}`);
      await pg.waitForSelector('.pdf-page canvas', {timeout: 60000});
      assert.deepEqual(
        await pg.evaluate(() =>
          ['[data-v="note-back"]', '.viewer-bar__name'].map((q) => {
            const el = document.querySelector(q);
            return !!el && el.getClientRects().length > 0;
          })
        ),
        [false, false],
        '資料の画面に「‹ 資料」と資料の名前を出さない'
      );
      assert.deepEqual(over, [], `編集画面の上の並びがはみ出す幅（幅, はみ出した px）：${JSON.stringify(over)}`);
      // 授業の名前が長くても、1366px 以上で 1 段に収まる（v0.32.8。前は戻るボタンが伸び、PDF で 177px はみ出した）
      const overLong = [];
      for (const [w, h] of [
        [1366, `#/viewer/${made.id}`],
        [1366, `#/viewer/${barNote}`],
        [1440, `#/viewer/${made.id}`]
      ]) {
        await pg.setViewportSize({width: w, height: 800});
        await pg.evaluate((x) => (location.hash = x), h);
        await pg.waitForSelector('.viewer-bar');
        await pg.waitForTimeout(1500);
        // LMS の授業は名前を変えられないので、戻るボタンの字（授業の名前）を長くして確かめる
        await pg.evaluate(() => {
          document.querySelector('.viewer-bar [data-v="back"]').textContent =
            '経営学特論III（月曜2限・とても長い授業名のテスト用）';
        });
        await pg.waitForTimeout(300);
        const px = await pg.evaluate(() => {
          const b = document.querySelector('.viewer-bar');
          return b.scrollWidth - b.clientWidth;
        });
        if (px > 0) overLong.push([w, h, px]);
      }
      assert.deepEqual(overLong, [], `長い授業の名前で、上の並びがはみ出す：${JSON.stringify(overLong)}`);
      // 文字隠しペン（青ペン）は、自分で入れた文字（文字入れ）にも吸い付く（v0.32.5。前は PDF の文字だけだった）
      await pg.setViewportSize({width: 1366, height: 900});
      await pg.evaluate((id) => (location.hash = `#/viewer/${id}`), made.id);
      await pg.waitForSelector('.pdf-page canvas', {timeout: 60000});
      const typed = await pg.evaluate(async (id) => {
        const opened = await window.daigaku['pdf.open']({materialId: id});
        return window.daigaku['annotation.save']({
          materialId: id,
          sha256: opened.sha256,
          annotation: {page: 1, kind: 'text', rect: {x: 60, y: 300, w: 300, h: 40}, body: '自分の答え'}
        });
      }, made.id);
      assert.ok(!typed?.error, JSON.stringify(typed));
      await pg.reload();
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      await pg.waitForSelector('.anno-text .anno-text__run', {timeout: 60000});
      await pg.waitForTimeout(800);
      const tb = await pg.evaluate(async () => {
        document.querySelector('.anno-text').scrollIntoView({block: 'center'});
        await new Promise((r) => setTimeout(r, 400));
        const r = document.createRange();
        const n = document.querySelector('.anno-text .anno-text__run').firstChild;
        r.selectNodeContents(n);
        const b = r.getBoundingClientRect();
        return {left: b.left, right: b.right, top: b.top, bottom: b.bottom};
      });
      await pg.keyboard.press('Control+k');
      const y = (tb.top + tb.bottom) / 2;
      await pg.mouse.move(tb.left - 6, y);
      await pg.mouse.down();
      for (let i = 1; i <= 8; i++) await pg.mouse.move(tb.left - 6 + ((tb.right - tb.left + 12) * i) / 8, y);
      await pg.mouse.up();
      await pg.waitForTimeout(1500);
      const masked = await pg.evaluate(async (id) => {
        const list = (await window.daigaku['annotation.list']({materialId: id})).annotations ?? [];
        const m = list.find((a) => a.kind === 'mask');
        const el = document.querySelector('.anno-mask:not(.anno-mask--draft)');
        const box = el?.getBoundingClientRect();
        return {body: m?.body ?? null, h: box ? Math.round(box.height) : 0};
      }, made.id);
      assert.equal(masked.body, '自分の答え', `文字入れの字を隠す：${JSON.stringify(masked)}`);
      assert.ok(
        Math.abs(masked.h - Math.round(tb.bottom - tb.top)) <= 2,
        `文字入れの行の高さに合わせる：${JSON.stringify({masked, tb})}`
      );
      // 投げ縄ペン（v0.32.6。ショップの品）：囲んだペンの線を選び、まとめて動かす・取り消す・消す
      const inkSaved = await pg.evaluate(async (id) => {
        const d = window.daigaku;
        const opened = await d['pdf.open']({materialId: id});
        const {encodePoints} = await import('/m/p/src/shared/ink.js');
        const r = await d['annotation.save']({
          materialId: id,
          sha256: opened.sha256,
          annotation: {
            page: 1,
            kind: 'ink',
            rect: {x: 300, y: 600, w: 80, h: 20},
            body: encodePoints([
              [300, 600, 0.5],
              [340, 620, 0.5],
              [380, 605, 0.5]
            ]),
            style: {color: '#222222', width: 2, pressure: false}
          }
        });
        return r.annotation?.id;
      }, made.id);
      assert.ok(inkSaved, 'ペンの線を入れる');
      await pg.reload();
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      await pg.waitForSelector('.pdf-page canvas', {timeout: 60000});
      await pg.waitForTimeout(800);
      // 投げ縄ペンを持つ（ポイントで買う品なので、テストでは画面の道具を直接持たせる）
      await pg.evaluate(async () => {
        const {DeskTools} = await import('/m/p/src/renderer/desk-tools.js');
        const open = DeskTools.prototype.openCorner;
        DeskTools.prototype.openCorner = function (...args) {
          window.__viewer = this;
          return open.apply(this, args);
        };
      });
      await pg.keyboard.press('Escape');
      await pg.evaluate(async () => {
        const {itemOf} = await import('/m/p/src/shared/stationery.js');
        window.__viewer.usePen(itemOf('lasso-blue'));
      });
      const inkBox = await pg.evaluate(async () => {
        const el = [...document.querySelectorAll('.pdf-page svg path')].find((x) => x.dataset.key);
        el.scrollIntoView({block: 'center'});
        await new Promise((r) => setTimeout(r, 400));
        const b = el.getBoundingClientRect();
        return {cx: (b.left + b.right) / 2, cy: (b.top + b.bottom) / 2, w: b.width, h: b.height};
      });
      const loop = async (b) => {
        const rx = b.w / 2 + 30,
          ry = b.h / 2 + 30;
        await pg.mouse.move(b.cx + rx, b.cy);
        await pg.mouse.down();
        for (let i = 1; i <= 24; i++)
          await pg.mouse.move(
            b.cx + rx * Math.cos((i / 24) * 2 * Math.PI),
            b.cy + ry * Math.sin((i / 24) * 2 * Math.PI)
          );
        await pg.mouse.up();
      };
      await loop(inkBox);
      assert.ok(await pg.$('.lasso-box'), '囲んだら選んだ四角が出る');
      await pg.mouse.move(inkBox.cx, inkBox.cy);
      await pg.mouse.down();
      for (let i = 1; i <= 6; i++) await pg.mouse.move(inkBox.cx + i * 10, inkBox.cy + i * 5);
      await pg.mouse.up();
      await pg.waitForTimeout(1200);
      const inkNow = async () =>
        pg.evaluate(
          async ({id, inkId}) => {
            const list = (await window.daigaku['annotation.list']({materialId: id})).annotations ?? [];
            const a = list.find((x) => x.id === inkId);
            return a
              ? {first: JSON.parse(a.body).slice(0, 2), rect: a.rect, color: a.style.color, width: a.style.width}
              : null;
          },
          {id: made.id, inkId: inkSaved}
        );
      const moved = await inkNow();
      const scale = await pg.evaluate(() => window.__viewer.pages[0].viewport.scale);
      assert.ok(
        moved && Math.abs(moved.first[0] - (300 + 60 / scale)) < 1 && Math.abs(moved.first[1] - (600 - 30 / scale)) < 1,
        `囲んだ線をまとめて動かす：${JSON.stringify({moved, scale})}`
      );
      assert.ok(
        Math.abs(moved.rect.x - (moved.first[0] - 1)) < 1.5,
        `線を囲む四角も一緒に動く：${JSON.stringify(moved)}`
      );
      await pg.keyboard.press('Control+z');
      await pg.waitForTimeout(1200);
      assert.deepEqual((await inkNow())?.first, [300, 600], '取り消すと元の位置に戻る');
      // 色を変える・大きさを変える・複製する・消す（v0.32.7）
      const inks = async () =>
        pg.evaluate(
          async (id) =>
            ((await window.daigaku['annotation.list']({materialId: id})).annotations ?? []).filter(
              (x) => x.kind === 'ink'
            ).length,
          made.id
        );
      await loop(inkBox);
      await pg.click('.lasso-bar__color[data-lasso-color="#d93025"]');
      await pg.waitForTimeout(1200);
      assert.equal((await inkNow())?.color, '#d93025', '選んだ線の色を変える');
      const small = await inkNow();
      const grip = await pg.evaluate(() => {
        const b = document.querySelector('.lasso-box__grip').getBoundingClientRect();
        return {x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2};
      });
      await pg.mouse.move(grip.x, grip.y);
      await pg.mouse.down();
      for (let i = 1; i <= 6; i++) await pg.mouse.move(grip.x + i * 16, grip.y + i * 8);
      await pg.mouse.up();
      await pg.waitForTimeout(1200);
      const big = await inkNow();
      assert.ok(
        big.rect.w > small.rect.w * 1.3 && big.width > small.width * 1.3,
        `右下のつまみで大きくする（線の太さも）：${JSON.stringify({small, big})}`
      );
      const count = await inks();
      await pg.click('[data-lasso="copy"]');
      await pg.waitForTimeout(1200);
      assert.equal(await inks(), count + 1, '複製する');
      await pg.click('[data-lasso="del"]');
      await pg.waitForTimeout(1200);
      assert.equal(await inks(), count, '「消す」で選んだ線（複製）を消す');
      assert.ok(await inkNow(), '元の線は残る');
      // 投げ縄で選んだ線をコピーして貼る：帯の「コピー」→ 下の帯の「貼り付け」（キーボードのない iPad）・⌘X（v0.32.10）
      assert.equal(
        await pg.$eval('[data-v="lasso-paste"]', (b) => b.closest('[data-group]').hidden),
        false,
        '投げ縄ペンで下の帯が出る'
      );
      const nowBox = await pg.evaluate(() => {
        const b = [...document.querySelectorAll('.pdf-page svg path')]
          .find((x) => x.dataset.key)
          .getBoundingClientRect();
        return {cx: (b.left + b.right) / 2, cy: (b.top + b.bottom) / 2, w: b.width, h: b.height};
      });
      await loop(nowBox);
      await pg.click('[data-lasso="clip"]');
      assert.equal(await pg.$eval('[data-v="lasso-paste"]', (b) => b.disabled), false, 'コピーしたら貼り付けを押せる');
      await pg.click('[data-v="lasso-paste"]');
      await pg.waitForTimeout(1200);
      assert.equal(await inks(), count + 1, '「貼り付け」でペンの線が増える');
      const pasted = await pg.evaluate(() => window.__viewer.lassoSel?.items.map((a) => a.kind));
      assert.deepEqual(pasted, ['ink'], '貼った線を投げ縄で選んだままにする');
      const shifted = await pg.evaluate(async (id) => {
        const list = ((await window.daigaku['annotation.list']({materialId: id})).annotations ?? []).filter(
          (x) => x.kind === 'ink'
        );
        return list.map((a) => JSON.parse(a.body)[0]);
      }, made.id);
      assert.ok(
        shifted.length === 2 && shifted[1] - shifted[0] > 5 && shifted[1] - shifted[0] < 20,
        `貼った線は元の線から少しずらす：${JSON.stringify(shifted)}`
      );
      await pg.keyboard.press('Control+x');
      await pg.waitForTimeout(1200);
      assert.equal(await inks(), count, '⌘X で投げ縄で選んだ線を切り取る');
      assert.equal(await pg.$('.lasso-box'), null, '切り取ったら囲みも消える');
      // コメント：ペン（Apple Pencil）で本文に書き始めたら、筆箱のペンに持ち替えて手書きになる
      await pg.keyboard.press('Control+m');
      await pg.mouse.click(inkBox.cx - 200, inkBox.cy);
      await pg.waitForSelector('.anno-note.is-open textarea');
      const noted = await pg.evaluate(async () => {
        const ta = document.querySelector('.anno-note.is-open textarea');
        const before = ta.closest('.anno-note__pop').dataset.mode;
        const b = ta.getBoundingClientRect();
        const ev = (type, target, x) =>
          target.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 1,
              pointerType: 'pen',
              isPrimary: true,
              button: type === 'pointermove' ? -1 : 0,
              buttons: type === 'pointerup' ? 0 : 1,
              pressure: 0.5,
              clientX: b.left + x,
              clientY: b.top + 20
            })
          );
        ev('pointerdown', ta, 20);
        const svg = ta.closest('.anno-note__body').querySelector('.anno-note__ink');
        for (let x = 25; x <= 80; x += 5) ev('pointermove', svg, x);
        ev('pointerup', svg, 80);
        await new Promise((r) => setTimeout(r, 300));
        return {
          before,
          after: ta.closest('.anno-note__pop').dataset.mode,
          tool: window.__viewer.tool,
          strokes: ta.closest('.anno-note__body').querySelectorAll('.anno-note__ink path').length
        };
      });
      assert.deepEqual(
        {before: noted.before, after: noted.after, tool: noted.tool},
        {before: 'text', after: 'pen', tool: 'ink'},
        `ペンで書き始めたらペンに持ち替える：${JSON.stringify(noted)}`
      );
      assert.ok(noted.strokes >= 1, `書き始めた線がそのまま入る：${JSON.stringify(noted)}`);
      // ペンの横のボタン（v0.33.1。Surface のペンのバレルボタン）：1 回で次のペン・2 回で前のペン・長押しで消しゴム
      const barrel = await pg.evaluate(async () => {
        const v = window.__viewer;
        for (const a of v.annos.values()) if (a.kind === 'note') v.openNote(a, false);
        const page = document.querySelector('.pdf-page');
        const b = page.getBoundingClientRect();
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const ev = (type, buttons, button = -1) =>
          page.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 7,
              pointerType: 'pen',
              isPrimary: true,
              button,
              buttons,
              clientX: b.left + b.width / 2,
              clientY: b.top + 60
            })
          );
        const first = v.st.slots.findIndex(Boolean);
        v.useSlot(first);
        const seen = {first, slot: [], tool: []};
        const note = () => (seen.slot.push(v.slot), seen.tool.push(v.tool));
        // 浮かせて押す・離す（動きの buttons の 2）
        ev('pointermove', 2);
        ev('pointermove', 2);
        await wait(100);
        ev('pointermove', 0);
        await wait(500);
        note(); // 次のペン
        // 2 回続けて押す
        ev('pointermove', 2);
        await wait(60);
        ev('pointermove', 0);
        await wait(120);
        ev('pointermove', 2);
        await wait(60);
        ev('pointermove', 0);
        await wait(500);
        note(); // 前のペン（最初のペン）
        // 押しながら触れる（押したときの button 2）：書かない。離したあとの右クリックは止める
        const lines = document.querySelectorAll('.pdf-page svg path').length;
        const down = ev('pointerdown', 2, 2);
        await wait(80);
        ev('pointerup', 0, 2);
        const menu = page.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));
        await wait(500);
        note(); // 次のペン
        seen.drawn = document.querySelectorAll('.pdf-page svg path').length - lines;
        seen.downDefault = down;
        seen.menuDefault = menu;
        // 長押し
        ev('pointermove', 2);
        await wait(700);
        ev('pointermove', 0);
        await wait(500);
        note(); // 消しゴム
        return seen;
      });
      const second = barrel.slot[0];
      assert.ok(second !== barrel.first && second !== null, `1 回押すと次のペン：${JSON.stringify(barrel)}`);
      assert.deepEqual(
        {
          back: barrel.slot[1],
          again: barrel.slot[2],
          drawn: barrel.drawn,
          down: barrel.downDefault,
          menu: barrel.menuDefault,
          tool: barrel.tool[3]
        },
        {back: barrel.first, again: second, drawn: 0, down: false, menu: false, tool: 'eraser'},
        `2 回で前のペン・押しながら触れても書かない・右クリックを止める・長押しで消しゴム：${JSON.stringify(barrel)}`
      );
      // ペン先を止めると図形に直す（v0.32.7）：丸は円に、線は直線に
      await pg.evaluate(async () => {
        const {itemOf} = await import('/m/p/src/shared/stationery.js');
        const v = window.__viewer;
        for (const a of v.annos.values()) if (a.kind === 'note') v.openNote(a, false);
        v.usePen(itemOf(v.st.slots.find((id) => itemOf(id)?.type === 'pen')));
      });
      const drawHold = async (pts) => {
        await pg.mouse.move(...pts[0]);
        await pg.mouse.down();
        for (const p of pts.slice(1)) await pg.mouse.move(...p);
        await pg.waitForTimeout(1000); // 止める
        await pg.mouse.up();
        await pg.waitForTimeout(1200);
        return pg.evaluate(async (id) => {
          const list = ((await window.daigaku['annotation.list']({materialId: id})).annotations ?? []).filter(
            (x) => x.kind === 'ink'
          );
          const a = list.at(-1);
          const f = JSON.parse(a.body);
          const pts = [];
          for (let i = 0; i < f.length; i += 3) pts.push([f[i], f[i + 1]]);
          return {pressure: a.style.pressure ?? null, pts};
        }, made.id);
      };
      const cx = inkBox.cx,
        cy = inkBox.cy + 170;
      const circle = await drawHold(
        Array.from({length: 42}, (_, k) => {
          const t = (Math.PI * 2 * k) / 40;
          return [cx + 60 * Math.cos(t) + (k % 3) - 1, cy + 55 * Math.sin(t) + (k % 2)];
        })
      );
      const c0 = circle.pts
        .slice(1)
        .reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0])
        .map((v) => v / (circle.pts.length - 1));
      const radii = circle.pts.map((p) => Math.hypot(p[0] - c0[0], p[1] - c0[1]));
      assert.equal(circle.pressure, 'even', '図形は同じ太さの線');
      assert.ok(
        Math.max(...radii) - Math.min(...radii) < Math.max(...radii) * 0.03,
        `止めた丸は円になる：${JSON.stringify({min: Math.min(...radii), max: Math.max(...radii)})}`
      );
      const line = await drawHold(Array.from({length: 20}, (_, k) => [cx - 100 + k * 10, cy + 120 + (k % 2) * 3]));
      const [p0, p1] = [line.pts[0], line.pts.at(-1)];
      const off = Math.max(
        ...line.pts.map(
          (p) =>
            Math.abs((p1[0] - p0[0]) * (p0[1] - p[1]) - (p0[0] - p[0]) * (p1[1] - p0[1])) /
            Math.hypot(p1[0] - p0[0], p1[1] - p0[1])
        )
      );
      assert.ok(off < 0.05, `止めた線は直線になる（ずれ ${off}）`);
      // 途中で止めただけ・小さな字・切ったときは直さない（v0.32.8）。線は捨てない
      const lastInk = () =>
        pg.evaluate(async (id) => {
          const list = ((await window.daigaku['annotation.list']({materialId: id})).annotations ?? []).filter(
            (x) => x.kind === 'ink'
          );
          const a = list.at(-1);
          const f = JSON.parse(a.body);
          const xs = [],
            ys = [];
          for (let i = 0; i < f.length; i += 3) (xs.push(f[i]), ys.push(f[i + 1]));
          return {
            pressure: a.style.pressure ?? null,
            n: list.length,
            w: Math.max(...xs) - Math.min(...xs),
            h: Math.max(...ys) - Math.min(...ys)
          };
        }, made.id);
      const strokes = async (segs) => {
        await pg.mouse.move(...segs[0][0]);
        await pg.mouse.down();
        for (const [i, seg] of segs.entries()) {
          for (const p of seg.slice(i ? 0 : 1)) await pg.mouse.move(...p);
          if (i < segs.length - 1 || segs.length === 1) await pg.waitForTimeout(1000); // 止める（続けて書く線の終わりは止めない）
        }
        await pg.mouse.up();
        await pg.waitForTimeout(1200);
        return lastInk();
      };
      const before = (await lastInk()).n;
      const mid = await strokes([
        Array.from({length: 12}, (_, k) => [cx - 100 + k * 10, cy + 200]),
        Array.from({length: 12}, (_, k) => [cx + 10, cy + 210 + k * 10])
      ]);
      assert.ok(
        mid.n === before + 1 && mid.pressure !== 'even' && mid.h > mid.w * 0.8,
        `途中で止めても続けて書ける：${JSON.stringify(mid)}`
      );
      const tiny = await strokes([Array.from({length: 8}, (_, k) => [cx - 150, cy + 200 + k * 3])]);
      assert.notEqual(tiny.pressure, 'even', '小さな線（字）は直さない');
      await pg.evaluate(() => window.__viewer.setShapeSnap(false));
      const off2 = await strokes([Array.from({length: 20}, (_, k) => [cx - 100 + k * 10, cy + 340])]);
      assert.notEqual(off2.pressure, 'even', '「図形に直す」を切ると直さない');
      await pg.evaluate(() => window.__viewer.setShapeSnap(true));
      // iPad で出さないもの・直したもの（v0.32.4）：設定のスマホ・クイズのタブ、パソコンでしか動かない項目、版、シール帳のつまみ
      const {version} = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      await pg.setViewportSize({width: 1180, height: 820});
      await pg.evaluate(() => (location.hash = '#/settings?tab=about'));
      await pg.waitForSelector('#st-about');
      const pad = await pg.evaluate(() => {
        const seen = (q) => [...document.querySelectorAll(q)].some((el) => el.getClientRects().length > 0);
        return {
          tabs: [...document.querySelectorAll('.settings__tab')].map((b) => b.textContent.trim()),
          version: document.querySelector('#st-about p')?.textContent ?? '',
          openData: seen('[data-action="open-data-dir"]')
        };
      });
      assert.deepEqual(pad.tabs, ['基本', '授業と資料', 'データ', '情報'], 'iPad の設定のタブ');
      assert.ok(pad.version.includes(version), `iPad の版：${pad.version}`);
      assert.equal(pad.openData, false, '「データの場所を開く」は出さない');
      // App Store の版（v0.46.2）：試験中（α 版）の表示と、ショップの有料の品（円の値段）を出さない
      assert.doesNotMatch(await pg.textContent('#st-about'), /α 版|試験中/);
      await pg.evaluate(() => (location.hash = '#/fudebako?tab=shop'));
      await pg.waitForSelector('.shop', {timeout: 10000});
      const shop = await pg.evaluate(() => ({
        paidTab: !!document.querySelector('.shop-shelf'),
        text: document.querySelector('.shop')?.textContent ?? '',
        cards: document.querySelectorAll('.shop-grid > *').length
      }));
      assert.equal(shop.paidTab, false, '有料の棚のタブを出さない');
      assert.doesNotMatch(shop.text, /有料|発売前|円|デモ/);
      assert.ok(shop.cards > 0, 'ポイントで交換する品は出る');
      await pg.evaluate(() => (location.hash = '#/settings?tab=about'));
      await pg.waitForSelector('#st-about');
      await pg.evaluate(() => (location.hash = '#/settings?tab=data'));
      await pg.waitForSelector('#st-data');
      assert.equal(
        await pg.evaluate(
          () => [...document.querySelectorAll('[data-pc-only]')].filter((el) => el.getClientRects().length).length
        ),
        0,
        'パソコンでしか動かないものは出さない'
      );
      await pg.evaluate((id) => (location.hash = `#/viewer/${id}`), barNote);
      await pg.waitForSelector('.corner--seal .corner__tab');
      await pg.waitForTimeout(800);
      const tab = await pg.evaluate(() => {
        const b = document.querySelector('.corner--seal .corner__tab');
        return {h: b.getBoundingClientRect().height, caption: !!document.querySelector('.viewer-bar__caption')};
      });
      assert.ok(tab.h > 70, `シール帳のつまみに 4 文字が 1 列に入る（高さ ${tab.h}px）`);
      assert.equal(tab.caption, false, 'ノートの名前の札は出さない（ペンの太さに重なっていた）');
      await pg.setViewportSize({width: 1280, height: 800});
      await pg.evaluate((h) => (location.hash = h), `#/course/${ui.courseId}`);
      await pg.waitForTimeout(1500);
      // iPad でノートを消せる（v0.30.3。前は「パソコンのゴミ箱へ」ができず失敗した）。フォルダを読み直しても戻らない
      const gone = await pg.evaluate(
        async ({course, id}) => {
          const d = window.daigaku;
          const removed = await d['material.remove']({materialId: id});
          await d['folder.scan']({courseId: course});
          const st = await d['state.get']();
          const left = Object.values(st.materials ?? {})
            .flat()
            .filter((x) => x.source === 'note' && x.status === 'ok').length;
          return {removed, left};
        },
        {course: note.course, id: note.r.materialId}
      );
      assert.deepEqual(gone, {removed: {ok: true}, left: 4}, `iPad でノートを消せる：${JSON.stringify(gone)}`);
      // 資料を消したあと「元に戻す」で戻せる（v0.42.4）。フォルダを読み直しても 2 つにならない
      const undo = await pg.evaluate(async () => {
        const d = window.daigaku;
        const okOf = async () =>
          Object.values((await d['state.get']()).materials ?? {})
            .flat()
            .filter((x) => x.source !== 'note' && x.status === 'ok');
        const before = await okOf();
        const m = before[0];
        if (!m) return {none: true};
        const removed = await d['material.remove']({materialId: m.id});
        const hidden = !(await okOf()).some((x) => x.id === m.id);
        const restored = await d['material.restore']({materialId: m.id, was: removed.was});
        const again = await d['material.restore']({materialId: m.id, was: 'ok'});
        await d['folder.scan']({courseId: m.course_id});
        const after = await okOf();
        return {
          removed,
          hidden,
          restored,
          again: !!again?.error,
          same: after.length === before.length,
          back: after.some((x) => x.id === m.id)
        };
      });
      assert.deepEqual(
        undo,
        {removed: {ok: true, was: 'ok'}, hidden: true, restored: {ok: true}, again: true, same: true, back: true},
        `資料を消して戻せる：${JSON.stringify(undo)}`
      );
      // ドライブへ送る（バックアップ）：データベース・資料・目録を暗号化して置く
      const pushed = await pg.evaluate(async () => window.daigaku['cloud.push']());
      assert.ok(!pushed?.error, pushed?.error);
      const names = [...files.values()].map((f) => f.name);
      for (const name of ['keyring', 'manifest', 'db']) assert.ok(names.includes(name), name);
      assert.ok(
        names.some((name) => name.startsWith('f-')),
        '資料'
      );
      // 別の iPad：同じメールアドレスと合言葉でログインして読み込むと、同じ PDF が開ける
      const ctx2 = await browser.newContext({viewport: {width: 1180, height: 820}, hasTouch: true});
      await ctx2.addInitScript(capacitorStub);
      const pg2 = await ctx2.newPage();
      pg2.on('pageerror', (e) => errors.push(e.message));
      await routeSync(pg2, files, account);
      await pg2.goto(`http://127.0.0.1:${srv.address().port}/`);
      await pg2.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      const bad = await pg2.evaluate(() =>
        window.daigaku['cloud.link']({email: 't@example.com', passphrase: 'ちがうあいことばです'})
      );
      assert.match(bad.error ?? '', /違います/);
      const link2 = await pg2.evaluate(() =>
        window.daigaku['cloud.link']({email: 'T@example.com', passphrase: 'はじめてのあいことば'})
      );
      assert.equal(link2.hasData, true, JSON.stringify(link2));
      const pull2 = await pg2.evaluate(() => window.daigaku['cloud.pull']());
      assert.ok(!pull2?.error, pull2?.error);
      await pg2.reload();
      await pg2.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      const restored = await pg2.evaluate(
        async (id) => (await window.daigaku['pdf.open']({materialId: id})).bytes?.length ?? 0,
        made.id
      );
      assert.equal(restored, pdf.length);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      srv.close();
    }
  }
);

// ---- AI ペン（v0.39.0）：同じ ipad/www を組み立てるので、ほかのファイルと並べて走らせないようこのファイルに置く ----
/** Capacitor の代わり：ファイルとキーチェーン（SecretStore）はメモリ。ほかは何もしない */
function aiCapacitorStub() {
  const mem = {};
  const keys = {};
  const none = () => Promise.resolve({remove() {}});
  window.Capacitor = {
    isNativePlatform: () => true,
    Plugins: {
      LiveInk: {
        confirm: async () => ({shown: true}),
        done: async () => {},
        scribble: async () => {},
        addListener: none
      },
      App: {addListener: none},
      Browser: {addListener: none, close: async () => {}, open: async () => {}},
      // iOS の通知（@capacitor/local-notifications の代わり）：預けた知らせを覚える。はじめは「聞く」
      LocalNotifications: (() => {
        let perm = 'prompt';
        const pending = new Map();
        window.__notif = () => [...pending.values()];
        return {
          checkPermissions: async () => ({display: perm}),
          requestPermissions: async () => (
            (window.__asked = (window.__asked ?? 0) + 1),
            (perm = 'granted'),
            {display: perm}
          ),
          getPending: async () => ({notifications: [...pending.values()]}),
          cancel: async ({notifications}) => notifications.forEach((n) => pending.delete(n.id)),
          schedule: async ({notifications}) => notifications.forEach((n) => pending.set(n.id, n)),
          addListener: none
        };
      })(),
      SecretStore: {
        get: async ({key}) => ({value: key in keys ? keys[key] : null}),
        set: async ({key, value}) => {
          keys[key] = value;
          window.__keychain = Object.keys(keys);
        },
        remove: async ({key}) => {
          delete keys[key];
        }
      },
      Filesystem: {
        readdir: async ({path: p}) => {
          const names = Object.keys(mem)
            .filter((k) => k.startsWith(`${p}/`))
            .map((k) => k.slice(p.length + 1));
          if (!names.length) throw new Error('なし');
          return {files: names.map((name) => ({name}))};
        },
        readFile: async ({path: p}) => {
          if (!(p in mem)) throw new Error('なし');
          return {data: mem[p]};
        },
        writeFile: async ({path: p, data}) => {
          mem[p] = data;
          return {};
        },
        stat: async ({path: p}) => {
          if (!(p in mem)) throw new Error('なし');
          return {type: 'file'};
        },
        rename: async ({from, to}) => {
          mem[to] = mem[from];
          delete mem[from];
        },
        deleteFile: async ({path: p}) => {
          delete mem[p];
        },
        rmdir: async () => {}
      }
    }
  };
}

const ANSWER =
  '**光合成**は葉緑体で行われます（p.1）。\n- 光のエネルギーで糖を作ります\n［一般］身近な例は植物の葉です';

/** Claude の API の代わり。届いた頼みを seen に残す。答えはストリーム（SSE）で、ウェブ検索 → 答えの順 */
async function routeClaude(pg, seen) {
  const h = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*'
  };
  await pg.route('https://api.anthropic.com/**', async (r) => {
    const req = r.request();
    const u = new URL(req.url());
    if (req.method() === 'OPTIONS') return r.fulfill({status: 204, headers: h});
    if (u.pathname.startsWith('/v1/models/'))
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: h,
        body: JSON.stringify({
          type: 'model',
          id: u.pathname.split('/').pop(),
          display_name: 'x',
          created_at: '2026-01-01T00:00:00Z'
        })
      });
    if (u.pathname === '/v1/messages') {
      seen.push({headers: req.headers(), body: JSON.parse(req.postData() || '{}'), query: u.search});
      const ev = (t, d) => `event: ${t}\ndata: ${JSON.stringify({type: t, ...d})}\n\n`;
      const body = [
        ev('message_start', {
          message: {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'claude-opus-5-5',
            content: [],
            stop_reason: null,
            usage: {input_tokens: 1200, output_tokens: 0}
          }
        }),
        ev('content_block_start', {
          index: 0,
          content_block: {type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: {}}
        }),
        ev('content_block_delta', {index: 0, delta: {type: 'input_json_delta', partial_json: '{"query":"光合成"}'}}),
        ev('content_block_stop', {index: 0}),
        ev('content_block_start', {
          index: 1,
          content_block: {
            type: 'web_search_tool_result',
            tool_use_id: 'srvtoolu_1',
            content: [
              {
                type: 'web_search_result',
                url: 'https://example.org/photosynthesis',
                title: '光合成のしくみ',
                encrypted_content: 'x',
                page_age: null
              }
            ]
          }
        }),
        ev('content_block_stop', {index: 1}),
        ev('content_block_start', {index: 2, content_block: {type: 'text', text: ''}}),
        ev('content_block_delta', {index: 2, delta: {type: 'text_delta', text: ANSWER}}),
        ev('content_block_stop', {index: 2}),
        ev('message_delta', {
          delta: {stop_reason: 'end_turn'},
          usage: {output_tokens: 80, server_tool_use: {web_search_requests: 1}}
        }),
        ev('message_stop', {})
      ].join('');
      return r.fulfill({status: 200, headers: {...h, 'content-type': 'text/event-stream'}, body});
    }
    return r.fulfill({status: 404, headers: h, body: '{}'});
  });
}

test(
  'AI ペン：囲んだ資料の文字について Palette AI に聞くと、資料を優先した答えと出典がパネルに出る（iPad のアプリ）',
  {skip: !chromium && 'Playwright がない', timeout: 240000},
  async () => {
    const built = spawnSync(process.execPath, ['ipad/build-www.mjs'], {cwd: ROOT, encoding: 'utf8'});
    assert.equal(built.status, 0, built.stderr);
    const www = path.join(ROOT, 'ipad', 'www');
    const TYPES = {
      '.js': 'text/javascript',
      '.mjs': 'text/javascript',
      '.css': 'text/css',
      '.html': 'text/html',
      '.json': 'application/json',
      '.wasm': 'application/wasm',
      '.svg': 'image/svg+xml',
      '.png': 'image/png'
    };
    const srv = http
      .createServer((q, r) => {
        let u = decodeURIComponent(q.url.split('?')[0]);
        if (u === '/') u = '/index.html';
        const p = path.join(www, u);
        if (!p.startsWith(www)) return r.writeHead(404).end();
        fs.readFile(p, (e, b) => {
          if (e) return r.writeHead(404).end();
          r.setHeader('content-type', TYPES[path.extname(p)] ?? 'application/octet-stream');
          r.end(b);
        });
      })
      .listen(0);
    const browser = await chromium.launch(process.env.PW_CHROMIUM ? {executablePath: process.env.PW_CHROMIUM} : {});
    try {
      const ctx = await browser.newContext({viewport: {width: 1180, height: 820}});
      await ctx.addInitScript(aiCapacitorStub);
      const pg = await ctx.newPage();
      const errors = [];
      pg.on('pageerror', (e) => errors.push(e.message));
      const seen = [];
      await routeClaude(pg, seen);
      await pg.goto(`http://127.0.0.1:${srv.address().port}/`);
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      // 資料：上のほうに英語の 1 行
      const {PDFDocument, StandardFonts} = require('pdf-lib');
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const page = doc.addPage([595, 842]);
      page.drawText('Photosynthesis happens in chloroplasts', {x: 56, y: 760, size: 24, font});
      page.drawText('Unrelated footer line', {x: 56, y: 100, size: 12, font});
      const pdf = Buffer.from(await doc.save());
      const id = await pg.evaluate(async (b64) => {
        const d = window.daigaku;
        await d['term.save']({
          term: {label: '秋学期', year: 2026, start_date: '2026-10-01', end_date: '2027-03-31', rounds: 15}
        });
        const f = await d['folder.create']({name: '生物学', scope: 'always', mode: 'new'});
        const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        await d['material.uploadData']({courseId: f.courseId, files: [{name: 'bio.pdf', data}]});
        const st = await d['state.get']();
        return Object.values(st.materials ?? {}).flat()[0]?.id;
      }, pdf.toString('base64'));
      assert.ok(id);
      // API キーを入れる（同意して）。キーはキーチェーンに置く
      const key = await pg.evaluate(() =>
        window.daigaku['quiz.setKey']({apiKey: `sk-ant-${'t'.repeat(40)}`, consent: true})
      );
      assert.equal(key.ok, true, JSON.stringify(key));
      assert.deepEqual(await pg.evaluate(() => window.__keychain), ['ai:anthropic']);
      // 資料を開いて AI ペンを持つ
      await pg.evaluate((m) => (location.hash = `#/viewer/${m}`), id);
      await pg.waitForSelector('.pdf-page[data-page="1"] canvas.pdf-page__canvas', {timeout: 60000});
      await pg.waitForFunction(() => document.querySelector('.pdf-page__text span'), null, {timeout: 30000});
      await pg.click('[data-tool="ai"]');
      assert.equal(await pg.getAttribute('[data-tool="ai"]', 'aria-pressed'), 'true');
      // 1 行目を楕円で囲む（PDF の y = 760〜784 → ページの上から 58〜82。x = 56〜480 ほど）
      const box = await pg.locator('.pdf-page[data-page="1"]').boundingBox();
      const s = box.width / 595;
      const cx = box.x + 270 * s,
        cy = box.y + 72 * s,
        rx = 250 * s,
        ry = 28 * s;
      await pg.mouse.move(cx + rx, cy);
      await pg.mouse.down();
      for (let i = 1; i <= 36; i++) {
        const a = (i / 36) * 2 * Math.PI;
        await pg.mouse.move(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
      }
      await pg.mouse.up();
      await pg.waitForSelector('.ai-panel', {timeout: 10000});
      assert.equal(await pg.getAttribute('.ai-mark', 'data-kind'), 'circle');
      const quote = await pg.textContent('.ai-panel__quote');
      assert.match(quote, /Photosynthesis/);
      assert.doesNotMatch(quote, /footer/); // 囲んでいない所は入らない
      // 大まかな楕円を、1 行目の字にぴったり合わせた（v0.45.3。shared/ai-snap.js）
      assert.match(await pg.textContent('.ai-panel__fit'), /ぴったり合わせました/);
      // 「説明して」
      await pg.click('[data-ai-quick="explain"]');
      await pg.waitForSelector('.ai-turn__a strong', {timeout: 30000});
      // 届いた頼み：囲んだ文字・ページの本文・絵・ウェブ検索の道具。キーはブラウザから直接（iPad のアプリ）
      assert.equal(seen.length, 1);
      const {headers, body} = seen[0];
      assert.equal(headers['x-api-key'], `sk-ant-${'t'.repeat(40)}`);
      assert.equal(headers['anthropic-dangerous-direct-browser-access'], 'true');
      assert.match(headers['anthropic-beta'] ?? '', /server-side-fallback/);
      const [img, txt] = body.messages[0].content;
      assert.equal(img.type, 'image');
      assert.equal(img.source.media_type, 'image/jpeg');
      assert.match(txt.text, /Photosynthesis happens in chloroplasts/);
      assert.match(txt.text, /Unrelated footer line/); // ページの本文（根拠）も送る
      assert.match(txt.text, /ここを説明して/);
      assert.equal(body.tools?.[0]?.type, 'web_search_20260318');
      assert.match(body.system[0].text, /資料/);
      // 答えの見た目
      const ans = await pg.evaluate(() => {
        const a = document.querySelector('.ai-turn__a');
        return {
          bold: a.querySelector('strong')?.textContent,
          page: a.querySelector('[data-ai-page]')?.dataset.aiPage,
          li: a.querySelectorAll('ul li').length,
          general: a.querySelector('.ai-badge')?.textContent,
          web: a.querySelector('.ai-turn__web a')?.getAttribute('href')
        };
      });
      assert.deepEqual(ans, {
        bold: '光合成',
        page: '1',
        li: 2, // 箇条書き 1 つと、出典 1 つ
        general: '一般',
        web: 'https://example.org/photosynthesis'
      });
      // 費用は AI ペンとして残る
      const usage = await pg.evaluate(() => window.daigaku['state.get']().then((s) => s.quiz));
      assert.ok(usage, 'AI の設定がある');
      // 閉じると囲みの印も消える
      await pg.click('[data-ai="close"]');
      assert.equal(await pg.locator('.ai-panel, .ai-mark').count(), 0);
      // パソコンのマウス：選択の道具のまま長押し（0.4 秒）してから動かすと囲める。「chloroplasts」の右半分だけを小さく囲む
      await pg.click('[data-tool="select"]');
      const wx = box.x + 430 * s,
        wy = box.y + 72 * s;
      await pg.mouse.move(wx + 30 * s, wy);
      await pg.mouse.down();
      await pg.waitForTimeout(650);
      for (let i = 1; i <= 24; i++) {
        const a = (i / 24) * 2 * Math.PI;
        await pg.mouse.move(wx + 30 * s * Math.cos(a), wy + 14 * s * Math.sin(a));
      }
      await pg.mouse.up();
      await pg.waitForSelector('.ai-panel', {timeout: 10000});
      // 単語の一部を囲んでも、単語ごとに合わせる
      assert.match(await pg.textContent('.ai-panel__quote'), /「chloroplasts」/);
      await pg.waitForTimeout(500);
      // 「囲んだとおりに戻す」：囲んだ所の字だけ（単語の一部）になる。もう一度押すと合わせ直す
      await pg.click('[data-ai="fit"]');
      assert.match(await pg.textContent('.ai-panel__fit'), /囲んだとおり/);
      assert.doesNotMatch(await pg.textContent('.ai-panel__quote'), /「chloroplasts」/);
      await pg.click('[data-ai="fit"]');
      assert.match(await pg.textContent('.ai-panel__quote'), /「chloroplasts」/);
      await pg.click('[data-ai="close"]');
      // 長押しせずになぞるのは、ふつうの範囲選択（囲まない）
      await pg.mouse.move(box.x + 300 * s, box.y + 300 * s);
      await pg.mouse.down();
      await pg.mouse.move(box.x + 360 * s, box.y + 360 * s, {steps: 5});
      await pg.mouse.up();
      assert.equal(await pg.locator('.ai-panel, .ai-mark').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      srv.close();
    }
  }
);

test(
  '締め切り・出席：iPad で課題を足すと、前の日の夜と当日の朝の知らせを iOS に預ける。済みにすると取り消す。時間割に置いた授業は、終わるころに出席を聞く（iPad のアプリ）',
  {skip: !chromium && 'Playwright がない', timeout: 240000},
  async () => {
    const built = spawnSync(process.execPath, ['ipad/build-www.mjs'], {cwd: ROOT, encoding: 'utf8'});
    assert.equal(built.status, 0, built.stderr);
    const www = path.join(ROOT, 'ipad', 'www');
    const TYPES = {'.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html'};
    const srv = http
      .createServer((q, r) => {
        let u = decodeURIComponent(q.url.split('?')[0]);
        if (u === '/') u = '/index.html';
        const p = path.join(www, u);
        if (!p.startsWith(www)) return r.writeHead(404).end();
        fs.readFile(p, (e, b) => {
          if (e) return r.writeHead(404).end();
          r.setHeader('content-type', TYPES[path.extname(p)] ?? 'application/octet-stream');
          r.end(b);
        });
      })
      .listen(0);
    const browser = await chromium.launch(process.env.PW_CHROMIUM ? {executablePath: process.env.PW_CHROMIUM} : {});
    try {
      const ctx = await browser.newContext({viewport: {width: 1180, height: 820}});
      await ctx.addInitScript(aiCapacitorStub);
      const pg = await ctx.newPage();
      const errors = [];
      pg.on('pageerror', (e) => errors.push(e.message));
      await pg.goto(`http://127.0.0.1:${srv.address().port}/`);
      await pg.waitForFunction(() => !!window.daigaku, null, {timeout: 60000});
      await pg.evaluate(async () => {
        const d = window.daigaku;
        await d['folder.create']({name: '統計学', scope: 'always', mode: 'new'});
        location.hash = '#/';
      });
      // 5 日後の締め切りを、画面の窓から足す
      const due = new Date(Date.now() + 9 * 3600_000 + 5 * 86400_000).toISOString().slice(0, 10);
      await pg.waitForSelector('.tasks [data-task-act="add"]', {timeout: 30000});
      await pg.click('.tasks [data-task-act="add"]');
      await pg.waitForSelector('.task-dialog');
      await pg.fill('.task-dialog [name="title"]', '統計の課題');
      await pg.selectOption('.task-dialog [name="course_id"]', {label: '統計学'});
      await pg.fill('.task-dialog [name="due"]', due);
      await pg.fill('.task-dialog [name="due_time"]', '12:30');
      await pg.click('.task-dialog .btn--primary');
      await pg.waitForSelector('.tasks .task[data-task-id]', {timeout: 30000});
      assert.match(await pg.textContent('.tasks .task'), /統計の課題.*統計学/s);
      // 知らせ：はじめて預けるときに許可を聞き、夜と朝の 2 つを預ける
      await pg.waitForFunction(() => window.__notif().length === 2, null, {timeout: 10000});
      const notif = await pg.evaluate(() => window.__notif().map((n) => [n.title, n.body, n.extra.kind]));
      assert.deepEqual(notif, [
        ['締め切りは明日 12:30', '統計の課題（統計学）', 'task'],
        ['締め切りは今日 12:30', '統計の課題（統計学）', 'task']
      ]);
      assert.equal(await pg.evaluate(() => window.__asked), 1);
      // 済みにすると取り消す
      await pg.click('.tasks .task__check');
      await pg.waitForFunction(() => window.__notif().length === 0, null, {timeout: 10000});
      // 時間割と出席（SPEC §8.8）：時間割で曜日・時限を決めると、授業が終わるころの「出席を付けますか」を預ける
      const {classDates} = await import('../../src/shared/attendance.js');
      const jst = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
      // 2 日あと（土日なら次の月曜）。日曜は置けず、土曜の列は土曜の授業があるときだけ出るので、空いたマスがない
      let ahead = 2;
      while ([0, 6].includes(new Date(`${jst(Date.now() + ahead * 86400_000)}T00:00:00Z`).getUTCDay())) ahead++;
      const day = jst(Date.now() + ahead * 86400_000);
      const weekday = '日月火水木金土'[new Date(`${day}T00:00:00Z`).getUTCDay()];
      const term = {
        label: '後期',
        year: Number(day.slice(0, 4)),
        start: jst(Date.now() - 30 * 86400_000),
        end: jst(Date.now() + 60 * 86400_000),
        rounds: 15,
        periods: {1: '09:00'}
      };
      const held = classDates(
        {weekday, period: 1},
        {start_date: term.start, end_date: term.end, rounds: 15, periods_json: JSON.stringify(term.periods)}
      ).includes(day);
      await pg.evaluate(async (term) => {
        const r = await window.daigaku['term.save']({term});
        if (!r.ok) throw new Error(r.error);
        location.hash = '#/timetable';
      }, term);
      await pg.waitForSelector('.tt-chip', {timeout: 30000});
      await pg.click(`[data-tt-place="${weekday}:1"]`); // 空いているマスを押して、置く授業を選ぶ
      await pg.waitForSelector('dialog.tt-place[open]');
      await pg.click('.tt-place__item');
      await pg.waitForSelector('.tt-class', {timeout: 30000});
      if (held) {
        await pg.waitForFunction(() => window.__notif().length === 1, null, {timeout: 10000});
        const att = await pg.evaluate(() => window.__notif().map((n) => [n.title, n.extra.kind, n.schedule.at]));
        assert.deepEqual(
          att.map((n) => n.slice(0, 2)),
          [['統計学 の出席を付けますか', 'attendance']]
        );
        assert.equal(new Date(att[0][2]).getTime(), Date.parse(`${day}T10:30:00+09:00`));
      }
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      srv.close();
    }
  }
);
