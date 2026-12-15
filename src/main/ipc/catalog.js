// IPC の窓口：同じ大学の授業の候補（catalog.*。v0.42.0。docs/SPEC.md §8.9）。index.js が register を呼ぶ（iPad の中〔src/local〕も同じ）。
// 送るのは course.update（ipc/terms.js）が保存したとき。ここは候補を読むだけ
export function register({handle, ctx}) {
  handle('catalog.suggest', async ({q}) =>
    ctx.catalog ? ctx.catalog.suggest(typeof q === 'string' ? q : '') : {items: []}
  );
}
