// 画面の通しテスト（SPEC §14.7）：Electron を本当に起動し、ホーム → フォルダ → PDF の編集画面 → 設定 → 開き直しても残る、を確かめる。
// 画面（DISPLAY か xvfb）が要る。CI は xvfb-run で動かす。Electron の実行ファイルがなければ飛ばす
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
let electronPath = null;
try {
  electronPath = require('electron');
} catch {
  /* Electron が入っていない（npm ci の前） */
}
const canRun = !!electronPath && existsSync(electronPath) && (process.env.DISPLAY || process.platform !== 'linux');

/** 小さな PDF（pdf-lib） */
async function samplePdf() {
  const {PDFDocument, StandardFonts} = require('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= 2; p++) doc.addPage([595, 842]).drawText(`Sample p.${p}`, {x: 56, y: 780, size: 20, font});
  return Buffer.from(await doc.save()).toString('base64');
}

async function launch(home) {
  const {_electron} = require('playwright');
  const app = await _electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
    cwd: ROOT,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: `${home}/.config`,
      XDG_DESKTOP_DIR: `${home}/Desktop`,
      LANG: 'ja_JP.UTF-8'
    },
    timeout: 90000
  });
  const win = await app.firstWindow({timeout: 90000});
  const errors = [];
  win.on('pageerror', (e) => errors.push(String(e)));
  await win.waitForFunction(() => document.getElementById('view')?.children.length > 0, null, {timeout: 60000});
  return {app, win, errors};
}

