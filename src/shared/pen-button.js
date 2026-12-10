// ペンの横のボタン（v0.33.1。Surface のペンのバレルボタン。renderer/views/viewer/pointer.js の penButton が押した・離したを渡す）。
// 1 回押す：筆箱の次のペン。2 回続けて押す：前のペン。長く押す：消しゴム。
// 1 回か 2 回かは、離してから DOUBLE_MS 待って決める（2 回目が来たら 1 回目の分は行わない）。副作用は渡した関数だけ

/** これより長く押したら長押し（ms） */
export const HOLD_MS = 500;
/** 離してからこの間に次を押したら 2 回押し（ms） */
export const DOUBLE_MS = 350;

/**
 * onNext・onPrev・onEraser：1 回押し・2 回押し・長押しのとき。
 * 戻り：{down(), up(), cancel()}。down は押したとき、up は離したとき（2 回呼ばれても 1 回分）
 */
export function createPenButton({
  onNext,
  onPrev,
  onEraser,
  hold = HOLD_MS,
  double = DOUBLE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  let pressing = false,
    used = false, // この押し（長押し・2 回目）で、もう行った
    holdTimer = null,
    tapTimer = null;
  return {
    down() {
      if (pressing) return;
      pressing = true;
      used = false;
      if (tapTimer !== null) {
        // 2 回目：前のペン（1 回目の「次のペン」は行わない）
        clearTimer(tapTimer);
        tapTimer = null;
        used = true;
        return onPrev();
      }
      holdTimer = setTimer(() => {
        holdTimer = null;
        used = true;
        onEraser();
      }, hold);
    },
    up() {
      if (!pressing) return;
      pressing = false;
      if (holdTimer !== null) clearTimer(holdTimer);
      holdTimer = null;
      if (used) return;
      tapTimer = setTimer(() => {
        tapTimer = null;
        onNext();
      }, double);
    },
    /** 画面を閉じた：待っているものを捨てる */
    cancel() {
      if (holdTimer !== null) clearTimer(holdTimer);
      if (tapTimer !== null) clearTimer(tapTimer);
      holdTimer = tapTimer = null;
      pressing = false;
    }
  };
}
