// PowerPoint のスライドの字の書式（大きさ・太字・色・箇条書き）を、レイアウトとマスターから受け継いだ形にして書き込む（v0.46.0）。
// @jvmr/pptx-to-html はスライドに直接書かれた書式（lstStyle）しか読まないので、渡す前にここで足す。
// 受け継ぐ順（後ろほど強い）：マスターの文字の型（titleStyle・bodyStyle・otherStyle）→ マスターの同じ枠 → レイアウトの同じ枠 → スライド
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const P = 'http://schemas.openxmlformats.org/presentationml/2006/main';

const parse = (xml) => new DOMParser().parseFromString(xml, 'application/xml');
const kids = (el, local) => (el ? [...el.children].filter((c) => c.localName === local) : []);
const kid = (el, local) => kids(el, local)[0] ?? null;

/** 枠の印（<p:ph>）：{type, idx}。type がなければ 'obj'（仕様の既定） */
function phOf(sp) {
  const ph = kid(kid(kid(sp, 'nvSpPr'), 'nvPr'), 'ph');
  if (!ph) return null;
  return {type: ph.getAttribute('type') || null, idx: ph.getAttribute('idx') || null};
}

/** 枠の一覧（spTree の直下の sp）から、同じ枠を探す：idx が同じもの、なければ type が同じもの */
function findPh(doc, ph, type) {
  const sps = doc ? [...doc.getElementsByTagNameNS(P, 'sp')] : [];
  const withPh = sps.map((sp) => ({sp, ph: phOf(sp)})).filter((x) => x.ph);
  if (ph.idx) {
    const byIdx = withPh.find((x) => x.ph.idx === ph.idx);
    if (byIdx) return byIdx;
  }
  const t = type ?? 'obj';
  const same = (a) => a === t || (t === 'ctrTitle' && a === 'title') || (t === 'title' && a === 'ctrTitle');
  return (
    withPh.find((x) => same(x.ph.type ?? 'obj')) ??
    (t === 'obj' || t === 'subTitle' ? withPh.find((x) => x.ph.type === 'body') : null) ??
    null
  );
}

/** 字の型の名前：題は titleStyle、本文の枠は bodyStyle、そのほか（日付・番号など）は otherStyle */
const styleName = (type) =>
  type === 'title' || type === 'ctrTitle'
    ? 'titleStyle'
    : !type || type === 'obj' || type === 'body' || type === 'subTitle'
      ? 'bodyStyle'
      : 'otherStyle';

/** base の lvlNpPr に、over の同じ段の設定を重ねる（over が強い）。属性と子（defRPr は属性も重ねる）*/
function mergeLevel(doc, base, over) {
  if (!over) return base;
  if (!base) return doc.importNode(over, true);
  const out = doc.importNode(base, true);
  for (const at of over.attributes) out.setAttribute(at.name, at.value);
  for (const c of over.children) {
    const mine = kid(out, c.localName);
    if (c.localName === 'defRPr' && mine) {
      for (const at of c.attributes) mine.setAttribute(at.name, at.value);
      for (const cc of c.children) {
        const m2 = kid(mine, cc.localName);
        if (m2) mine.replaceChild(doc.importNode(cc, true), m2);
        else mine.append(doc.importNode(cc, true));
      }
    } else if (mine) out.replaceChild(doc.importNode(c, true), mine);
    else out.append(doc.importNode(c, true));
  }
  // 箇条書きの記号は、どれか 1 つ（buNone・buChar・buAutoNum・buBlip）だけ残す（重ねた側を優先）
  const bullets = ['buNone', 'buChar', 'buAutoNum', 'buBlip'];
  const fromOver = bullets.find((b) => kid(over, b));
  if (fromOver) for (const b of bullets) if (b !== fromOver) kids(out, b).forEach((x) => x.remove());
  return out;
}

/** 段（lvl1pPr〜lvl9pPr）ごとに重ねた lstStyle を、doc の中に作る */
function mergedLstStyle(doc, layers) {
  const lst = doc.createElementNS(A, 'a:lstStyle');
  for (let n = 1; n <= 9; n++) {
    let lv = null;
    for (const layer of layers) lv = mergeLevel(doc, lv, kid(layer, `lvl${n}pPr`));
    if (lv) lst.append(lv);
  }
  return lst;
}