test(
  '画面の通し：起動 → フォルダ → PDF → 設定 → 開き直しても残る',
  {skip: !canRun && '画面か Electron がない', timeout: 240000},
  async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'dn-e2e-'));
    const pdf = await samplePdf();
    let {app, win, errors} = await launch(home);
    try {
      // 初回はセットアップ。飛ばしてホームへ
      assert.match(
        await win.evaluate(() => document.querySelector('#view h2')?.textContent ?? ''),
        /あなた|セットアップ|1\./
      );
      await win.evaluate(() => window.daigaku['settings.update']({patch: {skipSetup: true}}));
      // 自分のフォルダを作り、PDF を入れる（IPC で用意し、画面で確かめる）
      const ids = await win.evaluate(async (pdf) => {
        const d = window.daigaku;
        const r = await d['folder.create']({name: '管理会計', scope: 'term', mode: 'new'});
        const bin = Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0));
        const up = await d['material.uploadData']({
          courseId: r.courseId,
          files: [{name: '第3回 原価企画.pdf', data: bin}]
        });
        const st = await d['state.get']();
        return {
          course: r.courseId ?? r.error,
          up: up?.error ?? 'ok',
          material: st.materials[r.courseId]?.[0]?.id,
          today: st.today
        };
      }, pdf);
      assert.equal(ids.up, 'ok');
      assert.match(ids.today, /^\d{4}-\d{2}-\d{2}$/, 'main が今日（JST）を渡す');
      await win.evaluate(() => {
        location.hash = '#/';
        location.reload();
      });
      await win.waitForFunction(() => document.querySelector('.folder, [data-action="open-course"]'), null, {
        timeout: 30000
      });
      assert.ok((await win.evaluate(() => document.body.textContent)).includes('管理会計'), 'ホームにフォルダが出る');
      assert.equal(
        await win.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        true,
        '横スクロールが出ない'
      );
      // フォルダの付箋：長押しで持ち上げて、そのまま動かすと並べ替え（✓ で覚える）。動かさずに離すと付箋のメニュー
      await win.evaluate(async (id) => {
        for (const name of ['あ回', 'い回']) await window.daigaku['folder.addSub']({courseId: id, name});
        location.hash = `#/course/${id}`;
        location.reload(); // IPC で足した付箋を読み直す
      }, ids.course);
      await win.waitForFunction(
        () => document.querySelectorAll('.round-notes--folder > .round-note').length >= 3,
        null,
        {
          timeout: 30000
        }
      );
      const notes = () =>
        win.evaluate(() =>
          [...document.querySelectorAll('.round-notes--folder > .round-note')].map((n) => n.dataset.sortKey)
        );
      const before = await notes();
      // 付箋の何もない所（ボタン・ファイルの外）：付箋の右下の端
      const spot = async (i) =>
        win.evaluate((i) => {
          const r = document.querySelectorAll('.round-notes--folder > .round-note')[i].getBoundingClientRect();
          return {x: r.right - 6, y: r.bottom - 6, cx: r.left + r.width / 2, cy: r.top + r.height / 2};
        }, i);
      // 動かさずに離す → メニュー
      const a = await spot(1);
      await win.mouse.move(a.x, a.y);
      await win.mouse.down();
      await win.waitForTimeout(700);
      await win.mouse.up();
      await win.waitForSelector('.card-menu [data-card-menu="color"]', {timeout: 5000});
      assert.equal(
        await win.evaluate(() => document.body.classList.contains('reordering')),
        false,
        '並べ替えにはならない'
      );
      await win.keyboard.press('Escape');
      // 持ち上げて隣の付箋の上へ動かす → 並べ替え
      const b = await spot(2);
      await win.mouse.move(a.x, a.y);
      await win.mouse.down();
      await win.waitForTimeout(700);
      assert.equal(
        await win.evaluate(() => document.body.classList.contains('reordering')),
        true,
        '長押しで並べ替えになる'
      );
      await win.mouse.move((a.x + b.cx) / 2, (a.y + b.cy) / 2, {steps: 5});
      await win.mouse.move(b.cx, b.cy, {steps: 10});
      await win.waitForTimeout(400);
      await win.mouse.up();
      const moved = await notes();
      assert.deepEqual(moved, [before[0], before[2], before[1], ...before.slice(3)], '持ち上げた付箋が入れ替わる');
      await win.click('.reorder-done');
      await win.waitForFunction(() => !document.body.classList.contains('reordering'));
      const saved = await win.evaluate(
        async (id) => (await window.daigaku['state.get']()).settings.order[`course:${id}`],
        ids.course
      );
      assert.deepEqual(saved, moved, '並びを覚える');
      // PDF の編集画面：pdf.js が描く
      await win.evaluate((id) => (location.hash = `#/viewer/${id}`), ids.material);
      await win.waitForSelector('canvas', {timeout: 60000});
      await win.waitForFunction(() => [...document.querySelectorAll('canvas')].some((c) => c.width > 300), null, {
        timeout: 60000
      });
      // 文字の層（選択・コピー・読み上げ）：PDF の文字が透明な文字として重なる（v0.12.2 まで名前の重なりで描かれなかった）
      await win.waitForFunction(
        () => document.querySelector('.pdf-page__text')?.textContent.includes('Sample p.1'),
        null,
        {timeout: 30000}
      );
      // ペン（Surface など）で書く：書いている途中の線は、窓に重ねた低遅延のキャンバスに描き、ページの下書きは隠す。
      // 書き終えて線を描いたら、キャンバスの線は消す（v0.38.0）
      await win.keyboard.press('Control+1'); // 筆箱の 1 本目
      assert.equal(await win.evaluate(() => document.querySelector('.viewer-pages')?.dataset.tool), 'ink');
      const pen = await win.evaluate(async () => {
        const el = document.querySelector('.pdf-page');
        const r = el.getBoundingClientRect();
        const before = document.querySelectorAll('.pdf-page__ink path').length;
        const ev = (type, i, buttons) =>
          el.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 11,
              pointerType: 'pen',
              isPrimary: true,
              buttons,
              button: type === 'pointerdown' || type === 'pointerup' ? 0 : -1,
              pressure: buttons ? 0.6 : 0,
              clientX: r.left + 80 + i * 10,
              clientY: r.top + 150 + (i % 2) * 6
            })
          );
        ev('pointerdown', 0, 1);
        const canvas = document.querySelectorAll('canvas.live-ink').length;
        const hidden = document.querySelector('.ink-draft')?.style.visibility;
        for (let i = 1; i <= 6; i++) ev('pointermove', i, 1);
        ev('pointerup', 6, 0);
        await new Promise((ok) => setTimeout(ok, 300));
        return {
          canvas,
          hidden,
          drawn: document.querySelectorAll('.pdf-page__ink path').length > before,
          draft: document.querySelectorAll('.ink-draft').length
        };
      });
      assert.deepEqual(
        pen,
        {canvas: 2, hidden: 'hidden', drawn: true, draft: 0},
        'ペンの途中の線は低遅延のキャンバスに'
      );
      await win.keyboard.press('Control+Z'); // 書いた線は戻す（このあとの確かめに入れない）
      await win.keyboard.press('Escape');
      // 複数選択とコピー・貼り付け（v0.27.13）：文字入れを 2 つ作り、囲んで選ぶ → コピー → 貼る（ずらして 2 つ増える）
      // → 取り消し（1 手で 2 つ消える）→ Shift＋クリックで 1 つ外す → 切り取り → 貼る
      const texts = () =>
        win.evaluate(() => [...document.querySelectorAll('.anno-text')].map((el) => el.textContent.trim()).sort());
      const picked = () => win.evaluate(() => document.querySelectorAll('.anno-text.is-selected').length);
      const pg = await win.evaluate(() => {
        const r = document.querySelector('.pdf-page').getBoundingClientRect();
        return {x: r.left, y: r.top};
      });
      for (const [dy, word] of [
        [300, 'Alpha'],
        [400, 'Beta']
      ]) {
        await win.keyboard.press('Control+T');
        await win.mouse.click(pg.x + 120, pg.y + dy);
        await win.keyboard.type(word);
        await win.keyboard.press('Escape');
      }
      await win.keyboard.press('Escape'); // 選択の道具へ
      assert.deepEqual(await texts(), ['Alpha', 'Beta']);
      await win.mouse.move(pg.x + 60, pg.y + 260);
      await win.mouse.down();
      await win.mouse.move(pg.x + 400, pg.y + 460, {steps: 8});
      await win.mouse.up();
      assert.equal(await picked(), 2, '四角で囲むと 2 つとも選ぶ');
      await win.keyboard.press('Control+C');
      await win.keyboard.press('Control+V');
      await win.waitForFunction(() => document.querySelectorAll('.anno-text').length === 4, null, {timeout: 5000});
      assert.deepEqual(await texts(), ['Alpha', 'Alpha', 'Beta', 'Beta'], '貼るとコピーが増える');
      assert.equal(await picked(), 2, '貼ったものが選ばれる');
      const shifted = await win.evaluate(() => {
        const tops = [...document.querySelectorAll('.anno-text')]
          .filter((el) => el.textContent.includes('Alpha'))
          .map((el) => el.getBoundingClientRect().top);
        return Math.abs(tops[0] - tops[1]);
      });
      assert.ok(shifted > 5, '元と重ならないようにずらして貼る');
      await win.keyboard.press('Control+Z');
      await win.waitForFunction(() => document.querySelectorAll('.anno-text').length === 2, null, {timeout: 5000});
      // ⌘A で全部 → Shift＋クリックで Beta を外す → 切り取り → 貼る
      await win.keyboard.press('Control+A');
      assert.equal(await picked(), 2, '⌘A で全部を選ぶ');
      // Beta の要素そのものを Shift＋クリック（見える所へ送り、動きが止まってから押す。座標で押すと、遅い CI では位置がずれることがある）
      const beta = win.locator('.anno-text', {hasText: 'Beta'});
      await beta.click({modifiers: ['Shift']});
      await win
        .waitForFunction(() => document.querySelectorAll('.anno-text.is-selected').length === 1, null, {timeout: 5000})
        .catch(() => {});
      assert.equal(
        await picked(),
        1,
        `Shift＋クリックで外す（${await win.evaluate(() => [...document.querySelectorAll('.anno-text')].map((el) => `${el.textContent.trim()}:${el.className}`).join(' / '))}）`
      );
      await win.keyboard.press('Control+X');
      await win.waitForFunction(() => document.querySelectorAll('.anno-text').length === 1, null, {timeout: 5000});
      assert.deepEqual(await texts(), ['Beta'], '切り取ると消える');
      await win.keyboard.press('Control+V');
      await win.waitForFunction(() => document.querySelectorAll('.anno-text').length === 2, null, {timeout: 5000});
      assert.deepEqual(await texts(), ['Alpha', 'Beta'], '切り取ったものを貼り戻せる');
      await win.keyboard.press('Escape');
      // 印刷の窓（v0.27.14）：⌘P でプレビュー付きの窓。A4 縦の 2 ページは、1 枚に 1 ページなら縦 2 面、2 ページなら横 1 面
      await win.keyboard.press('Control+P');
      await win.waitForSelector('.print-dialog[open]', {timeout: 30000});
      await win.waitForFunction(
        () => [...document.querySelectorAll('.print-dialog__sheet img')].every((i) => i.src && i.complete),
        null,
        {timeout: 30000}
      );
      const sum = () => win.evaluate(() => document.querySelector('.print-dialog__sum').textContent);
      assert.match(await sum(), /2 ページ → A4・縦 2 面/);
      await win.selectOption('.print-dialog select[name="nup"]', '2');
      assert.match(await sum(), /2 ページ → A4・横 1 面/);
      assert.equal(await win.evaluate(() => document.querySelectorAll('.print-dialog__sheet').length), 1);
      await win.fill('.print-dialog input[name="pages"]', '2');
      assert.match(await sum(), /1 ページ → A4・横 1 面/, 'ページを指定すると「指定」になる');
      await win.fill('.print-dialog input[name="pages"]', 'x');
      assert.equal(await win.evaluate(() => document.querySelector('[data-print="go"]').disabled), true);
      await win.click('[data-print="cancel"]');
      await win.waitForFunction(() => !document.querySelector('.print-dialog'));
      // 刷る窓口：プリンタのない所でも止まらずに答える（刷れた・刷れなかった）
      const printed = await win.evaluate(async () => {
        const c = Object.assign(document.createElement('canvas'), {width: 20, height: 20});
        const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return window.daigaku['print.run']({pages: [{num: 1, w: 595, h: 842, bytes}], paper: 'A4', nup: 1});
      });
      assert.ok(printed?.ok || printed?.error, JSON.stringify(printed));
      // 筆箱：画面の右の端から内側へなでると出るのは指だけ。ペンで右の端の近くから書いても出さない（v0.27.4）。
      // ペンを使った直後の指（書いている手）も出さない
      const swipe = (pointerType, {width = 1} = {}) =>
        win.evaluate(
          ({pointerType, width}) => {
            const w = document.documentElement.clientWidth;
            const y = Math.round(window.innerHeight / 4); // 右の上半分（筆箱）
            const fire = (type, x) =>
              (document.elementFromPoint(x, y) ?? document.body).dispatchEvent(
                new PointerEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  pointerId: 7,
                  pointerType,
                  clientX: x,
                  clientY: y,
                  width,
                  height: width,
                  isPrimary: true,
                  buttons: type === 'pointerup' ? 0 : 1
                })
              );
            fire('pointerdown', w - 10);
            for (let x = w - 20; x >= w - 80; x -= 10) fire('pointermove', x);
            fire('pointerup', w - 80);
            const side = document.querySelector('[data-corner="fude"]');
            return !!side && !side.classList.contains('is-tucked');
          },
          {pointerType, width}
        );
      const tuck = () => win.evaluate(() => document.querySelector('[data-corner="fude"]')?.classList.add('is-tucked'));
      assert.equal(await swipe('pen'), false, 'ペンで右の端から書いても筆箱は出ない');
      assert.equal(await swipe('touch'), false, 'ペンを使った直後の指（書いている手）でも出ない');
      await win.waitForTimeout(1600);
      assert.equal(await swipe('touch', {width: 120}), false, '手のひらほど大きい触れ方では出ない');
      assert.equal(await swipe('touch'), true, '指で右の端から内側へなでると出る');
      await tuck();
      // 設定：情報の節と版
      await win.evaluate(() => (location.hash = '#/settings?tab=about')); // 設定の「情報」タブ
      await win.waitForSelector('#st-about', {timeout: 30000});
      const about = await win.evaluate(() => document.querySelector('#st-about').textContent);
      assert.match(about, /α 版/);
      // 設定の「データ」タブ：バックアップ
      await win.evaluate(() => (location.hash = '#/settings?tab=data'));
      await win.waitForSelector('[data-backup="export"]', {timeout: 30000});
      // 同期（docs/SYNC.md §18）：ログインしていないので「ログイン・アカウントを作る…」
      await win.waitForFunction(
        () => /ログイン・アカウントを作る/.test(document.querySelector('[data-v="cloud"]')?.textContent ?? ''),
        null,
        {
          timeout: 30000
        }
      );
      // ログインの窓を開いている間に裏で画面が描き直されても、ログインのあと「同期」の欄が変わる
      await app.evaluate(({ipcMain}) => {
        const status = {ready: true, linked: true, email: 'e2e@example.com'};
        ipcMain.removeHandler('cloud.link');
        ipcMain.handle('cloud.link', () => ({status}));
      });
      await win.click('[data-v="cloud"] [data-cloud="link"]');
      await win.fill('dialog[open] input', 'e2e@example.com');
      await win.click('dialog[open] [value="ok"]');
      await win.waitForSelector('dialog[open] input[type="password"]');
      await win.evaluate(() => (document.querySelector('[data-v="cloud"]').dataset.old = '1'));
      await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('state.changed', {}));
      await win.waitForFunction(() => !document.querySelector('[data-v="cloud"]')?.dataset.old, null, {timeout: 10000});
      await win.fill('dialog[open] input[type="password"]', 'dummy-passphrase');
      await win.click('dialog[open] [value="ok"]');
      await win.waitForFunction(
        () => /e2e@example\.com で同期しています/.test(document.querySelector('[data-v="cloud"]')?.textContent ?? ''),
        null,
        {timeout: 10000}
      );
      // 裏で状態が変わって描き直しても、打っている欄のカーソルは動かず、日本語の変換中は欄を作り直さない
      await win.evaluate(() => (location.hash = '#/folder-new'));
      await win.waitForSelector('#fn-name');
      await win.fill('#fn-name', '原価計算ゼミ');
      await win.evaluate(() => document.getElementById('fn-name').setSelectionRange(2, 2));
      const changed = async () => {
        await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('state.changed', {}));
        await win.waitForTimeout(600);
      };
      await changed();
      assert.deepEqual(
        await win.evaluate(() => [document.activeElement?.id, document.getElementById('fn-name').selectionStart]),
        ['fn-name', 2],
        'カーソルの位置を保つ'
      );
      await win.evaluate(() => {
        const el = document.getElementById('fn-name');
        el.dataset.mark = '1';
        el.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}));
      });
      await changed();
      assert.equal(
        await win.evaluate(() => document.getElementById('fn-name').dataset.mark),
        '1',
        '変換中は作り直さない'
      );
      await win.evaluate(() =>
        document.getElementById('fn-name').dispatchEvent(new CompositionEvent('compositionend', {bubbles: true}))
      );
      await win.waitForFunction(() => document.getElementById('fn-name')?.dataset.mark !== '1', null, {timeout: 5000});
      assert.deepEqual(errors, [], '画面の例外なし');
    } finally {
      await app.close();
    }
    // 開き直しても残る
    ({app, win, errors} = await launch(home));
    try {
      await win.waitForFunction(() => document.body.textContent.includes('管理会計'), null, {timeout: 30000});
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
      rmSync(home, {recursive: true, force: true});
    }
  }
);

