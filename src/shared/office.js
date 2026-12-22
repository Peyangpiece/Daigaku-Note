// Office のファイル（v0.46.0。PDF にして、いつもの編集画面で書き込む：main/office-pdf.js・ipc/materials.js の material.toPdf）

/** PDF にできる Office のファイルの種類（'docx' | 'pptx' | 'xlsx'）。それ以外は null */
export function officeKind(name) {
  const m = /\.(docx|pptx|xlsx)$/i.exec(String(name ?? ''));
  return m ? m[1].toLowerCase() : null;
}

/** 古い形式（.doc・.ppt・.xls）か。中身の形が違うので PDF にできない（Office で開いて新しい形式で保存し直してもらう） */
export const isOldOffice = (name) => /\.(doc|ppt|xls)$/i.test(String(name ?? ''));

/** Office のファイルか（新しい形式・古い形式とも） */
export const isOffice = (name) => !!officeKind(name) || isOldOffice(name);

/** PDF にしたファイルの名前：「講義資料.pptx」→「講義資料.pdf」 */
export function pdfNameOf(name) {
  return `${String(name ?? '').replace(/\.(docx|pptx|xlsx)$/i, '') || '資料'}.pdf`;
}

/** 種類の呼び名（画面の文言） */
export const OFFICE_LABEL = {docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel'};
