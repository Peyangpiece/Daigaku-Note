// Microsoft Store 版の更新（scripts/store-publish.mjs）：包みの名前から版を読む・版を比べる・分けて取る範囲
import test from 'node:test';
import assert from 'node:assert/strict';
import {PRODUCT_ID, cmpVersion, ranges, versionOf} from '../scripts/store-publish.mjs';

test('包みの名前から版を読み、版を比べる', () => {
  assert.equal(versionOf('daigaku-note-0.44.2-store-x64.appx'), '0.44.2');
  assert.equal(versionOf('/tmp/x/daigaku-note-1.2.10-store-arm64.msix'), '1.2.10');
  assert.equal(versionOf('daigaku-note-0.44.2-setup.exe'), null);
  assert.ok(cmpVersion('0.44.2', '0.44.10') < 0);
  assert.ok(cmpVersion('0.45.0', '0.44.9') > 0);
  assert.equal(cmpVersion('0.44.2', '0.44.2'), 0);
  assert.equal(PRODUCT_ID, '9N3CK655VKP2', 'docs/STORE.md の Store ID と同じ');
});

test('分けて取る範囲は、すき間も重なりもなく全体をおおう', () => {
  for (const size of [4, 10, 233333012]) {
    const r = ranges(size, 4);
    assert.equal(r[0][0], 0);
    assert.equal(r.at(-1)[1], size - 1);
    for (let i = 1; i < r.length; i++) assert.equal(r[i][0], r[i - 1][1] + 1);
  }
});
