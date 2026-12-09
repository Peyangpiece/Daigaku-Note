// IPC の窓口：資料をまたいで探す（search.*。SPEC §8.1）。index.js が register を呼ぶ
import {createSearch} from '../search.js';
import {createInkText} from '../../shared/ink-text.js';
import {str} from './common.js';

export function register({handle, ctx, repo, log}) {
  // 探す窓口が初めて呼ばれたときに用意する（iPad の中で動かすとき〔src/local〕も同じ窓口を使う）
  const search = () => (ctx.search ??= createSearch({repo, log: (m) => log.info(m)}));
  // 手書きの文字の読み取り（shared/ink-text.js）。読み取る仕組み（ctx.inkRecognize）は端末ごと：Mac は main/ink-ocr.js、
  // iPad は src/local/client.js（Apple の文字認識）。ない端末（Windows）は読まず、同期で届いた文字で探す
  ctx.inkText ??= createInkText({
    db: repo.db,
    recognize: {available: () => typeof ctx.inkRecognize === 'function', run: (x) => ctx.inkRecognize(x)},
    log: (m) => log.warn(m),
    onChange: () => ctx.onInkText?.()
  });
  ctx.inkText.kick(); // 起動したら、まだ読んでいないページを読む（前の版で書いたもの・ほかの端末から届いたもの）
  // 探す。まだ本文を読んでいない資料があれば、裏で読み始める（pending が 0 になるまで、画面が探し直す）
  handle('search.query', ({q}) => {
    const r = search().query(str(q, 200) ?? '');
    if (r.pending)
      search()
        .index()
        .catch((e) => log.warn(`search: ${e.message}`));
    // 手書きでまだ読み取っていないページ：裏で読み、読み終わるまで画面が探し直す
    const inkPending = ctx.inkText.pending();
    if (inkPending) ctx.inkText.run();
    return {...r, inkPending};
  });
}