test(
  '締め切り：資料の本文から見つけた締め切りを足す・自分で足す・済みにする',
  {skip: !canRun && '画面か Electron がない', timeout: 240000},
  async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'dn-e2e-tasks-'));
    // 締め切りの書いてある資料（10 日後の 17 時）
    const due = new Date(Date.now() + 9 * 3600_000 + 10 * 86400_000); // 日本の時刻で 10 日後
    const md = `${due.getUTCMonth() + 1}/${due.getUTCDate()}`;
    const iso = due.toISOString().slice(0, 10);
    const {PDFDocument, StandardFonts} = require('pdf-lib');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    page.drawText('Report assignment: cost planning case study', {x: 56, y: 780, size: 16, font});
    page.drawText(`Deadline ${md} 17:00`, {x: 56, y: 750, size: 16, font});
    const pdf = Buffer.from(await doc.save()).toString('base64');
    const {app, win, errors} = await launch(home);
    try {
      await win.evaluate(async (pdf) => {
        const d = window.daigaku;
        await d['settings.update']({patch: {skipSetup: true}});
        const r = await d['folder.create']({name: '管理会計', scope: 'always', mode: 'new'});
        const bin = Uint8Array.from(atob(pdf), (c) => c.charCodeAt(0));
        await d['material.uploadData']({courseId: r.courseId, files: [{name: '第5回.pdf', data: bin}]});
        location.hash = '#/';
        location.reload();
      }, pdf);
      // ホームの「締め切り」：資料を読んで、見つけた締め切りを出す
      await win.waitForSelector('.tasks__found', {timeout: 60000});
      const found = await win.evaluate(() => document.querySelector('.task-suggest').textContent);
      assert.match(found, /第5回\.pdf p\.1/);
      assert.match(found, /Deadline/);
      await win.click('[data-task-act="adopt"]');
      await win.waitForSelector('.tasks .task[data-task-id]', {timeout: 30000});
      let tasks = await win.evaluate(() => window.daigaku['task.list']());
      assert.equal(tasks.length, 1);
      assert.deepEqual(
        [tasks[0].due, tasks[0].due_time, tasks[0].source, tasks[0].page],
        [iso, '17:00', 'material', 1]
      );
      assert.equal(await win.locator('.task-suggest').count(), 0, '足した候補は出さない');
      // 自分で足す（窓）
      await win.click('.tasks [data-task-act="add"]');
      await win.waitForSelector('.task-dialog');
      await win.fill('.task-dialog [name="title"]', '期末レポート');
      await win.fill('.task-dialog [name="due"]', iso);
      await win.selectOption('.task-dialog [name="kind"]', 'exam');
      await win.click('.task-dialog .btn--primary');
      await win.waitForFunction(() => document.querySelectorAll('.tasks .task').length === 2, null, {timeout: 30000});
      tasks = await win.evaluate(() => window.daigaku['task.list']());
      const mine = tasks.find((t) => t.title === '期末レポート');
      assert.deepEqual([mine.kind, mine.due, mine.source], ['exam', iso, 'manual']);
      // 名前がないと窓の中に言葉を出す
      await win.click('.tasks [data-task-act="add"]');
      await win.waitForSelector('.task-dialog');
      await win.fill('.task-dialog [name="title"]', ' ');
      await win.click('.task-dialog .btn--primary');
      await win.waitForSelector('.task-dialog__error:not([hidden])');
      // 締め切りの日をすぐ選ぶ：「明日」で明日の日付が入る（日本時間）
      await win.click('.task-dialog [data-due-quick="1"]');
      const tomorrow = new Date(Date.now() + 9 * 3600e3 + 86400e3).toISOString().slice(0, 10);
      assert.equal(await win.inputValue('.task-dialog [name="due"]'), tomorrow);
      await win.click('.task-dialog [data-cancel]');
      // 済みにする：「済み」に移る。すぐあとなら「元に戻す」で戻せる
      const doneOf = async () =>
        (await win.evaluate(() => window.daigaku['task.list']())).find((t) => t.id === mine.id).done_at;
      await win.click(`.task[data-task-id="${mine.id}"] .task__check`);
      await win.waitForSelector('.tasks__done', {timeout: 30000});
      assert.ok(await doneOf());
      await win.click('.toast__action');
      await win.waitForFunction(
        async (id) => !(await window.daigaku['task.list']()).find((t) => t.id === id).done_at,
        mine.id,
        {timeout: 30000}
      );
      await win.click(`.task[data-task-id="${mine.id}"] .task__check`);
      await win.waitForSelector('.tasks__done', {timeout: 30000});
      assert.ok(await doneOf());
      // 消す：消したあとの知らせの「元に戻す」で、中身と済ませた日を引き継いで戻る（済みの課題は畳んだ「済み」の中）
      await win.click('.tasks__done > summary');
      await win.click(`.task[data-task-id="${mine.id}"] .task__title`);
      await win.waitForSelector('.task-dialog');
      await win.click('.task-dialog [data-remove]');
      await win.click('dialog.confirm-dialog:not(.task-dialog)[open] [value="ok"]');
      // 課題の一覧が条件を満たすまで待つ（waitForFunction は async の関数の答えを待たないので、ここで回す）
      const listUntil = async (ok) => {
        for (let i = 0; i < 150; i++) {
          const list = await win.evaluate(() => window.daigaku['task.list']());
          if (ok(list)) return list;
          await new Promise((r) => setTimeout(r, 200));
        }
        throw new Error('課題の一覧が変わりませんでした');
      };
      await listUntil((list) => !list.some((t) => t.id === mine.id));
      await win.click('.toast:has-text("課題を消しました") .toast__action');
      const back = (await listUntil((list) => list.some((t) => t.title === '期末レポート'))).find(
        (t) => t.title === '期末レポート'
      );
      assert.deepEqual([back.kind, back.due, !!back.done_at], ['exam', iso, true]);
      // 授業の画面にも、その授業の課題を出す
      await win.evaluate(
        (cid) => (location.hash = `#/course/${cid}`),
        tasks.find((t) => t.source === 'material').course_id
      );
      await win.waitForSelector('.tasks [data-task-act="add"][data-course-id]', {timeout: 30000});
      assert.equal(
        await win.locator('.tasks .task').count(),
        1,
        'この授業（フォルダ）の課題だけ（授業を選ばずに足した課題は出さない）'
      );
      // さがす：Enter で探した言葉を覚え、欄を空にすると「最近さがした言葉」に出る。押すとその言葉でさがす
      await win.evaluate(() => (location.hash = '#/search'));
      await win.waitForSelector('#search-q', {timeout: 30000});
      await win.fill('#search-q', 'Deadline');
      await win.press('#search-q', 'Enter');
      await win.waitForSelector('.search__item', {timeout: 30000});
      await win.fill('#search-q', '');
      await win.waitForSelector('[data-search-recent="Deadline"]', {timeout: 30000});
      await win.click('[data-search-recent="Deadline"]');
      await win.waitForSelector('.search__item', {timeout: 30000});
      assert.equal(await win.inputValue('#search-q'), 'Deadline');
      assert.deepEqual(errors, [], '画面の例外なし');
    } finally {
      await app.close();
      rmSync(home, {recursive: true, force: true});
    }
  }
);

