// 授業の回のノート（SPEC §8.6）を開く。なければ作る（A4 縦の白紙の PDF。白い紙に青い罫線。横罫・方眼、行の間 6・7 mm）。
// 授業ページの回の付箋の「＋ ノート」（紙を選ぶ）と、PDF の編集画面の「ノート」「横に並べる」（前に選んだ紙）から使う
import {confirmDialog, promptDialog, toast} from './ui-kit.js';
import {navigate, reload, state} from './store.js';
import {notePapers, stationeryState} from '../shared/stationery.js';
import {LEGACY_PAPER_KEYS} from '../shared/notebooks.js';

const api = window.daigaku;

// ノートの紙の選び方（このパソコンに覚える。前に選んだものが次の初期値）
/**
 * 紙を選ぶメニューの並び（v0.19.0）：マイノート → 持っているノート（持ち物のノート。docs/SPEC-NOTEBOOK.md）。各 {key, label, design}
 */
export function notePaperList() {
  return notePapers(state.data?.stationery);
}
const PAPER_KEY = 'note.paper'; // v0.18 までの選び方（このパソコンに覚えていた。ruled-6 など）

/** 前に選んだ紙（持ち物の「最初に選ぶ紙」。v0.18 までにこのパソコンで選んでいた紙があれば、それにあたるノート） */
export function notePaper() {
  const list = notePaperList();
  let key = stationeryState(state.data?.stationery).noteDefault;
  if (key === 'nb-b6')
    try {
      key = LEGACY_PAPER_KEYS[localStorage.getItem(PAPER_KEY)] ?? key;
    } catch {
      // 読めなければ持ち物の既定のまま
    }
  return list.find((p) => p.key === key) ?? list[0];
}
/** 選んだ紙を、次に作るときの最初の紙にする（持ち物の「最初に選ぶ紙」） */
export function setNotePaper(key) {
  try {
    localStorage.removeItem(PAPER_KEY); // 前の版の覚え方は使わない
  } catch {
    // 消せなくてもよい
  }
  api['stationery.noteDefault']({key}).then((r) => {
    if (r?.stationery && state.data) state.data.stationery = r.stationery;
  });
}
/** 今の紙（ノートの design）が、メニューのどれにあたるか（v3 の紙だけ。なければ null） */
export function paperKeyOf(design, list = notePaperList()) {
  if (design?.v !== 3) return null;
  const s = JSON.stringify(design);
  return list.find((p) => JSON.stringify(p.design) === s)?.key ?? null;
}

