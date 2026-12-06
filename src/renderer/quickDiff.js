// 編輯器左側的變更標記（與 Git 暫存區比較）：綠色新增、藍色修改、紅色刪除
import * as monaco from 'monaco-editor';
import { diffLines, gutterMarks, splitLines } from '../shared/lineDiff.js';

const CLASS = { added: 'qd-added', modified: 'qd-modified', deleted: 'qd-deleted' };
const COLOR = { added: '#487e02', modified: '#1b81a8', deleted: '#f14c4c' };
const MAX_LINES = 30000;

export class QuickDiff {
  /**
   * @param {{getStatus:()=>any, samePath:(a:string,b:string)=>boolean}} hooks
   */
  constructor(hooks) {
    this.hooks = hooks;
    /** @type {Map<any, {base:string[]|null, sig:string, decos:string[], marks:any[], timer:any, sub:any}>} */
    this.tabs = new Map();
  }

  /** 檔案在 status 裡的狀態簽章：狀態沒變就不必重新取得基準內容 */
  sigOf(tab) {
    const st = this.hooks.getStatus();
    if (!st || !st.root) return 'none';
    const f = st.files.find((x) => this.hooks.samePath(x.path, tab.path));
    return f ? `${f.x}${f.y}` : 'clean';
  }

  inRepo(tab) {
    const st = this.hooks.getStatus();
    if (!st || !st.root) return false;
    const r = st.root.replace(/[\\/]+$/, '');
    const p = tab.path;
    return p.length > r.length && this.hooks.samePath(p.slice(0, r.length), r) && /[\\/]/.test(p[r.length]);
  }

  attach(tab) {
    if (tab.diff || this.tabs.has(tab)) return;
    const entry = { base: null, sig: '', decos: [], marks: [], timer: null, sub: null };
    entry.sub = tab.model.onDidChangeContent(() => this.schedule(tab));
    this.tabs.set(tab, entry);
    this.load(tab);
  }

  detach(tab) {
    const e = this.tabs.get(tab);
    if (!e) return;
    clearTimeout(e.timer);
    e.sub.dispose();
    if (!tab.model.isDisposed()) tab.model.deltaDecorations(e.decos, []);
    this.tabs.delete(tab);
  }

  /** 模型換掉（例如以其他編碼重新開啟）後重新掛上 */
  reattach(tab) {
    this.detach(tab);
    this.attach(tab);
  }

  /** Git 狀態變更：重新取得基準內容 */
  refreshAll(force = false) {
    for (const tab of this.tabs.keys()) this.load(tab, force);
  }

  async load(tab, force = false) {
    const e = this.tabs.get(tab);
    if (!e) return;
    const st = this.hooks.getStatus();
    if (!this.inRepo(tab)) {
      e.base = null;
      e.sig = 'none';
      this.update(tab);
      return;
    }
    const sig = this.sigOf(tab);
    if (!force && sig === e.sig && e.base) return this.update(tab);
    e.sig = sig;
    if (sig === '??' || tab.model.getLineCount() > MAX_LINES) {
      e.base = null;
      this.update(tab);
      return;
    }
    try {
      const r = await fvs.git('show', { root: st.root, file: tab.path, ref: 'INDEX', encoding: tab.meta && tab.meta.encoding });
      e.base = r.exists && !r.binary ? splitLines(r.text) : null;
    } catch {
      e.base = null;
    }
    if (this.tabs.get(tab) === e) this.update(tab);
  }

  schedule(tab) {
    const e = this.tabs.get(tab);
    if (!e) return;
    clearTimeout(e.timer);
    e.timer = setTimeout(() => this.update(tab), 250);
  }

  update(tab) {
    const e = this.tabs.get(tab);
    if (!e || tab.model.isDisposed()) return;
    const marks = e.base ? gutterMarks(diffLines(e.base, splitLines(tab.model.getValue()))) : [];
    e.marks = marks;
    const lineCount = tab.model.getLineCount();
    e.decos = tab.model.deltaDecorations(
      e.decos,
      marks.map((m) => ({
        range: new monaco.Range(Math.min(m.start, lineCount), 1, Math.min(m.end, lineCount), 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: CLASS[m.type] + (m.type === 'deleted' && m.hunk.modStart === 1 ? ' top' : ''),
          overviewRuler: { color: COLOR[m.type], position: monaco.editor.OverviewRulerLane.Left },
          minimap: { color: COLOR[m.type], position: monaco.editor.MinimapPosition.Gutter },
        },
      }))
    );
  }

  /** 找出某一行所在的變更區塊 */
  markAt(tab, line) {
    const e = this.tabs.get(tab);
    if (!e) return null;
    return e.marks.find((m) => line >= m.start && line <= m.end) || null;
  }

  /** 還原一個區塊成暫存區的內容 */
  revert(tab, mark) {
    const e = this.tabs.get(tab);
    if (!e || !e.base) return;
    const h = mark.hunk;
    const model = tab.model;
    const eol = model.getEOL();
    const orig = e.base.slice(h.origStart - 1, h.origStart - 1 + h.origCount);
    let range;
    let text;
    if (h.modCount === 0) {
      // 刪除的行：插回 modStart 之前
      if (h.modStart <= model.getLineCount()) {
        range = new monaco.Range(h.modStart, 1, h.modStart, 1);
        text = orig.join(eol) + eol;
      } else {
        const last = model.getLineCount();
        range = new monaco.Range(last, model.getLineMaxColumn(last), last, model.getLineMaxColumn(last));
        text = eol + orig.join(eol);
      }
    } else if (h.origCount === 0) {
      // 新增的行：整段移除（連同換行）
      const endLine = h.modStart + h.modCount - 1;
      if (endLine < model.getLineCount()) range = new monaco.Range(h.modStart, 1, endLine + 1, 1);
      else if (h.modStart > 1) range = new monaco.Range(h.modStart - 1, model.getLineMaxColumn(h.modStart - 1), endLine, model.getLineMaxColumn(endLine));
      else range = new monaco.Range(1, 1, endLine, model.getLineMaxColumn(endLine));
      text = '';
    } else {
      const endLine = h.modStart + h.modCount - 1;
      range = new monaco.Range(h.modStart, 1, endLine, model.getLineMaxColumn(endLine));
      text = orig.join(eol);
    }
    model.pushEditOperations([], [{ range, text }], () => null);
    model.pushStackElement();
  }

  /** 區塊的原始內容（顯示在選單提示裡） */
  originalOf(tab, mark) {
    const e = this.tabs.get(tab);
    if (!e || !e.base) return [];
    const h = mark.hunk;
    return e.base.slice(h.origStart - 1, h.origStart - 1 + h.origCount);
  }
}
