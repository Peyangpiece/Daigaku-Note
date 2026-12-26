// PDF の編集画面：ページのうち、画面に見えている所の範囲（viewer/pages.js の renderDetail・inkSnap が使う。DOM に触らない）

/** 見えている所のまわりに足す余白（窓の幅・高さに対する割合）。上限に収まるものを、大きいほうから選ぶ */
const MARGINS = [0.25, 0.1, 0];

/**
 * page：ページの場所と大きさ（画面の px）、win：窓の大きさ、dpr：画面の細かさ、limit：画素の数の上限。
 * 戻り値：{x, y, w, h} はページの左上から数えた画素（dpr 倍）、r は 1 px あたりの画素、
 * seen は余白を除いた、いま見えている範囲（同じ数え方）。見えていなければ null
 */
export function seenBox(page, win, dpr, limit) {
  const cut = (m) => {
    const mx = win.width * m,
      my = win.height * m;
    const x0 = Math.max(0, -page.left - mx),
      y0 = Math.max(0, -page.top - my);
    const x1 = Math.min(page.width, win.width - page.left + mx),
      y1 = Math.min(page.height, win.height - page.top + my);
    return x1 - x0 >= 1 && y1 - y0 >= 1 ? {x0, y0, x1, y1} : null;
  };
  const seen = cut(0);
  if (!seen) return null;
  const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0);
  const box = MARGINS.map(cut).find((b) => area(b) * dpr * dpr <= limit) ?? seen;
  const r = Math.min(dpr, Math.sqrt(limit / area(box)));
  const px = (b) => {
    // 画素の境目にそろえる（ずれると、細かく描いてもぼける）
    const x = Math.floor(b.x0 * r),
      y = Math.floor(b.y0 * r);
    return {
      x,
      y,
      w: Math.min(Math.round(page.width * r), Math.ceil(b.x1 * r)) - x,
      h: Math.min(Math.round(page.height * r), Math.ceil(b.y1 * r)) - y
    };
  };
  return {...px(box), r, seen: px(seen)};
}

/** a が b をすべて含むか */
export const covers = (a, b) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