test(
  '時間割と出席：フォルダを曜日・時限に置く・教室・欠席の上限・出席を付ける',
  {skip: !canRun && '画面か Electron がない', timeout: 240000},
  async () => {
    const {classDates} = await import('../../src/shared/attendance.js');
    const home = mkdtempSync(path.join(tmpdir(), 'dn-e2e-att-'));
    const jst = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
    const today = jst(Date.now());
    const wd = '日月火水木金土'[new Date(`${today}T00:00:00Z`).getUTCDay()];
    // 日曜は時間割に置けない。土曜は、授業がなくなると列ごと消える（月〜金の型）。どちらも月曜に置く（今日の出席は出ない）
    const weekday = wd === '日' || wd === '土' ? '月' : wd;
    const term = {
      label: '後期',
      year: Number(today.slice(0, 4)),
      start: jst(Date.now() - 50 * 86400_000),
      end: jst(Date.now() + 60 * 86400_000),
      rounds: 15,
      periods: {1: '00:00', 2: '00:10'}
    };
    const dates = classDates(
      {weekday, period: 1},
      {...term, start_date: term.start, end_date: term.end, periods_json: JSON.stringify(term.periods)}
    );
    const classToday = dates.includes(today);
    const {app, win, errors} = await launch(home);
    try {
      const courseId = await win.evaluate(async (term) => {
        const d = window.daigaku;
        await d['settings.update']({patch: {skipSetup: true}});
        const t = await d['term.save']({term});
        if (!t.ok) return `term: ${t.error}`;
        const r = await d['folder.create']({name: '管理会計', scope: 'term', mode: 'new'});
        location.hash = '#/timetable';
        return r.courseId ?? r.error;
      }, term);
      assert.match(courseId, /^[\w-]+$/, courseId);
      await win.evaluate(() => location.reload()); // IPC で入れた学期・フォルダを画面に読み直す
      let c;
      // 時間割：まだ置いていない（未定の札）。札を押すと窓が開き、曜日・時限・教室・欠席できる回数を入れる
      await win.waitForSelector(`.tt-chip[data-tt-edit="${courseId}"]`, {timeout: 30000});
      assert.equal(await win.locator('.tt-class').count(), 0);
      assert.equal(await win.locator('[data-class-minutes]').count(), 0, '授業の長さは学期の設定へ');
      await win.click(`.tt-chip[data-tt-edit="${courseId}"]`);
      await win.waitForSelector('dialog.tt-edit[open]');
      assert.equal(await win.getAttribute('.tt-edit .att-limit', 'placeholder'), '4', '空なら 15 回の 3 分の 1 未満');
      await win.selectOption('.tt-edit .tt-slot', `${weekday}:1`);
      await win.fill('.tt-edit .att-room', '3号館 201');
      await win.click('.tt-edit button[value="ok"]');
      await win.waitForSelector(`.tt-class[data-tt-edit="${courseId}"]`, {timeout: 30000});
      assert.equal(await win.textContent('.tt-class__room'), '3号館 201');
      assert.equal(await win.locator('.tt-chip').count(), 0);
      // 表の授業を押すと、同じ窓で直せる（キャンセルなら変えない）
      await win.click(`.tt-class[data-tt-edit="${courseId}"]`);
      await win.waitForSelector('dialog.tt-edit[open]');
      assert.equal(await win.inputValue('.tt-edit .att-room'), '3号館 201');
      await win.fill('.tt-edit .att-limit', '2');
      await win.click('.tt-edit button[value="ok"]');
      await win.waitForFunction(
        () => /欠席 0\/2/.test(document.querySelector('.tt-class__att')?.textContent ?? ''),
        null,
        {timeout: 30000}
      );
      assert.equal(await win.locator('dialog.tt-edit').count(), 0);
      // 空いているマスを押すと、そこに授業を置ける：今の授業を移す・新しい授業を作って置く
      const other = weekday === '月' ? '火' : '月';
      await win.click(`[data-tt-place="${other}:2"]`);
      await win.waitForSelector('dialog.tt-place[open]');
      await win.click(`.tt-place__item[value="${courseId}"]`);
      await win.waitForFunction((id) => document.querySelector(`[data-tt-place="${id}"]`) === null, `${other}:2`, {
        timeout: 30000
      });
      c = (await win.evaluate(() => window.daigaku['state.get']())).courses.find((x) => x.id === courseId);
      assert.deepEqual([c.weekday, c.period], [other, 2], '選んだ授業をそのマスへ移す');
      await win.click(`[data-tt-place="${weekday}:1"]`); // 移したので元のマスは空き
      await win.waitForSelector('dialog.tt-place[open]');
      await win.click('.tt-place button[value="new"]');
      await win.waitForSelector('dialog.tt-new[open]');
      // 授業名を入れると候補が出る（大学のサイトがないので自分の授業だけ）。選ぶと教室も入る
      await win.locator('.tt-new__name').pressSequentially('管理');
      await win.waitForSelector('.tt-new .cs-item', {timeout: 10000});
      assert.match(await win.textContent('.tt-new .cs-item'), /管理会計.*3号館 201.*自分の授業/);
      await win.keyboard.press('ArrowDown');
      await win.keyboard.press('Enter'); // 候補を選ぶ（窓は閉じない）
      assert.equal(await win.inputValue('.tt-new__name'), '管理会計');
      assert.equal(await win.inputValue('.tt-new .att-room'), '3号館 201');
      assert.equal(await win.locator('dialog.tt-new[open]').count(), 1);
      await win.fill('.tt-new__name', '統計学');
      await win.fill('.tt-new .tt-teacher', '田中 一郎');
      await win.click('.tt-new button[value="ok"]');
      await win.waitForFunction(() => document.querySelectorAll('.tt-class').length === 2, null, {timeout: 30000});
      const added = (await win.evaluate(() => window.daigaku['state.get']())).courses.find((x) => x.name === '統計学');
      assert.deepEqual(
        [added.weekday, added.period, added.kind, added.teacher, added.room],
        [weekday, 1, 'folder', '田中 一郎', '3号館 201']
      );
      // 元に戻す（このあとの出席の確かめは、もとの曜日・時限で）
      await win.evaluate(
        async ({courseId, addedId, weekday}) => {
          await window.daigaku['course.update']({courseId: addedId, patch: {weekday: '', period: null}});
          await window.daigaku['course.update']({courseId, patch: {weekday, period: 1}});
        },
        {courseId, addedId: added.id, weekday}
      );
      // 授業の長さは 設定 → 学期 で選ぶ（すぐ保存）
      await win.evaluate(() => (location.hash = '#/settings/term'));
      await win.waitForSelector('[data-class-minutes]', {timeout: 30000});
      // 時間割の型：授業の曜日・何限まで・型を選ぶと各時限の始まりと終わりが入り、1 つずつ直して保存できる
      await win.check('.tm-layout [data-tl-days][value="6"]', {force: true});
      await win.selectOption('.tm-layout [data-tl-count]', '6');
      await win.selectOption('.tm-layout [data-tl-preset]', '90分・9:00開始・休み15分');
      assert.equal(await win.inputValue('.tm-layout [data-tl-start="2"]'), '10:45');
      assert.equal(await win.inputValue('.tm-layout [data-tl-end="2"]'), '12:15');
      await win.fill('.tm-layout [data-tl-start="1"]', '08:50');
      await win.fill('.tm-layout [data-tl-end="1"]', '10:20');
      await win.click('[data-tm-save]');
      let saved = null;
      for (let i = 0; i < 150 && !saved; i++) {
        const t = (await win.evaluate(() => window.daigaku['state.get']())).terms.find(
          (x) => JSON.parse(x.periods_json ?? '{}')[1] === '08:50'
        );
        if (t) saved = t;
        else await new Promise((r) => setTimeout(r, 200));
      }
      assert.ok(saved, '時間割の型を保存した');
      assert.deepEqual(
        [saved.days, saved.period_count, JSON.parse(saved.period_ends_json)[1], JSON.parse(saved.period_ends_json)[6]],
        [6, 6, '10:20', '19:45']
      );
      // 時間割は月〜土・6 限まで（土曜の空いたマスに置ける）。時限の終わりの時刻を出す
      await win.evaluate(() => (location.hash = '#/timetable'));
      await win.waitForSelector('[data-tt-place="土:6"]', {timeout: 30000});
      assert.match(await win.textContent('.tt-period:has-text("1限")'), /08:50\s*〜10:20/);
      // 時間割の画面の「時間割の設定」（決めたあとは表の下に畳んである）からも変えられる
      await win.click('.tt-setup > summary');
      await win.check('.tt-setup [data-tl-days][value="5"]', {force: true});
      await win.click('[data-tt-layout-save]');
      let days = null;
      for (let i = 0; i < 150 && days !== 5; i++) {
        days = (await win.evaluate(() => window.daigaku['state.get']())).terms.find((x) => x.id === saved.id)?.days;
        if (days !== 5) await new Promise((r) => setTimeout(r, 200));
      }
      assert.equal(days, 5, '時間割の画面から授業の曜日を月〜金にした');
      await win.evaluate(() => (location.hash = '#/settings/term'));
      await win.waitForSelector('[data-class-minutes]', {timeout: 30000});
      await win.selectOption('[data-class-minutes]', '100');
      await win.waitForFunction(async () => (await window.daigaku['state.get']()).settings.classMinutes === 100, null, {
        timeout: 30000
      });
      c = (await win.evaluate(() => window.daigaku['state.get']())).courses.find((x) => x.id === courseId);
      assert.deepEqual([c.weekday, c.period, c.room, c.absence_limit], [weekday, 1, '3号館 201', 2]);
      // ホームの「今日の出席」（今日が授業日のときだけ）
      await win.evaluate(() => (location.hash = '#/'));
      await win.waitForSelector('#view .home-sec', {timeout: 30000});
      assert.equal(await win.locator('.att-today').count(), classToday ? 1 : 0);
      if (classToday) {
        await win.click(`.att-today [data-att-status="absent"]`);
        await win.waitForSelector(`.att-today [data-att-status="absent"][aria-pressed="true"]`, {timeout: 30000});
        const rows = await win.evaluate(() => window.daigaku['state.get']().then((s) => s.attendance));
        assert.deepEqual(
          rows.map((r) => [r.course_id, r.date, r.status]),
          [[courseId, today, 'absent']]
        );
      }
      // フォルダの画面：これまでの授業日に付ける。もう一度押すと取り消す
      await win.evaluate((id) => (location.hash = `#/course/${id}`), courseId);
      await win.waitForSelector('.att-panel .att-list summary', {timeout: 30000});
      await win.click('.att-panel .att-list summary'); // これまでの授業（はじめは閉じている）
      const past = dates.filter((x) => x < today);
      const first = past[0];
      await win.click(`.att-panel [data-att-date="${first}"][data-att-status="absent"]`);
      await win.waitForSelector(
        `.att-panel [data-att-date="${first}"][data-att-status="absent"][aria-pressed="true"]`,
        {
          timeout: 30000
        }
      );
      const absent = classToday ? 2 : 1;
      assert.match(await win.textContent('.att-sum'), new RegExp(`欠席 ${absent}／上限 2`));
      assert.equal(await win.locator('.att-panel .att-warn').count(), 1, '上限に近いと知らせる');
      await win.click(`.att-panel [data-att-date="${first}"][data-att-status="absent"]`);
      await win.waitForSelector(
        `.att-panel [data-att-date="${first}"][data-att-status="absent"][aria-pressed="false"]`,
        {
          timeout: 30000
        }
      );
      c = await win.evaluate(() => window.daigaku['state.get']().then((s) => s.attendance.length));
      assert.equal(c, classToday ? 1 : 0);
      // 「直す」で、その場で授業の情報を開ける（時間割へ移らない）
      await win.click('.att-panel .att-edit');
      await win.waitForSelector('dialog.tt-edit[open]', {timeout: 30000});
      assert.match(await win.evaluate(() => location.hash), /^#\/course\//);
      await win.keyboard.press('Escape');
      await win.waitForSelector('dialog.tt-edit', {state: 'detached', timeout: 30000});
      // 付けていない回を、まとめて出席にする（確かめてから）
      await win.click('.att-panel [data-att-bulk]');
      await win.click('dialog.confirm-dialog[open] [value="ok"]');
      await win.waitForSelector(
        `.att-panel [data-att-date="${first}"][data-att-status="present"][aria-pressed="true"]`,
        {timeout: 30000}
      );
      assert.equal(await win.locator('.att-panel [data-att-bulk]').count(), 0, '付けていない回がなくなる');
      assert.deepEqual(errors, [], '画面の例外なし');
    } finally {
      await app.close();
      rmSync(home, {recursive: true, force: true});
    }
  }
);

test(
  '社会人：時間割・出席・教室・担当教員など大学の授業のための機能を出さない（v0.44.0）',
  {skip: !canRun && '画面か Electron がない', timeout: 240000},
  async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'dn-e2e-'));
    const {app, win, errors} = await launch(home);
    try {
      // 前に時間割へ置いたフォルダ（曜日・時限・教室・担当教員あり）があっても出さない
      const id = await win.evaluate(async () => {
        const d = window.daigaku;
        await d['settings.update']({patch: {skipSetup: true, role: 'worker', uses: ['cert', 'work']}});
        const r = await d['folder.create']({name: '簿記2級', scope: 'always', mode: 'new'});
        await d['course.update']({
          courseId: r.courseId,
          patch: {weekday: '月', period: 1, room: '3号館', teacher: '山田'}
        });
        await d['task.save']({
          task: {title: '模試の申し込み', due: '2030-01-07', kind: 'other', course_id: r.courseId, note: ''}
        });
        return r.courseId;
      });
      const open = async (hash) => {
        await win.evaluate((h) => {
          location.hash = h;
          location.reload();
        }, hash);
        await win.waitForFunction(() => document.getElementById('view')?.children.length > 0, null, {timeout: 30000});
      };
      const words = () =>
        win.evaluate(() =>
          ['授業', '出席', '教室', '担当教員', '1限', '時間割', '学期'].filter((w) =>
            document.getElementById('view').textContent.includes(w)
          )
        );
      await open('#/');
      await win.waitForSelector('.folder--mine', {timeout: 30000});
      assert.equal(
        await win.evaluate(() => document.querySelector('[data-nav="timetable"]').hidden),
        true,
        '時間割のボタンなし'
      );
      assert.deepEqual(await words(), [], 'ホームに授業の言葉なし');
      assert.match(
        await win.evaluate(() => document.querySelector('[data-task-act="add"]')?.textContent ?? ''),
        /やること/
      );
      // ホームのフォルダのカードへファイルを落とすと、そのフォルダに入る（v0.44.3）
      const dropped = await win.evaluate(async (cid) => {
        const card = document.querySelector(`.folder[data-action="open-course"][data-id="${cid}"]`);
        const dt = new DataTransfer();
        dt.items.add(new File(['x'], '議事録.txt', {type: 'text/plain'}));
        card.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: dt}));
        for (let i = 0; i < 50; i++) {
          const st = await window.daigaku['state.get']();
          if ((st.materials[cid] ?? []).some((m) => m.name === '議事録.txt')) return true;
          await new Promise((ok) => setTimeout(ok, 200));
        }
        return false;
      }, id);
      assert.equal(dropped, true, 'フォルダのカードに落としたファイルが入る');
      await open('#/folder-new?mode=new');
      assert.equal(await win.locator('#fn-teacher, #fn-room').count(), 0, '担当教員・教室の欄なし');
      await open(`#/course/${id}`);
      assert.equal(await win.locator('.att-panel').count(), 0, '出席の付箋なし');
      assert.deepEqual(await words(), []);
      // 試験日のカウントダウン（v0.44.1）：資格の勉強の人には、フォルダの画面に「試験日を決める」
      await win.click('[data-action="exam-edit"]');
      await win.waitForSelector('dialog.exam-dialog[open]', {timeout: 30000});
      await win.fill('dialog.exam-dialog input[name="date"]', '2099-12-31');
      await win.click('dialog.exam-dialog [value="ok"]');
      await win.waitForFunction(() => document.querySelector('.exam-chip')?.textContent.includes('あと'), null, {
        timeout: 30000
      });
      await open('#/');
      assert.match(
        await win.evaluate(() => document.querySelector('.exam')?.textContent ?? ''),
        /試験まで[\s\S]*簿記2級/
      );
      // 勉強時間（v0.44.2）：送られた時間をホームの「勉強時間」の付箋に出す
      await win.evaluate((cid) => window.daigaku['study.add']({courseId: cid, seconds: 1500}), id);
      await open('#/');
      assert.match(
        (await win.evaluate(() => document.querySelector('.study')?.textContent ?? '')).replace(/\s+/g, ''),
        /今日25分.*簿記2級25分/
      );
      await open('#/timetable');
      assert.equal(await win.locator('.tt-cell, .tt-setup').count(), 0, '時間割の画面はホームになる');
      await open('#/settings');
      const tabs = await win.evaluate(() =>
        [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent.trim())
      );
      assert.ok(!tabs.includes('授業と資料'), '授業と資料のタブなし');
      assert.deepEqual(errors, [], '画面の例外なし');
    } finally {
      await app.close();
      rmSync(home, {recursive: true, force: true});
    }
  }
);

