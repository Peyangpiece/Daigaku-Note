// iPad のデータベースを包んで base64 にする、画面とは別のスレッド（client.js が使う。v0.43.4）。
// 画面のスレッドで包むと、データベースが大きいほど長く止まり、そのあいだペンの線が引っかかった。
// worker では import の対応表が効かないので、暗号の部品はファイルの場所で読む（/m/p/src/local → /m/p/node_modules）
import {xchacha20poly1305} from '../../node_modules/@noble/ciphers/chacha.js';
import {sealWith, toB64} from './seal-core.js';

self.onmessage = ({data: {id, key, bytes, name}}) => {
  try {
    self.postMessage({id, b64: toB64(sealWith(xchacha20poly1305, key, bytes, name))});
  } catch (e) {
    self.postMessage({id, error: String(e?.message ?? e)});
  }
};
