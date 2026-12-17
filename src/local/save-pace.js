// iPad のデータベースを残す間合い（client.js が使う。v0.43.4）。
// 残すたびに、データベース全体を書き出して包み直すので重い（データベースが大きいと、iPad で 0.5 秒ほど画面が止まる）。
// 前は書いているあいだも 1.5 秒ごとに残していたので、ペンで書き続けると線が引っかかった。いまは：
// - 変わってから delay 待って残す。ただし、ペンや指が画面に触れているあいだと、離して idle たつまでは待つ
// - 待つのは最初の変更から maxWait まで（書き続けても、それより古い変更は残す。v0.29.1：書き続けて閉じると残らなかった）
// - now：すぐ残す（ノート・フォルダ・資料を作ったときなど）。flush：待っている分をすぐ残す（アプリを閉じる・後ろへ回る）
// write には {urgent} を渡す：now・flush で残すとき true（すぐ書き終えたい。閉じる間際など）、待って残すとき false
// 副作用は渡したもの（write・時計・タイマー）だけ

export const SAVE_DELAY = 1500;
export const INPUT_IDLE = 2000;
export const SAVE_MAX_WAIT = 20_000;

/**
 * @param {{write: (o: {urgent: boolean}) => any, delay?: number, idle?: number, maxWait?: number, now?: () => number,
 *   setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void}} o
 */
export function createSavePacer({
  write,
  delay = SAVE_DELAY,
  idle = INPUT_IDLE,
  maxWait = SAVE_MAX_WAIT,
  now = () => performance.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t)
}) {
  let timer = null;
  let since = 0; // 待っている変更の、最初の時刻
  let touching = false; // 画面に触れている
  let lastInput = -Infinity; // 最後に触れていた時刻

  const run = (urgent) => {
    if (timer != null) clearTimer(timer);
    timer = null;
    return write({urgent});
  };
  const check = () => {
    timer = null;
    const t = now();
    if (t - since < maxWait) {
      if (touching) return void (timer = setTimer(check, idle));
      const quiet = t - lastInput;
      if (quiet < idle) return void (timer = setTimer(check, idle - quiet));
    }
    run(false);
  };

  return {
    /** 変わった。now：すぐ残す */
    save({now: right = false} = {}) {
      if (right) return run(true);
      if (timer != null) return;
      since = now();
      timer = setTimer(check, delay);
    },
    /** 待っている分をすぐ残す（待っていなければ何もしない） */
    flush() {
      if (timer != null) return run(true);
    },
    /** 画面に触れた（down）・触れたまま動いた（move）・離した（up） */
    input(kind) {
      lastInput = now();
      if (kind === 'down') touching = true;
      else if (kind === 'up') touching = false;
    },
    get pending() {
      return timer != null;
    }
  };
}
