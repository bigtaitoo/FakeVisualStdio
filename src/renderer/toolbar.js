// Visual Studio 標準工具列控制器（從 app.js 拆分）

export class ToolbarController {
  /**
   * @param {(id:string)=>HTMLElement} $
   * @param {object} handlers
   */
  constructor($, handlers) {
    this.$ = $;
    this.handlers = handlers;
    this.bind();
  }

  bind() {
    const $ = this.$;
    const h = this.handlers;
    $('tb-save')?.addEventListener('click', () => h.save());
    $('tb-save-all')?.addEventListener('click', () => h.saveAll());
    $('tb-undo')?.addEventListener('click', () => h.undo());
    $('tb-redo')?.addEventListener('click', () => h.redo());
    $('tb-config')?.addEventListener('change', (e) => h.setConfig(e.target.value));
    $('tb-debug')?.addEventListener('click', () => h.startDebug());
    $('tb-run')?.addEventListener('click', () => h.run());
    $('tb-build')?.addEventListener('click', () => h.build());
    $('tb-comment')?.addEventListener('click', () => h.toggleComment());
    $('tb-cleanup')?.addEventListener('click', () => h.codeCleanup());
    $('tb-bm-toggle')?.addEventListener('click', () => h.bookmark('toggle'));
    $('tb-bm-prev')?.addEventListener('click', () => h.bookmark('prev'));
    $('tb-bm-next')?.addEventListener('click', () => h.bookmark('next'));
    $('tb-bm-list')?.addEventListener('click', () => h.bookmark('list'));
    $('tb-bm-clear')?.addEventListener('click', () => h.bookmark('clear'));
    $('tb-theme')?.addEventListener('click', () => h.toggleTheme());
    $('tb-split')?.addEventListener('click', () => h.toggleSplit());
    $('tb-options')?.addEventListener('click', () => h.openOptions());
  }

  sync({ showToolbar, buildConfig, isSplit, effectiveTheme }) {
    const $ = this.$;
    const tb = $('toolbar');
    if (tb) tb.classList.toggle('hidden', showToolbar === false);
    const cfg = $('tb-config');
    if (cfg) cfg.value = buildConfig || 'Debug';
    $('tb-split')?.classList.toggle('active', !!isSplit);
    const th = $('tb-theme');
    if (th) {
      const isLight = effectiveTheme === 'light';
      th.title = isLight ? '目前為亮色模式（點選切換至暗色模式）' : '目前為暗色模式（點選切換至亮色模式）';
      th.classList.toggle('active', isLight);
    }
  }
}
