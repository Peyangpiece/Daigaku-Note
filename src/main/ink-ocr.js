// Mac で手書きの文字を読み取る（v0.33.0。shared/ink-text.js の recognize）。Apple の文字認識（Vision）を使う小さなプログラム
// （native/ink-ocr。iPad と同じ ipad/ios/App/App/InkText.swift から作る。release.yml が作って Resources/ink-ocr に入れる）に、
// ペンの線を JSON で渡し、読み取った文字を JSON で受け取る。プログラムがない（Windows・開発中で作っていない）ときは null
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';

/** 1 ページを読むのを待つ長さ（ms） */
export const TIMEOUT = 30_000;
/** 返す文字の長さの上限 */
const MAX_OUT = 200_000;

/** プログラムの場所：配布物は Resources/ink-ocr、開発中は build/ink-ocr/ink-ocr（npm run ink-ocr で作る） */
export function inkOcrPath({
  platform = process.platform,
  resourcesPath = process.resourcesPath,
  root,
  exists = existsSync
} = {}) {
  if (platform !== 'darwin') return null;
  const list = [
    resourcesPath && path.join(resourcesPath, 'ink-ocr'),
    root && path.join(root, 'build', 'ink-ocr', 'ink-ocr')
  ];
  return list.find((p) => p && exists(p)) ?? null;
}

/** 読み取る関数（({strokes}) → 文字）。プログラムがなければ null */
export function createInkOcr({bin, spawnImpl = spawn, timeout = TIMEOUT} = {}) {
  if (!bin) return null;
  return ({strokes}) =>
    new Promise((resolve, reject) => {
      const child = spawnImpl(bin, [], {stdio: ['pipe', 'pipe', 'pipe']});
      let out = '',
        err = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('手書きの読み取りが終わりません'));
      }, timeout);
      child.stdout.on('data', (d) => {
        if (out.length < MAX_OUT) out += d;
      });
      child.stderr.on('data', (d) => {
        if (err.length < 2000) err += d;
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        let r = null;
        try {
          r = JSON.parse(out);
        } catch {
          r = null;
        }
        if (code === 0 && typeof r?.text === 'string') resolve(r.text);
        else reject(new Error(r?.error || err.trim().split('\n')[0] || `終了コード ${code}`));
      });
      child.stdin.on('error', () => {}); // 先に終わったとき
      child.stdin.end(JSON.stringify({strokes}));
    });
}