/** 回の日付（M/D（曜））と、ノートの上の欄の言葉（授業・回・題・日付） */
const fmtDate = (d) =>
  d
    ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}（${'日月火水木金土'[new Date(d + 'T00:00:00').getDay()]}）`
    : '';
export function noteHeading(courseId, roundId) {
  const course = state.data?.courses?.find((c) => c.id === courseId);
  const round = (state.data?.rounds?.[courseId] ?? []).find((r) => r.id === roundId);
  const parts = [course?.name ?? ''];
  // 自分のフォルダは回を分けない（回の「その他」は出さない）
  // 自分で足した付箋は題だけ（第何回・日付は出さない）
  if (round?.user_made && course?.kind !== 'folder') parts.push(round.title_user || '');
  else if (round && course?.kind !== 'folder')
    parts.push(
      round.number > 0 ? `第${round.number}回` : round.title_user || 'その他',
      round.number > 0 ? round.title_user || round.title || '' : '',
      fmtDate(round.date)
    );
  return parts.filter(Boolean).join('　');
}

/**
 * ノートの上の欄に印刷する画像（PNG）：薄い灰色の字（罫線より少し濃く読める色。v0.17.9 までは青）で授業・回・題・日付。PDF に日本語のフォントを入れないよう、画面のフォントで描く
 */
export async function headingPng(text) {
  if (!text) return null;
  const px = 72; // 字の大きさ（画像の px。PDF では 5.2 mm の高さに縮める）
  const font = `500 ${px}px 'Noto Sans JP', sans-serif`;
  await document.fonts.load(font).catch(() => {});
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = font;
  c.width = Math.min(6000, Math.ceil(ctx.measureText(text).width) + 8);
  c.height = Math.round(px * 1.35);
  ctx.font = font;
  ctx.fillStyle = '#8f98a3';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 4, c.height / 2);
  const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/png'));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/** PDF の編集画面から開いたノートの、戻り先の資料（このパソコンの今の窓のあいだだけ覚える） */
export const noteFrom = (noteId) => {
  try {
    return sessionStorage.getItem(`note.from.${noteId}`);
  } catch {
    return null;
  }
};

/** 紙を選ぶメニューの並び：[[鍵, 「✓ 名前」]]（cur に ✓。はじめは前に選んだ紙）。付箋・編集画面・資料のメニューで同じものを使う */
export function paperChoices(cur = notePaper().key) {
  return notePaperList().map((p) => [p.key, `${p.key === cur ? '✓ ' : '　 '}${p.label}`]);
}

/** その付箋のノート（授業は回ごと、自分のフォルダは sub を渡すと下のフォルダごと）。並べたときの写し（copyOf）は除く */
export function roundNotes(courseId, roundId, sub = null) {
  return (state.data?.materials?.[courseId] ?? []).filter(
    (m) =>
      m.source === 'note' &&
      m.status === 'ok' &&
      !m.copyOf &&
      (sub == null ? (m.round_id ?? null) === (roundId ?? null) : (m.sub ?? '') === sub)
  );
}

/** ノートを開く。from は開いてきた資料（ノートの「‹ 資料」で戻る先。このパソコンの今の窓のあいだだけ覚える） */
export function openNote(id, from = null) {
  try {
    if (from) sessionStorage.setItem(`note.from.${id}`, from);
    else sessionStorage.removeItem(`note.from.${id}`);
  } catch {
    // 覚えられなくても開ける（戻るボタンが出ないだけ）
  }
  navigate(`/viewer/${id}`);
}

/**
 * 新しいノートの名前を聞く（v0.32.0）。はじめの値は、その付箋にまだなければ「ノート」（授業の回は「ノート 第3回」）、
 * あれば「ノート 2」「ノート 3」…。戻り：名前か null（キャンセル）
 */
export async function askNoteName(courseId, roundId, sub = '') {
  const course = state.data?.courses?.find((c) => c.id === courseId);
  const round = (state.data?.rounds?.[courseId] ?? []).find((r) => r.id === roundId);
  const base =
    course?.kind === 'folder' || !round || round.user_made
      ? 'ノート'
      : round.number > 0
        ? `ノート 第${round.number}回`
        : 'ノート その他';
  const here = roundNotes(courseId, roundId, course?.kind === 'folder' ? sub : null);
  const taken = new Set(here.map((m) => String(m.name).replace(/\.pdf$/i, '')));
  let value = base;
  for (let i = 2; taken.has(value); i++) value = `${base} ${i}`;
  const name = await promptDialog('ノートの名前', {value, ok: '作る', maxlength: 80});
  return name == null ? null : name.trim() || value;
}

/**
 * 回のノートを用意する（なければ作る。fresh なら、あっても新しく作る）。name は新しく作るときの名前。
 * 戻り：{materialId, created} か null（失敗。知らせは出した）
 */
async function ensureNote(courseId, roundId, paper = notePaper(), sub = '', {fresh = false, name = ''} = {}) {
  const text = noteHeading(courseId, roundId);
  const r = await api['note.open']({
    courseId,
    roundId,
    sub, // 自分のフォルダの付箋（下のフォルダ）のノート
    paper: paper.design ?? {type: paper.type, gap: paper.gap},
    header: await headingPng(text),
    headerText: text,
    fresh,
    name
  });
  if (r?.error) {
    toast(r.error, {error: true});
    return null;
  }
  if (r.created) {
    await reload(); // 編集画面が授業を見つけられるように、新しいノートを読み直してから開く
  }
  return r;
}

/** 回のノートを開く（なければ作る）。from は戻り先の資料の id（PDF の編集画面から開いたとき）。paper は作るときの紙 */
export async function openNotebook(
  courseId,
  roundId,
  {from = null, paper = undefined, sub = '', fresh = false, name = ''} = {}
) {
  const r = await ensureNote(courseId, roundId, paper, sub, {fresh, name});
  if (r) openNote(r.materialId, from);
}

/**
 * 回のノートを PDF の右に並べて開く（なければ作る）。同じ窓の中で左に PDF（from）、右にノートを出し、両方に同時に書ける（#/split）
 */
export async function openNotebookSide(courseId, roundId, {paper = undefined, from, fresh = false, name = ''} = {}) {
  const r = await ensureNote(courseId, roundId, paper, '', {fresh, name});
  if (!r) return;
  openSplit(from, r.materialId);
}

/** 窓の中で PDF（左）とノート（右）を並べる */
export function openSplit(leftId, rightId) {
  if (!leftId || !rightId || leftId === rightId) return;
  navigate(`/split/${leftId}/${rightId}`);
}

/**
 * ノートを削除する（確かめてから）。ファイルはパソコンのゴミ箱へ移し、アプリの中の書き込み・付箋・紙の設定は消す。
 * 書いたものは上書き保存でファイルに描き込まれているので、ゴミ箱から戻せば中身は見られる。戻り：削除したか
 */
export async function removeNote(id, name) {
  const label = String(name ?? 'ノート').replace(/\.pdf$/i, '');
  const ok = await confirmDialog(
    api.pad
      ? `「${label}」を削除しますか？ この iPad からファイルも消します。元に戻せません。`
      : `「${label}」を削除しますか？ ファイルはパソコンのゴミ箱へ移します（書いたものはファイルに描き込まれたまま残ります）。アプリの中の書き込み・付箋は元に戻せません。`,
    {ok: '削除する', danger: true}
  );
  if (!ok) return false;
  const r = await api['material.remove']({materialId: id});
  if (r?.error) {
    toast(r.error, {error: true});
    return false;
  }
  toast(api.pad ? 'ノートを削除しました' : 'ノートを削除しました（ファイルはパソコンのゴミ箱にあります）');
  await reload();
  return true;
}
