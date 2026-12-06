// 工作階段記憶與還原模組（從 app.js 拆分）

export class SessionManager {
  /**
   * @param {object} hooks
   * @param {()=>string|null} hooks.getWorkspaceKey
   * @param {()=>any[]} hooks.getTabs
   * @param {()=>any} hooks.getActive
   * @param {()=>any} hooks.getMainEditor
   * @param {()=>object} hooks.getSettings
   * @param {(patch:object)=>any} hooks.saveSettings
   * @param {(path:string, opts:object)=>Promise<any>} hooks.openFile
   * @param {(tab:any)=>void} hooks.activate
   * @param {()=>void} hooks.renderTabs
   * @param {(tabs:any[])=>void} hooks.setTabs
   * @param {(a:string, b:string)=>boolean} hooks.samePath
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.timer = null;
    this.restoring = false;
  }

  saveNow() {
    if (this.restoring) return;
    const key = this.hooks.getWorkspaceKey();
    if (!key) return;
    const mainEditor = this.hooks.getMainEditor();
    const active = this.hooks.getActive();
    const seen = new Set();
    const tabs = [];
    for (const t of this.hooks.getTabs()) {
      if (t.diff || t.readOnly || seen.has(t.path.toLowerCase())) continue;
      seen.add(t.path.toLowerCase());
      const isAct = t === active;
      const pos = isAct && mainEditor ? mainEditor.getPosition() : t.viewState?.cursorState?.[0]?.position;
      const scrollTop = isAct && mainEditor ? mainEditor.getScrollTop() : t.viewState?.viewState?.scrollTop || 0;
      tabs.push({
        path: t.path,
        pinned: !!t.pinned,
        line: pos?.lineNumber || 1,
        col: pos?.column || 1,
        scrollTop,
      });
      if (tabs.length >= 30) break;
    }
    const activePath = active && !active.diff ? active.path : tabs[0]?.path || null;
    const settings = this.hooks.getSettings();
    const sessions = { ...(settings.sessions || {}), [key]: { tabs, activePath } };
    const keys = Object.keys(sessions);
    if (keys.length > 20) delete sessions[keys[0]];
    settings.sessions = sessions;
    this.hooks.saveSettings({ sessions });
  }

  schedule() {
    if (this.restoring) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.saveNow(), 600);
  }

  async restore() {
    const key = this.hooks.getWorkspaceKey();
    if (!key || this.hooks.getTabs().length > 0) return;
    const sess = (this.hooks.getSettings().sessions || {})[key];
    if (!sess || !Array.isArray(sess.tabs) || !sess.tabs.length) return;
    this.restoring = true;
    try {
      const mainEditor = this.hooks.getMainEditor();
      let activeTab = null;
      for (const item of sess.tabs) {
        const tab = await this.hooks.openFile(item.path, { preview: false });
        if (!tab) continue;
        if (item.pinned) tab.pinned = true;
        if (mainEditor && (item.line > 1 || item.col > 1)) {
          mainEditor.setPosition({ lineNumber: item.line, column: item.col || 1 });
          if (item.scrollTop) mainEditor.setScrollTop(item.scrollTop);
          else mainEditor.revealLineInCenterIfOutsideViewport(item.line);
          tab.viewState = mainEditor.saveViewState();
        }
        if (sess.activePath && this.hooks.samePath(tab.path, sess.activePath)) activeTab = tab;
      }
      const all = this.hooks.getTabs();
      const pinned = all.filter((t) => t.pinned);
      const normal = all.filter((t) => !t.pinned);
      this.hooks.setTabs([...pinned, ...normal]);
      if (activeTab) this.hooks.activate(activeTab);
      else this.hooks.renderTabs();
    } finally {
      this.restoring = false;
    }
  }
}