/**
 * スライドの XML を、受け継いだ字の書式を書き込んだ XML にする
 * @param {string} slideXml @param {string} layoutXml @param {string} masterXml
 */
export function inheritText(slideXml, layoutXml, masterXml, {tableSize = 1800} = {}) {
  const slide = parse(slideXml);
  const layout = layoutXml ? parse(layoutXml) : null;
  const master = masterXml ? parse(masterXml) : null;
  const txStyles = master ? master.getElementsByTagNameNS(P, 'txStyles')[0] : null;
  let changed = false;
  for (const sp of [...slide.getElementsByTagNameNS(P, 'sp')]) {
    const ph = phOf(sp);
    const txBody = kid(sp, 'txBody');
    if (!ph || !txBody) continue;
    const fromLayout = findPh(layout, ph, ph.type);
    const type = ph.type ?? fromLayout?.ph.type ?? 'obj';
    const fromMaster = findPh(master, {idx: null, type}, type);
    const layers = [
      kid(txStyles, styleName(type)),
      kid(kid(fromMaster?.sp, 'txBody'), 'lstStyle'),
      kid(kid(fromLayout?.sp, 'txBody'), 'lstStyle'),
      kid(txBody, 'lstStyle')
    ].filter(Boolean);
    if (layers.length < 2 && kid(txBody, 'lstStyle')) continue;
    const lst = mergedLstStyle(slide, layers);
    const old = kid(txBody, 'lstStyle');
    if (old) txBody.replaceChild(lst, old);
    else txBody.insertBefore(lst, kid(txBody, 'p'));
    // 枠の中の余白・寄せ（bodyPr）も、スライドになければ受け継ぐ
    const body = kid(txBody, 'bodyPr');
    const src = kid(kid(fromLayout?.sp, 'txBody'), 'bodyPr') ?? kid(kid(fromMaster?.sp, 'txBody'), 'bodyPr');
    if (body && src)
      for (const at of src.attributes) if (!body.hasAttribute(at.name)) body.setAttribute(at.name, at.value);
    changed = true;
  }
  // 表の字：大きさの書いていない字は、文書の既定の大きさ（ふつう 18pt）。部品の既定（14pt）だと小さく出る
  for (const r of [...slide.getElementsByTagNameNS(A, 'tbl')].flatMap((t) => [...t.getElementsByTagNameNS(A, 'r')])) {
    let rPr = kid(r, 'rPr');
    if (rPr?.hasAttribute('sz')) continue;
    if (!rPr) {
      rPr = slide.createElementNS(A, 'a:rPr');
      r.insertBefore(rPr, r.firstChild);
    }
    rPr.setAttribute('sz', String(tableSize));
    changed = true;
  }
  return changed ? new XMLSerializer().serializeToString(slide) : slideXml;
}

/** zip（JSZip）の中のスライドを全部書き換える */
export async function inheritAll(zip) {
  const rels = async (p) => (await zip.file(p)?.async('string')) ?? '';
  const target = (relsXml, suffix) => {
    const m =
      new RegExp(`<Relationship\\b[^>]*Type="[^"]*/${suffix}"[^>]*Target="([^"]+)"`).exec(relsXml) ??
      new RegExp(`<Relationship\\b[^>]*Target="([^"]+)"[^>]*Type="[^"]*/${suffix}"`).exec(relsXml);
    return m ? m[1].split('/').pop() : null;
  };
  // 文書の既定の字の大きさ（presentation.xml の defaultTextStyle の 1 段目）
  const pres = await rels('ppt/presentation.xml');
  const tableSize =
    Number(/<p:defaultTextStyle>[\s\S]*?<a:lvl1pPr\b[\s\S]*?<a:defRPr\b[^>]*\bsz="(\d+)"/.exec(pres)?.[1]) || 1800;
  for (const name of Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))) {
    const base = name.split('/').pop();
    const layoutName = target(await rels(`ppt/slides/_rels/${base}.rels`), 'slideLayout');
    if (!layoutName) continue;
    const masterName = target(await rels(`ppt/slideLayouts/_rels/${layoutName}.rels`), 'slideMaster');
    const xml = await zip.file(name).async('string');
    const out = inheritText(
      xml,
      await rels(`ppt/slideLayouts/${layoutName}`),
      masterName ? await rels(`ppt/slideMasters/${masterName}`) : '',
      {tableSize}
    );
    if (out !== xml) zip.file(name, out);
  }
}
