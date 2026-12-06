// 編輯器書籤管理（切換書籤、上/下一個書籤、清除、捲軸標記與持久化）
import * as monaco from 'monaco-editor';

export class BookmarkManager {
  /**
   * @param {object} hooks
   * @param {(a:string, b:string)=>boolean} hooks.samePath
   * @param {()=>object} hooks.getSettings
   * @param {(patch:object)=>Promise<any>} hooks.saveSettings
   * @param {(path:string, line:number)=>Promise<any>} hooks.openAt
   * @param {(msg:string)=>void} hooks.setMessage
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.byFile = new Map(); // normalizedPath -> { path, lines: number[] }
    this.decorations = new Map(); // model -> string[]
    this.editors = new Set();

    const saved = (hooks.getSettings() || {}).bookmarks || {};
    for (const [p, lines] of Object.entries(saved)) {
      const clean = [...new Set((lines || []).map((n) => parseInt(n, 10)).filter((n) => n > 0))].sort((a, b) => a - b);
      if (clean.length) this.byFile.set(this.keyOf(p), { path: p, lines: clean });
    }
  }

  keyOf(p) {
    return String(p || '').toLowerCase();
  }

  attachEditor(ed) {
    if (!ed || this.editors.has(ed)) return;
    this.editors.add(ed);
    // 確保行號左側 glyphMargin 開啟以便顯示書籤與中斷點圖示
    ed.updateOptions({ glyphMargin: true });
  }

  onModel(model) {
    if (!model || model.isDisposed() || model.uri.scheme !== 'file') return;
    this.applyDecorations(model);
    // 編輯內容時同步書籤行號（避免插入/刪除行後書籤跑位）
    model.onDidChangeContent(() => {
      const ids = this.decorations.get(model);
      if (!ids || !ids.length) return;
      const lines = [];
      for (const id of ids) {
        const range = model.getDecorationRange(id);
        if (range) lines.push(range.startLineNumber);
      }
      const unique = [...new Set(lines)].sort((a, b) => a - b);
      const k = this.keyOf(model.uri.fsPath);
      const entry = this.byFile.get(k);
      if (!entry) return;
      if (unique.length !== entry.lines.length || unique.some((l, i) => l !== entry.lines[i])) {
        if (unique.length) entry.lines = unique;
        else this.byFile.delete(k);
        this.persist();
      }
    });
    model.onWillDispose(() => this.decorations.delete(model));
  }

  persist() {
    const out = {};
    for (const { path, lines } of this.byFile.values()) {
      if (lines.length) out[path] = lines;
    }
    this.hooks.saveSettings({ bookmarks: out });
  }

  applyDecorations(model) {
    if (!model || model.isDisposed() || model.uri.scheme !== 'file') return;
    const entry = this.byFile.get(this.keyOf(model.uri.fsPath));
    const lines = entry ? entry.lines : [];
    const maxLine = model.getLineCount();
    const decos = lines
      .filter((l) => l >= 1 && l <= maxLine)
      .map((l) => ({
        range: new monaco.Range(l, 1, l, 1),
        options: {
          isWholeLine: false,
          glyphMarginClassName: 'codicon codicon-bookmark bm-glyph',
          glyphMarginHoverMessage: { value: `書籤（第 ${l} 行）` },
          overviewRuler: {
            color: '#3794ff',
            position: monaco.editor.OverviewRulerLane.Right,
          },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      }));
    const prev = this.decorations.get(model) || [];
    const next = model.deltaDecorations(prev, decos);
    this.decorations.set(model, next);
  }

  refreshModelsFor(filePath) {
    for (const m of monaco.editor.getModels()) {
      if (m.uri.scheme === 'file' && this.hooks.samePath(m.uri.fsPath, filePath)) {
        this.applyDecorations(m);
      }
    }
  }

  toggle(model, line) {
    if (!model || model.uri.scheme !== 'file' || !line) return;
    const filePath = model.uri.fsPath;
    const k = this.keyOf(filePath);
    const entry = this.byFile.get(k) || { path: filePath, lines: [] };
    const idx = entry.lines.indexOf(line);
    if (idx >= 0) {
      entry.lines.splice(idx, 1);
      if (!entry.lines.length) this.byFile.delete(k);
      this.hooks.setMessage(`已移除書籤（第 ${line} 行）`);
    } else {
      entry.lines.push(line);
      entry.lines.sort((a, b) => a - b);
      this.byFile.set(k, entry);
      this.hooks.setMessage(`已加入書籤（第 ${line} 行）`);
    }
    this.refreshModelsFor(filePath);
    this.persist();
  }

  all() {
    const out = [];
    const entries = [...this.byFile.values()].sort((a, b) => a.path.localeCompare(b.path));
    for (const { path, lines } of entries) {
      for (const line of lines) out.push({ path, line });
    }
    return out;
  }

  async jump(dir, currentPath, currentLine) {
    const items = this.all();
    if (!items.length) {
      this.hooks.setMessage('目前沒有任何書籤');
      return;
    }
    let target = null;
    if (currentPath) {
      const sameFile = items.filter((it) => this.hooks.samePath(it.path, currentPath));
      if (dir > 0) {
        target = sameFile.find((it) => it.line > currentLine);
        if (!target) {
          const idx = items.findIndex((it) => this.hooks.samePath(it.path, currentPath));
          const after = items.slice(idx + sameFile.length);
          target = after[0] || items[0];
        }
      } else {
        target = [...sameFile].reverse().find((it) => it.line < currentLine);
        if (!target) {
          const idx = items.findIndex((it) => this.hooks.samePath(it.path, currentPath));
          target = idx > 0 ? items[idx - 1] : items[items.length - 1];
        }
      }
    } else {
      target = dir > 0 ? items[0] : items[items.length - 1];
    }
    if (target) await this.hooks.openAt(target.path, target.line);
  }

  clearAll() {
    if (!this.byFile.size) {
      this.hooks.setMessage('目前沒有任何書籤');
      return;
    }
    const paths = [...this.byFile.values()].map((e) => e.path);
    this.byFile.clear();
    for (const p of paths) this.refreshModelsFor(p);
    this.persist();
    this.hooks.setMessage('已清除所有書籤');
  }
}
