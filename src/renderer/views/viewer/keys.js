// PDF の編集画面：キーボード。Viewer のメソッド（viewer.js が prototype に足す。this は Viewer）
import {isTyping} from '../../ui-kit.js';
import {IS_MAC} from './shared.js';

export const methods = {
  /**
   * キーボード（SPEC §9.5）。ショートカットは ⌘（Windows・Linux は Ctrl）＋キーだけ。1 文字のショートカットはない。
   * 文字を打っている間（入力欄・メモの本文・文字入れの編集中・日本語入力の変換中）は、Esc 以外は何もしない
   */
  onKey(e) {
    this.inputAt = performance.now(); // 打っている間はファイルに上書き保存しない（export.js）
    const t = e.target;
    if (isTyping(e)) {
      if (e.key === 'Escape' && t.tagName === 'TEXTAREA') {
        const a = this.annoOf(t);
        if (a) this.openNote(a, false);
      }
      return;
    }
    if (this.ankiKey(e)) return; // 暗記モード：Space・→・←・Esc
    const k = e.key.toLowerCase();
    // ⌘／Ctrl ＋ キー。Mac では Ctrl、Windows では Win キーの組み合わせは使わない
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (mod && !e.altKey) {
      const shift = e.shiftKey;
      // 並べたとき：最後に触った側がもう片方なら、そちらで取り消す・やり直す（もう片方へ貼ったシールなど）
      if (k === 'z' && !shift) this.routeUndo('undo') || this.undo();
      else if ((k === 'z' && shift) || (k === 'y' && !shift)) this.routeUndo('redo') || this.redo();
      else if (k === 'p' && !shift)
        this.printPdf(); // 印刷（v0.27.11。それまでの ⇧⌘E の書き出しの代わり）
      else if (k === 'a' && !shift)
        this.pickAll(); // 注釈を全部選ぶ（ペンの線を除く）
      else if (k === 'e') this.setTool('eraser');
      else if (k === 's' && !shift) this.saveFile({manual: true});
      else if (k === 't' && !shift) this.setTool('text');
      else if (k === 'm' && !shift) this.setTool('note');
      else if ((k === 'k' && !shift) || (k === 'h' && shift))
        this.useHider(); // ⌘K（前の ⇧⌘H も）
      else if (k === 'b' && !shift) {
        // 太字：文字入れを選んでいる（または文字入れの道具）のときだけ
        if (this.selected?.kind === 'text' || this.tool === 'text')
          this.setTextStyle({bold: !(this.selected?.kind === 'text' ? this.selected.style : this.textStyle).bold});
        else return;
      } else if (k === 'd' && !shift) {
        if (!this.routePouch('calc')) this.toggleCalc(); // 並べたとき：電卓はポーチのある右の画面に 1 つだけ
      } else if (k === 'd' && shift) this.addFusen();
      else if (k === 'r' && !shift) {
        if (!this.routePouch('sheet')) this.toggleSheet(); // 並べたとき：赤シートは左右どちらか 1 枚だけ
      } else if (k === '/' || e.key === '?') this.openHelp(this.$('help-panel').hidden);
      else if (k === 'f' && !shift) this.openFind();
      else if (k === 'n' && shift && this.isNote)
        this.addNotePage(); // ノートにページを足す（⇧⌘N）
      else if (/^[1-6]$/.test(e.key) && !shift) this.useSlot(Number(e.key) - 1);
      else return;
      return e.preventDefault();
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') {
      this.openHelp(false);
      this.openCase(false);
      this.openCorner(null);
      this.select(null);
      this.setTool('select');
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.lassoSel) {
      e.preventDefault();
      this.removeLassoPicked();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) {
      e.preventDefault();
      // いくつか選んでいれば全部を消す（取り消しは 1 手で全部戻る）
      const list = this.pickedList();
      if (list.length > 1) {
        this.recordGroup(list.map((a) => ({key: a.key, before: this.snap(a), after: null})));
        for (const a of list) this.removeAnno(a, false);
      } else this.removeAnno(this.selected);
    } else if (e.key === 'Enter' && this.selected && this.annoOf(t) === this.selected) {
      // フォーカスのある注釈で Enter：文字入れは直す、メモは開く（マウスで押したときと同じ）
      const a = this.selected;
      if (a.kind === 'text') {
        e.preventDefault();
        this.edit(a);
      } else if (a.kind === 'note') {
        e.preventDefault();
        this.openNote(a, true);
      }
    }
  }
};
