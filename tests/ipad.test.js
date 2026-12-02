// iPad アプリ（ipad/。docs/SYNC.md §15）：アプリの設定（バンドル ID・iPad 専用・カメラ・LAN）と入口
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('アプリの設定：バンドル ID・iPad 専用・カメラと LAN の説明・LAN の http を許す', () => {
  const cap = JSON.parse(read('ipad/capacitor.config.json'));
  assert.equal(cap.appId, 'jp.daigakunote.ipad');
  assert.match(cap.appendUserAgent, /PaletteNoteApp/);
  const pbx = read('ipad/ios/App/App.xcodeproj/project.pbxproj');
  assert.ok(!/TARGETED_DEVICE_FAMILY = "1,2"/.test(pbx));
  assert.match(pbx, /TARGETED_DEVICE_FAMILY = 2;/);
  assert.match(pbx, /PRODUCT_BUNDLE_IDENTIFIER = jp\.daigakunote\.ipad;/);
  const plist = read('ipad/ios/App/App/Info.plist');
  for (const k of ['NSCameraUsageDescription', 'NSLocalNetworkUsageDescription', 'NSAllowsLocalNetworking'])
    assert.ok(plist.includes(k), k);
  // アプリの中で開いたページは、ホーム画面に追加したアイコンと同じ扱い（QR の # でつなぐ）
  assert.match(read('src/mobile/client.js'), /PaletteNoteApp/);
});

test('Google との連携：Google のログインから戻る URL スキームを Info.plist に入れ、使うプラグインを入れている', async () => {
  const {GOOGLE_IOS} = await import('../src/shared/google-client.js');
  const plist = read('ipad/ios/App/App/Info.plist');
  assert.match(plist, /CFBundleURLTypes/);
  assert.ok(plist.includes(`<string>${GOOGLE_IOS.scheme}</string>`));
  const pkg = JSON.parse(read('ipad/package.json'));
  for (const p of ['@capacitor/app', '@capacitor/browser', '@capacitor/filesystem'])
    assert.match(pkg.dependencies[p] ?? '', /^\d+\.\d+\.\d+$/, `${p} の版を固定する`);
  const spm = read('ipad/ios/App/CapApp-SPM/Package.swift');
  for (const p of ['CapacitorApp', 'CapacitorBrowser', 'CapacitorFilesystem']) assert.match(spm, new RegExp(p));
  // 組み立てで、パソコンと同じ部品（暗号化・鍵）と @noble を入れる。中継の src/shared は本体を読む
  const build = read('ipad/build-www.mjs');
  for (const f of ['vault.js', 'vault-keys.js', 'google-client.js']) {
    assert.ok(build.includes(`'${f}'`), f);
    assert.match(read(`ipad/src/shared/${f}`), new RegExp(`src/shared/${f.replace('.', '\\.')}`));
  }
  // 入口は、開いたらすぐホーム（パソコンと同じ画面を、この iPad の中のデータで。最初の選ぶ画面はない）
  assert.match(read('ipad/src/index.html'), /location\.replace\('\/m\/p\/src\/renderer\/index\.html'\)/);
});
