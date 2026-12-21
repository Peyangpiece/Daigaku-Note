// Mac App Store の版（src/main/mas.js・shared/profile.js の appStore）
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createBookmarks, openDialogKeep, realHome, storageBase} from '../src/main/mas.js';
import {appStore, features, lmsFor} from '../src/shared/profile.js';

const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'mas-')), 'mas-bookmarks.json');

test('しおり：選んだフォルダを覚えて、次の起動で開け直す', () => {
  const file = tmpFile();
  const started = [];
  const a = createBookmarks({file, start: (d) => started.push(d)});
  a.remember(['/Users/me/授業', '/Users/me/資格'], ['QUJD', 'REVG']);
  assert.deepEqual(started, ['QUJD', 'REVG']);
  assert.deepEqual(a.opened, ['/Users/me/授業', '/Users/me/資格']);
  // 次の起動
  const again = [];
  const b = createBookmarks({file, start: (d) => again.push(d)});
  assert.equal(b.restore(), 2);
  assert.deepEqual(again, ['QUJD', 'REVG']);
});

test('しおり：しおりのないもの・開けないものは飛ばす。壊れたファイルは空とみなす', () => {
  const file = tmpFile();
  const logs = [];
  const bm = createBookmarks({
    file,
    start: (d) => {
      if (d === 'BAD') throw new Error('stale');
    },
    log: (m) => logs.push(m)
  });
  bm.remember(['/a', '/b', '/c'], ['OK', '', 'BAD']);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['/a', '/c']);
  assert.deepEqual(bm.opened, ['/a']);
  assert.equal(logs.length, 1);
  writeFileSync(file, '{壊れた');
  assert.equal(createBookmarks({file, start: () => {}}).restore(), 0);
});

test('開く窓：App Store の版だけしおりを頼んで覚える', async () => {
  const seen = [];
  const dialog = {
    showOpenDialog: async (...args) => {
      seen.push(args);
      return {canceled: false, filePaths: ['/Users/me/x'], bookmarks: ['WA==']};
    }
  };
  const remembered = [];
  const bookmarks = {remember: (p, b) => remembered.push([p, b])};
  await openDialogKeep({dialog, opts: {title: 't'}, bookmarks: null});
  assert.equal(seen[0][0].securityScopedBookmarks, undefined);
  assert.equal(remembered.length, 0);
  await openDialogKeep({dialog, win: 'W', opts: {title: 't'}, bookmarks});
  assert.equal(seen[1][0], 'W');
  assert.equal(seen[1][1].securityScopedBookmarks, true);
  assert.deepEqual(remembered, [[['/Users/me/x'], ['WA==']]]);
});

test('既定の保存先とホーム：App Store の版は書類（入れ物の中）と本人のホーム', () => {
  const app = {getPath: (k) => `/container/${k}`};
  assert.equal(storageBase(app, false), '/container/desktop');
  assert.equal(storageBase(app, true), '/container/documents');
  assert.equal(realHome(app, false), '/container/home');
  assert.equal(realHome(app, true), os.userInfo().homedir);
});

test('App Store の版では大学の LMS との連携を出さない', () => {
  const s = {role: 'student', uses: ['lms', 'review'], university: '中京大学'};
  assert.equal(appStore(), false);
  assert.equal(lmsFor(s.university)?.name, 'manabo');
  assert.equal(features(s).lms, true);
  globalThis.window = {daigaku: {mas: true}};
  try {
    assert.equal(appStore(), true);
    assert.equal(lmsFor(s.university), null);
    assert.equal(features(s).lms, false);
    assert.equal(features({}).lms, false);
    assert.equal(features(s).quiz, true); // ほかの機能はそのまま
  } finally {
    delete globalThis.window;
  }
});