test(
  'Office のファイル：開くと PDF にして編集画面で開く（元のファイルは残る。2 回目は同じ PDF）。Word・Excel も PDF になる',
  {skip: !canRun && '画面か Electron がない', timeout: 240000},
  async () => {
    const {readFileSync} = await import('node:fs');
    const fx = (n) => readFileSync(path.join(ROOT, 'tests', 'fixtures', 'office', n)).toString('base64');
    const home = mkdtempSync(path.join(tmpdir(), 'dn-e2e-'));
    const {app, win, errors} = await launch(home);
    try {
      await win.evaluate(() => window.daigaku['settings.update']({patch: {skipSetup: true}}));
      const courseId = await win.evaluate(
        async (files) => {
          const d = window.daigaku;
          const r = await d['folder.create']({name: '意思決定論', scope: 'always', mode: 'new'});
          const bin = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
          await d['material.uploadData']({
            courseId: r.courseId,
            files: files.map(([name, b]) => ({name, data: bin(b)}))
          });
          location.hash = `#/course/${r.courseId}`;
          location.reload();
          return r.courseId;
        },
        [
          ['第5回 時間割引.pptx', fx('lecture.pptx')],
          ['レポート課題.docx', fx('report.docx')],
          ['成績.xlsx', fx('grades.xlsx')]
        ]
      );
      // PowerPoint の資料を押す → PDF にして編集画面で開く
      const card = '.file__open[data-action="open-office"][title^="第5回 時間割引.pptx"]';
      await win.waitForSelector(card, {timeout: 30000});
      await win.click(card);
      await win.waitForFunction(() => location.hash.startsWith('#/viewer/'), null, {timeout: 120000});
      await win.waitForSelector('.pdf-page[data-page="3"]', {timeout: 60000});
      await win.waitForFunction(
        () =>
          [...document.querySelectorAll('.pdf-page__text span')].some((s) => s.textContent.includes('時間割引とは')),
        null,
        {timeout: 60000}
      );
      const first = await win.evaluate(() => location.hash);
      // 元のファイルも残り、PDF が同じ場所に足されている
      const names = await win.evaluate(
        async (id) => ((await window.daigaku['state.get']()).materials[id] ?? []).map((m) => m.name).sort(),
        courseId
      );
      assert.deepEqual(names, ['レポート課題.docx', '成績.xlsx', '第5回 時間割引.pdf', '第5回 時間割引.pptx']);
      // もう一度開くと、作り直さずに同じ PDF
      const again = await win.evaluate(async (id) => {
        const m = (await window.daigaku['state.get']()).materials[id].find((x) => x.name.endsWith('.pptx'));
        return window.daigaku['material.toPdf']({materialId: m.id});
      }, courseId);
      assert.equal(again.made, false);
      assert.equal(`#/viewer/${again.materialId}`, first);
      // Word・Excel も PDF になる
      const others = await win.evaluate(async (id) => {
        const ms = (await window.daigaku['state.get']()).materials[id];
        const out = [];
        for (const ext of ['docx', 'xlsx']) {
          const r = await window.daigaku['material.toPdf']({materialId: ms.find((x) => x.name.endsWith(ext)).id});
          out.push(r.error ?? r.made);
        }
        return out;
      }, courseId);
      assert.deepEqual(others, [true, true]);
      assert.deepEqual(errors, []);
    } finally {
      await app.close();
      rmSync(home, {recursive: true, force: true});
    }
  }
);
