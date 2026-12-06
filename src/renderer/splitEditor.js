// 分割編輯器窗格控制器（從 app.js 拆分）
import * as monaco from 'monaco-editor';

export class SplitEditorController {
  /**
   * @param {object} hooks
   * @param {(id:string)=>HTMLElement} hooks.$
   * @param {string} hooks.editorFont
   * @param {()=>object} hooks.getSettings
   * @param {(ed:any)=>void} hooks.wireEditor
   * @param {(m:any)=>any} hooks.retainModel
   * @param {(m:any)=>void} hooks.releaseModel
   * @param {(ed:any)=>void} hooks.onCloseFocus
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.editor = null;
    this.tab = null;
  }

  ensure() {
    if (this.editor) return this.editor;
    const $ = this.hooks.$;
    const s = this.hooks.getSettings();
    this.editor = monaco.editor.create($('split-editor'), {
      model: null,
      automaticLayout: true,
      theme: s.theme === 'light' ? 'vs' : 'vs-dark',
      fontSize: s.fontSize,
      fontFamily: this.hooks.editorFont,
      glyphMargin: true,
      wordWrap: s.wordWrap,
      tabSize: s.tabSize,
      renderWhitespace: s.renderWhitespace || 'selection',
      mouseWheelZoom: true,
      minimap: { enabled: false },
      unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
      smoothScrolling: true,
      'semanticHighlighting.enabled': true,
    });
    this.hooks.wireEditor(this.editor);

    $('split-close').addEventListener('click', () => this.close());
    const sp = $('split-splitter');
    const pane = $('split-pane');
    sp.addEventListener('mousedown', (e) => {
      e.preventDefault();
      sp.classList.add('dragging');
      const startX = e.clientX;
      const startW = pane.offsetWidth;
      const move = (ev) => {
        pane.style.flex = 'none';
        pane.style.width = `${Math.max(160, Math.min(window.innerWidth - 360, startW - (ev.clientX - startX)))}px`;
      };
      const up = () => {
        sp.classList.remove('dragging');
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    return this.editor;
  }

  open(tab) {
    if (!tab || tab.diff) return;
    const $ = this.hooks.$;
    const se = this.ensure();
    if (this.tab && this.tab.model) this.hooks.releaseModel(this.tab.model);
    this.tab = tab;
    this.hooks.retainModel(tab.model);
    se.setModel(tab.model);
    se.updateOptions({ readOnly: !!tab.readOnly });
    $('split-title').textContent = tab.name;
    $('split-title').title = tab.path;
    $('split-splitter').classList.remove('hidden');
    $('split-pane').classList.remove('hidden');
    $('tb-split')?.classList.add('active');
    se.focus();
  }

  close() {
    const $ = this.hooks.$;
    if (this.tab && this.tab.model) this.hooks.releaseModel(this.tab.model);
    this.tab = null;
    if (this.editor) this.editor.setModel(null);
    $('split-splitter').classList.add('hidden');
    $('split-pane').classList.add('hidden');
    $('tb-split')?.classList.remove('active');
    this.hooks.onCloseFocus(this.editor);
  }

  updateOptions(opts) {
    if (this.editor) this.editor.updateOptions(opts);
  }
}
