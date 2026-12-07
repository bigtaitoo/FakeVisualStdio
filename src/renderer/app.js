// FakeVisualStudio 前端主程式
import * as monaco from 'monaco-editor';
import { FileTree } from './tree.js';
import { SolutionTree } from './solutionTree.js';
import { createExplorerActions } from './explorerActions.js';
import { Panel } from './panel.js';
import { openDialog } from './dialog.js';
import { openOptionsDialog } from './optionsDialog.js';
import { languageOf, extOf, EDITOR_EXPERIENCES, shortLanguageLabel, setCustomLanguageMappings } from './languages.js';
import { showPopup } from './popup.js';
import { OutlineView } from './outline.js';
import { QuickOpen } from './quickOpen.js';
import { SearchView } from './search.js';
import { LspClients } from './lsp.js';
import { registerCompletions, attachVbAutoEnd } from './completion.js';
import { ScmView, decorationsOf } from './scm.js';
import { setGitDecorations } from './gitDeco.js';
import { QuickDiff } from './quickDiff.js';
import { DebugView } from './debugView.js';
import { NavigationBar } from './navbar.js';
import { BookmarkManager } from './bookmarks.js';
import { SessionManager } from './sessionManager.js';
import { SplitEditorController } from './splitEditor.js';
import { ToolbarController } from './toolbar.js';
import { WebDesignerController } from './webDesigner.js';
import { cleanupText } from '../shared/codeCleanup.mjs';

const fvs = window.fvs;
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- Monaco worker
const WORKERS = {
  json: 'json', css: 'css', scss: 'css', less: 'css',
  html: 'html', handlebars: 'html', razor: 'html',
  typescript: 'ts', javascript: 'ts',
};
self.MonacoEnvironment = {
  getWorker(_id, label) {
    const name = WORKERS[label] || 'editor';
    return new Worker(new URL(`./${name}.worker.js`, import.meta.url), { type: 'module', name: label });
  },
};

// ---------------------------------------------------------------- 狀態
const state = {
  platform: 'darwin',
  settings: {},
  encodings: [],
  folder: null, // { path, name }
  tabs: [],
  active: null,
  recent: [], // 最近開啟的檔案（快速開檔用）
  view: 'explorer',
  solutions: [], // 同時開啟的多個方案：[{ folder, solution }]
  project: null, // 方案（.sln）或資料夾的專案檢視資料
  explorerMode: 'folder', // project | folder
  showAll: false, // 顯示所有檔案（方案檢視）
};

let slnTree;
let actions;
let panel;
const SOLUTION_RE = /\.(sln|slnx|vbproj|csproj|fsproj|njsproj|phpproj)$/i;
const MANIFEST_RE = /(\.(sln|slnx|vbproj|csproj|fsproj|njsproj|phpproj)|[\\/](pom\.xml|package\.json|composer\.json|settings\.gradle(\.kts)?|build\.gradle(\.kts)?))$/i;

let outline;
let quickOpen;
let searchView;
let lsp;
let scm;
let quickDiff;
let gitState = null;
let debugView;
let navbar;
let bookmarks;
let sessionMgr;
let splitCtrl;
let toolbarCtrl;
let webDesigner;
let globalSettings = {};
let workspaceOverrides = {};

/**
 * 分頁物件
 * @typedef {{path:string, name:string, model:monaco.editor.ITextModel, viewState:any,
 *   meta:{encoding:string, encodingLabel:string, bom:boolean, guessed:boolean, eol:string, mixedEol:boolean, mtimeMs:number},
 *   savedAltId:number, metaDirty:boolean, preview:boolean, externalChange:boolean}} Tab
 */

const langName = (id) => shortLanguageLabel(id);

// ---------------------------------------------------------------- 編輯器
let editor; // 目前作用中的程式碼編輯器（一般分頁：主編輯器；差異分頁：右側可編輯的那一邊）
let mainEditor;
let diffEditor = null;

const EDITOR_FONT = "Menlo, Consolas, 'Courier New', 'PingFang TC', 'Microsoft JhengHei', monospace";

/** 主編輯器與差異編輯器共用的事件 */
function wireCodeEditor(ed) {
  ed.onDidFocusEditorText(() => {
    if (ed === mainEditor || (splitCtrl && ed === splitCtrl.editor)) editor = ed;
  });
  ed.onDidChangeCursorSelection(() => ed === editor && updateCursorStatus());
  ed.onDidChangeCursorPosition((e) => {
    if (ed !== editor) return;
    if (outline) outline.highlight(e.position.lineNumber);
    if (navbar) navbar.updateCursor(e.position.lineNumber);
    if (webDesigner && ed === mainEditor) webDesigner.highlightLine(e.position.lineNumber);
  });
  attachVbAutoEnd(ed);
  // 點左側的變更標記：還原或檢視變更
  ed.onMouseDown((e) => {
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS || !state.active || state.active.diff) return;
    const mark = quickDiff && quickDiff.markAt(state.active, e.target.position.lineNumber);
    if (mark) setTimeout(() => quickDiffMenu(state.active, mark), 0);
  });
}

function ensureDiffEditor() {
  if (diffEditor) return diffEditor;
  diffEditor = monaco.editor.createDiffEditor($('diff-editor'), {
    automaticLayout: true,
    fontSize: state.settings.fontSize,
    fontFamily: EDITOR_FONT,
    renderSideBySide: state.settings.diffInline !== true,
    originalEditable: false,
    ignoreTrimWhitespace: false,
    renderOverviewRuler: true,
    useInlineViewWhenSpaceIsLimited: true,
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
    minimap: { enabled: false },
  });
  wireCodeEditor(diffEditor.getModifiedEditor());
  if (debugView) debugView.attachEditor(diffEditor.getModifiedEditor());
  $('diff-prev').addEventListener('click', () => diffEditor.goToDiff('previous'));
  $('diff-next').addEventListener('click', () => diffEditor.goToDiff('next'));
  $('diff-inline').addEventListener('click', () => {
    const inline = !(state.settings.diffInline === true);
    diffEditor.updateOptions({ renderSideBySide: !inline });
    $('diff-inline').classList.toggle('on', inline);
    updateSetting({ diffInline: inline });
  });
  $('diff-inline').classList.toggle('on', state.settings.diffInline === true);
  $('diff-open').addEventListener('click', () => state.active && state.active.diff && !state.active.diff.missing && openFile(state.active.path, { preview: false }));
  diffEditor.onDidUpdateDiff(() => {
    const changes = diffEditor.getLineChanges() || [];
    $('diff-count').textContent = changes.length ? `${changes.length} 處變更` : '沒有差異';
  });
  return diffEditor;
}

function createEditor() {
  editor = mainEditor = monaco.editor.create($('editor'), {
    model: null,
    automaticLayout: true,
    theme: state.settings.theme === 'light' ? 'vs' : 'vs-dark',
    fontSize: state.settings.fontSize,
    fontFamily: EDITOR_FONT,
    glyphMargin: false,
    wordWrap: state.settings.wordWrap,
    tabSize: state.settings.tabSize,
    renderWhitespace: state.settings.renderWhitespace || 'selection',
    mouseWheelZoom: true,
    minimap: { enabled: state.settings.minimap !== false },
    // 中文全形標點不要被標成「容易混淆的字元」
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
    smoothScrolling: true,
    // 自動完成：所有開啟中檔案的字詞 + 關鍵字 + 程式片段（+ 語言伺服器）
    wordBasedSuggestions: 'allDocuments',
    quickSuggestions: { other: true, comments: false, strings: false },
    suggest: { showWords: true, snippetsPreventQuickSuggestions: false },
    snippetSuggestions: 'inline',
    'semanticHighlighting.enabled': true,
  });
  wireCodeEditor(editor);

  // 「移至定義」跳到其他檔案時，用自己的分頁開啟
  monaco.editor.registerEditorOpener({
    async openCodeEditor(_source, resource, selectionOrPosition) {
      if (resource.scheme !== 'file') return false;
      const tab = await openFile(resource.fsPath, { preview: false });
      if (!tab) return false;
      if (selectionOrPosition) {
        if ('startLineNumber' in selectionOrPosition) {
          editor.setSelection(selectionOrPosition);
          editor.revealRangeInCenterIfOutsideViewport(selectionOrPosition);
        } else {
          editor.setPosition(selectionOrPosition);
          editor.revealPositionInCenterIfOutsideViewport(selectionOrPosition);
        }
      }
      return true;
    },
  });
}

/** 檔案路徑比較：Windows 與 macOS 預設不分大小寫 */
function samePath(a, b) {
  if (state.platform === 'linux') return a === b;
  return a.toLowerCase() === b.toLowerCase();
}

const pathSep = () => (state.platform === 'win32' ? '\\' : '/');

// ---------------------------------------------------------------- 開啟資料夾

let tree;

async function openFolderPath(p) {
  const r = await fvs.openFolder(p);
  if (r) await setFolder(r);
}

/** 最近開啟清單、命令列：可能是資料夾，也可能是方案檔 */
function openRecentPath(p) {
  return SOLUTION_RE.test(p) ? openSolutionPath(p) : openFolderPath(p);
}

function updateWindowTitle() {
  if (state.solutions.length === 1) fvs.setWindowTitle(basename(state.solutions[0].solution.path));
  else if (state.solutions.length > 1) fvs.setWindowTitle(`${basename(state.solutions[0].solution.path)}（共 ${state.solutions.length} 個方案）`);
  else if (state.folder) fvs.setWindowTitle(state.folder.name);
  else fvs.setWindowTitle('');
}

function syncStartupProjects() {
  const set = new Set();
  for (const entry of state.solutions) {
    const st = startupProject(entry.solution);
    if (st) set.add(st.path);
  }
  slnTree.startup = set;
}

async function openSolutionPath(p, { append = false } = {}) {
  const r = await fvs.openSolution(p, { showAll: state.showAll, append });
  if (r) await setSolution(r, { append });
}

async function chooseSolution({ append = false } = {}) {
  const r = await fvs.openSolutionDialog({ append: append && state.solutions.length > 0 });
  if (r) await setSolution(r, { append });
}

/** 開啟或加入方案：append=true 時保留已開啟方案，在方案總管並列顯示 */
async function setSolution(r, { append = false } = {}) {
  if (append && state.solutions.length > 0) {
    const dup = state.solutions.find((s) => samePath(s.solution.path, r.solution.path));
    if (dup) {
      setExplorerMode('project');
      slnTree.select(dup.solution);
      setMessage(`方案「${dup.solution.name}」已經開啟`);
      return;
    }
    state.solutions.push({ folder: r.folder, solution: r.solution });
    state.project = state.solutions[0].solution;
    slnTree.setData(state.solutions.map((s) => s.solution), true);
    syncStartupProjects();
    slnTree.render();
    updateConfigStatus();
    updateWindowTitle();
    setExplorerMode('project');
    renderRecent();
    setMessage(`已多開方案「${r.solution.name}」（目前共 ${state.solutions.length} 個方案）`);
    return;
  }
  state.solutions = [{ folder: r.folder, solution: r.solution }];
  state.project = r.solution;
  if (searchView) searchView.setScope(null);
  slnTree.setData([r.solution], false);
  syncStartupProjects();
  slnTree.render();
  updateConfigStatus();
  showSolutionBanner([]);
  await setFolderBase(r.folder);
  updateWindowTitle();
  setExplorerMode('project');
}

function solutionDirs(sol) {
  const dirs = [];
  if (sol.dir) dirs.push(sol.dir);
  for (const d of sol.projectDirs || []) if (d) dirs.push(d);
  return dirs;
}

function defaultSearchRoots() {
  const out = [];
  const seen = new Set();
  const push = (d) => {
    if (!d) return;
    const k = d.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(d);
  };
  if (state.solutions.length) {
    for (const entry of state.solutions) {
      for (const d of solutionDirs(entry.solution)) push(d);
    }
  } else if (state.folder) {
    push(state.folder.path);
  }
  return out;
}

function pathInDirs(p, dirs) {
  const sep = pathSep();
  const low = p.toLowerCase();
  return dirs.some((d) => {
    const dl = d.toLowerCase();
    return low === dl || low.startsWith(dl + sep);
  });
}

/** 關閉指定方案（若未指定則關閉目前選取或第一個方案） */
async function closeSolution(solNode = null) {
  if (!state.solutions.length) return false;
  let target = solNode;
  if (!target) {
    let cur = slnTree.selectedNode();
    while (cur && cur.t !== 'solution') cur = cur.parent;
    target = cur || state.solutions[0].solution;
  }
  const idx = state.solutions.findIndex((s) => samePath(s.solution.path, target.path));
  if (idx < 0) return false;

  const closing = state.solutions[idx];
  const remaining = state.solutions.filter((_, i) => i !== idx);
  const closingDirs = solutionDirs(closing.solution);
  const keepDirs = remaining.flatMap((s) => solutionDirs(s.solution));

  // 關閉只屬於此方案的分頁（有未儲存修改會詢問）
  for (const t of [...state.tabs]) {
    const inClosing = samePath(t.path, closing.solution.path) || pathInDirs(t.path, closingDirs);
    const inKeep = remaining.some((s) => samePath(t.path, s.solution.path)) || pathInDirs(t.path, keepDirs);
    if (inClosing && !inKeep) {
      if (!(await closeTab(t))) return false;
    }
  }

  state.solutions = remaining;
  if (searchView) searchView.setScope(null);
  if (state.solutions.length > 0) {
    state.project = state.solutions[0].solution;
    slnTree.setData(state.solutions.map((s) => s.solution), true);
    syncStartupProjects();
    slnTree.render();
    if (state.folder && samePath(state.folder.path, closing.folder.path)) {
      await setFolderBase(state.solutions[0].folder);
    }
    updateConfigStatus();
    updateWindowTitle();
    setExplorerMode('project');
  } else {
    state.project = null;
    state.folder = null;
    slnTree.clear();
    tree.clear();
    $('folder-name').classList.add('hidden');
    $('sidebar-empty').classList.remove('hidden');
    showSolutionBanner([]);
    setExplorerMode('folder');
    updateConfigStatus();
    updateWindowTitle();
    quickOpen.invalidate();
    if (scm) scm.refresh();
    updateStatus();
  }
  setMessage(`已關閉方案「${closing.solution.name}」`);
  return true;
}

async function closeAllSolutions() {
  for (const entry of [...state.solutions]) {
    if (!(await closeSolution(entry.solution))) return false;
  }
  return true;
}

function handleCloseSolutionButton(anchorEl) {
  if (!state.solutions.length) return;
  if (state.solutions.length === 1) return closeSolution(state.solutions[0].solution);
  const items = [{ title: '關閉方案' }]
    .concat(
      state.solutions.map((entry) => ({
        label: entry.solution.name,
        hint: basename(entry.solution.path),
        action: () => closeSolution(entry.solution),
      }))
    )
    .concat([{ sep: true }, { label: '關閉所有方案', action: () => closeAllSolutions() }]);
  showPopup(anchorEl, items);
}

/** 開啟一般資料夾：有專案檔（pom.xml、package.json…）時提供專案檢視 */
async function setFolder(folder) {
  state.solutions = [];
  state.project = null;
  if (searchView) searchView.setScope(null);
  updateConfigStatus();
  slnTree.clear();
  await setFolderBase(folder);
  let ws = null;
  try {
    ws = await fvs.loadWorkspace(folder.path);
  } catch (e) {
    console.warn(e);
  }
  if (ws && ws.projectCount) {
    state.project = ws;
    slnTree.setData(ws);
  }
  showSolutionBanner((ws && ws.solutions) || []);
  updateWindowTitle();
  setExplorerMode(state.project && state.settings.explorerMode !== 'folder' ? 'project' : 'folder');
}

async function reloadProjectView() {
  if (state.solutions.length > 0) {
    try {
      const reloaded = await Promise.all(
        state.solutions.map(async (entry) => ({
          folder: entry.folder,
          solution: await fvs.reloadSolution(entry.solution.path, { showAll: state.showAll }),
        }))
      );
      state.solutions = reloaded;
      state.project = reloaded[0].solution;
      slnTree.setData(reloaded.map((s) => s.solution), true);
      syncStartupProjects();
      slnTree.render();
      if (state.active && state.explorerMode === 'project') slnTree.reveal(state.active.path);
    } catch (e) {
      showError('無法重新載入方案', e);
    }
    return;
  }
  if (!state.project || !state.folder) return;
  try {
    const data = await fvs.loadWorkspace(state.folder.path);
    state.project = data;
    slnTree.setData(data, true);
    if (state.active && state.explorerMode === 'project') slnTree.reveal(state.active.path);
  } catch (e) {
    showError('無法重新載入方案', e);
  }
}

function setExplorerMode(mode) {
  state.explorerMode = mode === 'project' && state.project ? 'project' : 'folder';
  const proj = state.explorerMode === 'project';
  $('tree').classList.toggle('hidden', proj);
  $('solution-tree').classList.toggle('hidden', !proj);
  $('folder-name').classList.toggle('hidden', proj || !state.folder);
  const sw = $('btn-switch-view');
  sw.classList.toggle('hidden', !state.project);
  sw.innerHTML = `<i class="codicon codicon-${proj ? 'folder' : 'list-tree'}"></i>`;
  sw.title = proj ? '切換到資料夾檢視' : state.solutions.length ? '切換到方案檢視' : '切換到專案檢視';
  $('btn-show-all').classList.toggle('hidden', !(proj && state.solutions.length > 0));
  const closeBtn = $('btn-close-solution');
  closeBtn.classList.toggle('hidden', state.solutions.length === 0);
  closeBtn.title = state.solutions.length > 1 ? '關閉方案…' : '關閉方案';
  if (state.active) (proj ? slnTree : tree).reveal(state.active.path);
}

function showSolutionBanner(solutions) {
  const el = $('sln-banner');
  el.replaceChildren();
  if (!solutions.length) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const t = document.createElement('div');
  t.textContent = '這個資料夾有 Visual Studio 方案：';
  el.appendChild(t);
  for (const p of solutions.slice(0, 4)) {
    const b = document.createElement('button');
    b.className = 'link-btn';
    b.innerHTML = '<span class="badge b-sln">SLN</span> ';
    b.appendChild(document.createTextNode(p.split(/[\\/]/).pop()));
    b.title = `以方案開啟 ${p}`;
    b.addEventListener('click', () => openSolutionPath(p));
    el.appendChild(b);
  }
}

function syncWatchedRoots() {
  const roots = [];
  if (state.folder) roots.push(state.folder.path);
  for (const s of state.solutions) {
    if (s.folder) roots.push(s.folder.path);
    for (const d of s.solution.projectDirs || []) roots.push(d);
  }
  fvs.watchRoots(roots);
}

function applyEffectiveSettings() {
  state.settings = {
    ...globalSettings,
    ...workspaceOverrides,
    fileExtensions: { ...(globalSettings.fileExtensions || {}), ...(workspaceOverrides.fileExtensions || {}) },
    codeCleanup: { ...(globalSettings.codeCleanup || {}), ...(workspaceOverrides.codeCleanup || {}) },
  };
  setCustomLanguageMappings(state.settings.fileExtensions, state.settings.extensionlessLanguage);
  if (mainEditor) {
    applyTheme(state.settings.theme);
    mainEditor.updateOptions({
      fontSize: state.settings.fontSize,
      wordWrap: state.settings.wordWrap,
      tabSize: state.settings.tabSize,
      minimap: { enabled: state.settings.minimap !== false },
      renderWhitespace: state.settings.renderWhitespace || 'selection',
    });
  }
  if (diffEditor) diffEditor.updateOptions({ fontSize: state.settings.fontSize });
  if (splitCtrl) {
    splitCtrl.updateOptions({
      fontSize: state.settings.fontSize,
      wordWrap: state.settings.wordWrap,
      tabSize: state.settings.tabSize,
      renderWhitespace: state.settings.renderWhitespace || 'selection',
    });
  }
  syncToolbar();
  if (navbar) navbar.setVisible(state.settings.showNavbar !== false);
  applyLanguageMappingsToOpenTabs();
}

async function loadWorkspaceOverrides(dir) {
  workspaceOverrides = dir ? (await fvs.getWorkspaceSettings(dir).catch(() => ({}))) || {} : {};
  applyEffectiveSettings();
}

async function setFolderBase(folder) {
  state.folder = folder;
  $('folder-name').textContent = folder.name;
  $('folder-name').title = folder.path;
  $('folder-name').classList.remove('hidden');
  $('sidebar-empty').classList.add('hidden');
  await tree.setRoot(folder);
  syncWatchedRoots();
  await loadWorkspaceOverrides(folder.path);
  setMessage(folder.path);
  renderRecent();
  quickOpen.invalidate();
  for (const t of state.tabs) ensureLsp(t);
  if (searchView.input.value) searchView.run(true);
  if (scm) scm.refresh();
}

/** 為尚未開啟的檔案建立「背景模型」（不顯示分頁），供移至定義、尋找參考使用 */
async function ensureShadowModels(uris) {
  await Promise.all(
    uris.map(async (u) => {
      const uri = monaco.Uri.parse(u);
      if (monaco.editor.getModel(uri)) return;
      try {
        const r = await fvs.readFile(uri.fsPath);
        if (r.error || monaco.editor.getModel(uri)) return;
        monaco.editor.createModel(r.text, languageOf(basename(uri.fsPath)), uri);
      } catch {
        /* 資料夾外的檔案無法讀取：略過 */
      }
    })
  );
}

function ensureLsp(tab) {
  if (!state.folder || !tab || tab.readOnly) return;
  lsp.ensureFor(tab.model.getLanguageId()).then(() => updateStatus());
}

async function chooseFolder() {
  const r = await fvs.openFolderDialog();
  if (r) await setFolder(r);
}

async function chooseFiles() {
  const list = await fvs.openFilesDialog();
  for (const f of list) await openFile(f, { preview: false });
}

// ---------------------------------------------------------------- 分頁

const basename = (p) => p.split(/[\\/]/).pop();
const isDirty = (t) => t.model.getAlternativeVersionId() !== t.savedAltId || t.metaDirty;

// 同一個檔案可同時出現在一般分頁與差異分頁：共用模型，用參考計數決定何時釋放
const modelRefs = new Map();
function retainModel(m) {
  modelRefs.set(m, (modelRefs.get(m) || 0) + 1);
  return m;
}
function releaseModel(m) {
  if (!m) return;
  const n = (modelRefs.get(m) || 1) - 1;
  if (n > 0) modelRefs.set(m, n);
  else {
    modelRefs.delete(m);
    if (!m.isDisposed()) m.dispose();
  }
}

/** 共用同一模型的分頁，存檔或重新載入後同步狀態 */
function syncSiblings(tab) {
  for (const t of state.tabs) {
    if (t === tab || t.model !== tab.model) continue;
    t.meta = tab.meta;
    t.savedAltId = tab.savedAltId;
    t.metaDirty = tab.metaDirty;
    t.externalChange = tab.externalChange;
  }
}

const fileTabOf = (path) => state.tabs.find((t) => !t.diff && samePath(t.path, path));

async function openFile(path, { preview = false, readOnly = false } = {}) {
  const existing = fileTabOf(path);
  if (existing) {
    if (!preview) existing.preview = false;
    activate(existing);
    return existing;
  }
  // 差異分頁已載入這個檔案：共用模型開一般分頁
  const fromDiff = state.tabs.find((t) => t.diff && !t.diff.virtual && samePath(t.path, path));
  if (fromDiff) {
    const tab = {
      path: fromDiff.path,
      name: basename(fromDiff.path),
      model: retainModel(fromDiff.model),
      viewState: null,
      meta: fromDiff.meta,
      savedAltId: fromDiff.savedAltId,
      metaDirty: fromDiff.metaDirty,
      preview,
      readOnly,
      externalChange: fromDiff.externalChange,
      symbols: [],
    };
    wireModel(tab);
    state.tabs.splice(state.tabs.indexOf(fromDiff) + 1, 0, tab);
    activate(tab);
    if (quickDiff) quickDiff.attach(tab);
    return tab;
  }

  let r;
  try {
    r = await fvs.readFile(path);
  } catch (e) {
    showError('無法開啟檔案', e);
    return null;
  }
  if (r.error === 'binary') {
    setMessage(`「${basename(path)}」是二進位檔，不在編輯器中開啟`);
    return null;
  }
  if (r.error === 'tooLarge') {
    await fvs.ask({ type: 'warning', buttons: ['確定'], message: '檔案太大，無法開啟', detail: `${(r.size / 1048576).toFixed(1)} MB` });
    return null;
  }

  const uri = monaco.Uri.file(path);
  monaco.editor.getModel(uri)?.dispose();
  const model = retainModel(monaco.editor.createModel(r.text, languageOf(basename(path)), uri));
  model.setEOL(r.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);

  // 套用 .editorconfig 規則（縮排樣式、Tab 大小）
  let ec = {};
  try {
    ec = (await fvs.getEditorConfig(path)) || {};
    const modelOpts = {};
    if (typeof ec.insertSpaces === 'boolean') modelOpts.insertSpaces = ec.insertSpaces;
    if (typeof ec.tabSize === 'number') { modelOpts.tabSize = ec.tabSize; modelOpts.indentSize = ec.tabSize; }
    if (Object.keys(modelOpts).length) model.updateOptions(modelOpts);
  } catch {
    /* 略過 */
  }

  /** @type {Tab} */
  const tab = {
    path,
    name: basename(path),
    model,
    viewState: null,
    meta: pickMeta(r),
    editorConfig: ec,
    savedAltId: model.getAlternativeVersionId(),
    metaDirty: false,
    preview,
    readOnly,
    externalChange: false,
    symbols: [],
  };
  wireModel(tab);

  // 預覽分頁只保留一個：新的預覽取代舊的（舊的沒修改過才取代）
  let insertAt = state.tabs.length;
  if (preview) {
    const old = state.tabs.find((t) => t.preview && !isDirty(t));
    if (old) {
      insertAt = state.tabs.indexOf(old);
      disposeTab(old);
    }
  }
  state.tabs.splice(insertAt, 0, tab);
  activate(tab);
  ensureLsp(tab);
  if (panel) applyBuildMarkers(panel.all());
  if (quickDiff) quickDiff.attach(tab);
  return tab;
}

/** 開啟檔案並選取指定位置（搜尋結果、快速開檔用） */
async function openAt(path, line, col = 1, len = 0, preview = false) {
  const tab = await openFile(path, { preview });
  if (!tab) return null;
  const range = new monaco.Range(line, col, line, col + len);
  editor.setSelection(range);
  editor.revealRangeInCenterIfOutsideViewport(range);
  if (!preview) editor.focus();
  return tab;
}

function gotoLine(line, col = 1) {
  if (!state.active) return;
  const pos = { lineNumber: line, column: col };
  editor.setPosition(pos);
  editor.revealPositionInCenter(pos);
  editor.focus();
}

/** 模型事件：內容變更 → 未儲存標記、大綱；語言變更 → LSP */
function wireModel(tab) {
  const model = tab.model;
  model.onDidChangeContent(() => {
    if (tab.model !== model) return;
    if (tab.preview) tab.preview = false;
    refreshDirty(tab);
    if (tab === state.active) outline.setTab(tab);
    if (webDesigner) webDesigner.scheduleRender(tab);
    scheduleAutoSave(tab);
  });
  model.onDidChangeLanguage(() => {
    if (tab.model !== model) return;
    if (tab === state.active) outline.setTab(tab, true);
    ensureLsp(tab);
  });
}

/** 檔案改名或搬移後，已開啟的分頁跟著換路徑（未儲存的修改會保留） */
async function retargetTabs(pairs) {
  const sep = pathSep();
  closeTabsUnder(pairs.map((p) => p[0]), { diffOnly: true });
  for (const t of [...state.tabs]) {
    let np = null;
    for (const [a, b] of pairs) {
      if (samePath(t.path, a)) np = b;
      else if (t.path.toLowerCase().startsWith(a.toLowerCase() + sep)) np = b + t.path.slice(a.length);
      if (np) break;
    }
    if (!np) continue;
    const dirty = isDirty(t);
    const wasActive = t === state.active;
    const vs = wasActive ? editor.saveViewState() : t.viewState;
    let text = t.model.getValue();
    let meta = t.meta;
    let eol = t.model.getEOL();
    if (!dirty) {
      // 沒有修改：從磁碟重新讀（類別名稱、package 宣告可能已更新）
      try {
        const r = await fvs.readFile(np, t.meta.guessed ? undefined : t.meta.encoding);
        if (!r.error) {
          text = r.text;
          meta = pickMeta(r);
          eol = r.eol;
        }
      } catch {
        /* 讀不到就沿用 */
      }
    }
    const old = t.model;
    const uri = monaco.Uri.file(np);
    monaco.editor.getModel(uri)?.dispose();
    const model = monaco.editor.createModel(text, languageOf(basename(np)), uri);
    model.setEOL(eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    t.model = model;
    t.path = np;
    t.name = basename(np);
    t.meta = { ...meta };
    if (dirty) {
      t.metaDirty = true;
      try {
        t.meta.mtimeMs = (await fvs.stat(np)).mtimeMs;
      } catch {
        /* 忽略 */
      }
    }
    t.savedAltId = model.getAlternativeVersionId();
    retainModel(model);
    wireModel(t);
    if (quickDiff) quickDiff.detach(t);
    if (wasActive) {
      editor.setModel(model);
      if (vs) editor.restoreViewState(vs);
    } else t.viewState = vs;
    releaseModel(old);
    ensureLsp(t);
    if (quickDiff) quickDiff.attach(t);
  }
  renderTabs();
  updateStatus();
  reportDirty();
  if (state.active) outline.setTab(state.active, true);
}

/** 刪除後關閉相關分頁（不詢問） */
function closeTabsUnder(paths, { diffOnly = false } = {}) {
  const sep = pathSep();
  for (const t of [...state.tabs]) {
    if (diffOnly && !t.diff) continue;
    if (!paths.some((p) => samePath(t.path, p) || t.path.toLowerCase().startsWith(p.toLowerCase() + sep))) continue;
    const i = state.tabs.indexOf(t);
    const wasActive = state.active === t;
    disposeTab(t);
    if (wasActive) {
      state.active = null;
      activate(state.tabs[Math.min(i, state.tabs.length - 1)] || null);
    }
  }
  renderTabs();
  reportDirty();
}

// ---------------------------------------------------------------- Git（第 6 階段）

/**
 * 開啟差異比較分頁
 * @param {{path:string, group?:string, letter?:string, x?:string, ref?:string, refLabel?:string, orig?:string, origPath?:string}} item
 */
const uriPath = (p) => {
  const s = p.replace(/\\/g, '/');
  return s.startsWith('/') ? s : '/' + s;
};

async function openDiff(item) {
  const st = gitState;
  if (!st || !st.root) return;
  const staged = item.group === 'staged';
  const key = `${item.ref || (staged ? 'staged' : 'work')}|${item.path}`;
  const existing = state.tabs.find((t) => t.diff && t.diff.key === key);
  if (existing) {
    activate(existing);
    return existing;
  }
  const fileTab = fileTabOf(item.path);
  const encoding = fileTab ? fileTab.meta.encoding : undefined;
  const lang = languageOf(basename(item.path));
  const show = (ref, file = item.path) => fvs.git('show', { root: st.root, file, ref, encoding }).catch(() => ({ exists: false, text: '' }));
  const deleted = item.letter === 'D';
  let originalRef;
  let label;
  let title;
  if (item.ref) {
    originalRef = item.ref;
    label = item.refLabel || item.ref.slice(0, 7);
    title = `${item.refLabel || item.ref.slice(0, 7)} ↔ 工作樹`;
  } else if (staged) {
    originalRef = 'HEAD';
    label = '已暫存';
    title = 'HEAD ↔ 暫存區';
  } else {
    originalRef = 'INDEX';
    label = deleted ? '已刪除' : '工作樹';
    title = '暫存區 ↔ 工作樹';
  }
  const orig = await show(originalRef, staged && item.origPath ? item.origPath : item.path);
  if (orig.binary) {
    setMessage('二進位檔無法比較差異');
    return null;
  }
  const originalModel = monaco.editor.createModel(orig.text, lang, monaco.Uri.from({ scheme: 'git-orig', path: uriPath(item.path), query: `${originalRef}#${Date.now()}` }));

  let tab;
  if (staged || deleted) {
    // 右側也是唯讀的虛擬內容（暫存區或空白）
    const right = deleted && !staged ? { text: '' } : staged && item.letter === 'D' ? { text: '' } : await show('INDEX');
    const model = retainModel(monaco.editor.createModel(right.text || '', lang, monaco.Uri.from({ scheme: 'git-index', path: uriPath(item.path), query: String(Date.now()) })));
    tab = { path: item.path, name: basename(item.path), model, viewState: null, meta: fileTab ? fileTab.meta : { encoding: orig.encoding || 'utf8', encodingLabel: encodingLabel(orig.encoding || 'utf8'), bom: false, eol: orig.eol || '\n' }, savedAltId: model.getAlternativeVersionId(), metaDirty: false, preview: true, readOnly: true, externalChange: false, symbols: [] };
    tab.diff = { key, original: originalModel, virtual: true, label, title, ref: originalRef, staged, item, missing: deleted };
  } else {
    // 右側是工作樹的檔案：與一般分頁共用模型，可以直接編輯、存檔
    let model;
    let meta;
    let savedAltId;
    let metaDirty = false;
    if (fileTab) {
      model = retainModel(fileTab.model);
      meta = fileTab.meta;
      savedAltId = fileTab.savedAltId;
      metaDirty = fileTab.metaDirty;
    } else {
      let r;
      try {
        r = await fvs.readFile(item.path);
      } catch (e) {
        showError('無法開啟檔案', e);
        originalModel.dispose();
        return null;
      }
      if (r.error) {
        originalModel.dispose();
        setMessage('這個檔案無法比較差異');
        return null;
      }
      const uri = monaco.Uri.file(item.path);
      monaco.editor.getModel(uri)?.dispose();
      model = retainModel(monaco.editor.createModel(r.text, lang, uri));
      model.setEOL(r.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      meta = pickMeta(r);
      savedAltId = model.getAlternativeVersionId();
      // 以工作檔偵測到的編碼重新取得原始內容（Big5 檔案）
      if (orig.encoding !== meta.encoding) {
        const again = await fvs.git('show', { root: st.root, file: item.path, ref: originalRef, encoding: meta.encoding }).catch(() => null);
        if (again && again.exists) originalModel.setValue(again.text);
      }
    }
    tab = { path: item.path, name: basename(item.path), model, viewState: null, meta, savedAltId, metaDirty, preview: true, readOnly: false, externalChange: false, symbols: [] };
    tab.diff = { key, original: originalModel, virtual: false, label, title, ref: originalRef, staged: false, item };
    wireModel(tab);
    if (!fileTab) ensureLsp(tab);
  }
  // 差異分頁也當預覽：取代上一個沒修改過的預覽差異分頁
  let insertAt = state.tabs.length;
  const old = state.tabs.find((t) => t.diff && t.preview && !(isDirty(t) && !state.tabs.some((o) => o !== t && o.model === t.model)));
  if (old) {
    insertAt = state.tabs.indexOf(old);
    disposeTab(old);
  }
  state.tabs.splice(insertAt, 0, tab);
  activate(tab);
  return tab;
}

/** Git 狀態改變後更新差異分頁左側（與虛擬右側）的內容 */
async function refreshDiffTabs() {
  const st = gitState;
  if (!st || !st.root) return;
  for (const t of state.tabs.filter((x) => x.diff)) {
    const d = t.diff;
    const file = d.staged && d.item.origPath ? d.item.origPath : t.path;
    const r = await fvs.git('show', { root: st.root, file, ref: d.ref, encoding: t.meta.encoding }).catch(() => null);
    if (r && !r.binary && r.text !== d.original.getValue()) d.original.setValue(r.text);
    if (d.virtual && d.staged) {
      const idx = await fvs.git('show', { root: st.root, file: t.path, ref: 'INDEX', encoding: t.meta.encoding }).catch(() => null);
      if (idx && idx.text !== t.model.getValue()) t.model.setValue(idx.text);
    }
  }
}

function onGitStatus(st) {
  gitState = st;
  setGitDecorations(decorationsOf(st), state.platform);
  updateBranchStatus();
  if (quickDiff) quickDiff.refreshAll();
  refreshDiffTabs();
}

function updateBranchStatus() {
  const el = $('sb-branch');
  const st = gitState;
  if (!st || !st.root) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const name = st.detached ? (st.oid || '').slice(0, 8) : st.branch || '(無分支)';
  const sync = st.upstream ? ` ${st.behind ? `${st.behind}↓ ` : ''}${st.ahead ? `${st.ahead}↑` : ''}` : '';
  const dirty = st.files.length ? '*' : '';
  el.innerHTML = `<i class="codicon codicon-git-branch"></i> ${name.replace(/[&<>]/g, '')}${dirty}${sync}`;
  el.title = `Git 分支：${name}${st.upstream ? `（追蹤 ${st.upstream}）` : ''}\n點選切換分支`;
}

/** 點選左側變更標記：還原或檢視這段變更 */
async function quickDiffMenu(tab, mark) {
  const orig = quickDiff.originalOf(tab, mark);
  const kind = { added: '新增', modified: '修改', deleted: '刪除' }[mark.type];
  const preview = orig.slice(0, 6).map((l) => (l.length > 60 ? l.slice(0, 60) + '…' : l));
  const items = [
    { id: 'revert', label: `還原這段${kind}（${mark.type === 'added' ? `移除 ${mark.hunk.modCount} 行` : `恢復 ${orig.length} 行`}）` },
    { id: 'diff', label: '開啟變更' },
  ];
  if (preview.length) {
    items.push({ type: 'separator' });
    items.push({ label: '原本的內容：', enabled: false });
    for (const l of preview) items.push({ label: '　' + (l || ' '), enabled: false });
    if (orig.length > 6) items.push({ label: `　…（共 ${orig.length} 行）`, enabled: false });
  }
  const id = await fvs.popupMenu(items);
  if (id === 'revert') quickDiff.revert(tab, mark);
  else if (id === 'diff') {
    const f = gitState && gitState.files.find((x) => samePath(x.path, tab.path));
    openDiff({ path: tab.path, group: 'changes', letter: f ? f.y : 'M', x: f ? f.x : '.' });
  }
}

// ---------------------------------------------------------------- 偵錯（第 6 階段）

let lastDebugTarget = null;

/** 決定要偵錯什麼：目前的 .js 檔、.NET 啟始專案／目前檔案所屬專案、npm 專案的進入點 */
function resolveDebugTarget({ fileOnly = false } = {}) {
  const t = state.active && !state.active.diff ? state.active : null;
  const ext = t ? t.path.split('.').pop().toLowerCase() : '';
  const jsFile = t && ['js', 'mjs', 'cjs'].includes(ext);
  if (fileOnly) return jsFile ? { kind: 'nodeFile', path: t.path, name: t.name } : { error: '「偵錯目前的檔案」目前支援 JavaScript（.js、.mjs、.cjs）檔案' };
  let proj = t ? projectForFile(t.path) : null;
  if (jsFile && (!proj || !isMsbuildNode(proj))) return { kind: 'nodeFile', path: t.path, name: t.name, dir: proj && proj.dir };
  if (!proj || !(isMsbuildNode(proj) || proj.kind === 'npm')) proj = startupProject() || proj || projectNodes().find((n) => isMsbuildNode(n) && /exe/i.test(n.outputType || ''));
  if (proj && isMsbuildNode(proj)) return { kind: 'dotnet', project: proj, name: proj.name };
  if (proj && proj.kind === 'npm') return { kind: 'npm', project: proj, name: proj.name };
  return { error: '找不到可以偵錯的對象：請開啟 .js 檔，或在方案總管把 .NET 主程式專案「設定為啟始專案」' };
}

function updateDebugTarget() {
  const el = $('dbg-target');
  if (!el || !debugView) return;
  if (debugView.active) {
    el.textContent = debugView.config ? `偵錯中：${debugView.config.name || ''}` : '';
    return;
  }
  const t = resolveDebugTarget();
  el.textContent = t.error ? '請開啟 .js 檔或設定啟始專案' : `對象：${t.kind === 'dotnet' ? `${t.name}（.NET）` : t.kind === 'npm' ? `${t.name}（npm 專案）` : t.name}`;
  el.title = t.error || '';
}

async function npmEntry(proj) {
  try {
    const r = await fvs.readFile(proj.path);
    const pkg = JSON.parse(r.text);
    const start = pkg.scripts && pkg.scripts.start;
    const m = start && /^\s*node\s+(?:--\S+\s+)*([^\s&|;]+)/.exec(start);
    const rel = (m && m[1]) || pkg.main || 'index.js';
    const sep = proj.dir.includes('\\') ? '\\' : '/';
    return proj.dir + sep + rel.replace(/^\.\//, '').replace(/[\\/]/g, sep);
  } catch {
    return null;
  }
}

/** 準備偵錯設定（.NET 先建置） */
async function prepareDebug(target) {
  if (target.kind === 'nodeFile') {
    return { type: 'node', name: target.name, program: target.path, cwd: target.dir || target.path.slice(0, Math.max(target.path.lastIndexOf('/'), target.path.lastIndexOf('\\'))) };
  }
  if (target.kind === 'npm') {
    const entry = await npmEntry(target.project);
    if (!entry) return { error: '無法從 package.json 判斷進入點（main 或 start 指令碼）' };
    return { type: 'node', name: target.name, program: entry, cwd: target.project.dir };
  }
  if (target.kind === 'dotnet') {
    const p = target.project;
    if (p.sdk === false || /^v\d|^net4\d/.test(p.framework || '')) return { error: `「${p.name}」是 .NET Framework 專案，偵錯工具（netcoredbg）只支援 .NET Core／.NET 5 以上。請改用「啟動但不偵錯」（Ctrl+F5），或在 Windows 的 Visual Studio 偵錯。` };
    if (!/exe/i.test(p.outputType || '')) return { error: `「${p.name}」是類別庫，無法直接執行。請把主程式專案設定為啟始專案。` };
    const r = await runBuildTask('build', p);
    if (!r || r.code !== 0) return { error: '建置失敗，無法開始偵錯', silent: true };
    const tp = await fvs.dotnetTarget(p.path, state.settings.buildConfig || 'Debug');
    if (tp.error || !tp.targetPath) return { error: `找不到建置結果：${tp.error || ''}` };
    return { type: 'coreclr', name: p.name, program: tp.targetPath, cwd: p.dir };
  }
  return { error: '不支援的偵錯對象' };
}

async function startDebugging({ fileOnly = false, target = null } = {}) {
  const tgt = target || resolveDebugTarget({ fileOnly });
  if (tgt.error) {
    setMessage(tgt.error);
    await fvs.ask({ type: 'info', buttons: ['確定'], message: '無法開始偵錯', detail: tgt.error });
    return;
  }
  await saveAll();
  setMessage(`準備偵錯 ${tgt.name}…`);
  const config = await prepareDebug(tgt);
  if (config.error) {
    setMessage(config.error);
    if (!config.silent) await fvs.ask({ type: 'info', buttons: ['確定'], message: '無法開始偵錯', detail: config.error });
    return;
  }
  lastDebugTarget = tgt;
  const r = await debugView.start(config);
  if (r && r.code === 'NO_NETCOREDBG') await askNetcoredbg(tgt);
  updateDebugTarget();
}

async function askNetcoredbg(retryTarget) {
  const mac = state.platform === 'darwin';
  const c = await fvs.ask({
    type: 'question',
    buttons: ['選擇 netcoredbg…', '開啟下載頁面', '取消'],
    cancelId: 2,
    message: '需要 .NET 偵錯工具 netcoredbg',
    detail:
      'VB.NET／C# 的偵錯使用開放原始碼的 netcoredbg（Samsung，MIT 授權）。\n\n' +
      (mac
        ? 'macOS：Apple Silicon（M 系列）請使用社群編譯的 arm64 版本（例如 GitHub 上的 netcoredbg-macOS-arm64），Intel Mac 可用官方 osx-amd64 版本。解壓縮後選擇其中的 netcoredbg 檔案。\n（第一次執行若被系統擋下，請在「系統設定 → 隱私權與安全性」允許。）'
        : 'Windows：下載官方 netcoredbg-win64.zip，解壓縮後選擇其中的 netcoredbg.exe。') +
      '\n\n也可以放在 PATH 中，或使用者資料夾的 netcoredbg 子資料夾，會自動找到。',
  });
  if (c === 0) {
    const files = await fvs.pickFiles({ title: '選擇 netcoredbg' });
    if (!files.length) return;
    await updateSetting({ netcoredbgPath: files[0] });
    if (retryTarget) await startDebugging({ target: retryTarget });
  } else if (c === 1) {
    window.open(mac ? 'https://github.com/Cliffback/netcoredbg-macOS-arm64.nvim/releases' : 'https://github.com/Samsung/netcoredbg/releases');
  }
}

async function debugCommand(arg) {
  switch (arg) {
    case 'start':
      if (debugView.active) return debugView.control('continue');
      return startDebugging();
    case 'startFile':
      return startDebugging({ fileOnly: true });
    case 'stop':
      if (debugView.active) return debugView.stop();
      return panel.stopAll();
    case 'restart':
      if (debugView.active) await debugView.stop();
      return startDebugging(lastDebugTarget ? { target: lastDebugTarget } : {});
    case 'pause':
    case 'next':
    case 'stepIn':
    case 'stepOut':
      if (!debugView.active) return setMessage('沒有進行中的偵錯（按 F5 開始）');
      return debugView.control(arg);
    case 'toggleBreakpoint': {
      const m = editor.getModel();
      if (!m || m.uri.scheme !== 'file') return;
      debugView.toggle(m, editor.getPosition().lineNumber);
      return;
    }
    case 'clearBreakpoints':
      return debugView.clearAll();
    case 'netcoredbg':
      return askNetcoredbg(null);
  }
}

// ---------------------------------------------------------------- 建置與執行（第 5 階段）

function solutionForNode(node) {
  let p = node;
  while (p && p.t !== 'solution') p = p.parent;
  return p || null;
}

function projectNodes(solNode = null) {
  const out = [];
  const walk = (n) => {
    if (n.t === 'project' && !n.missing) out.push(n);
    for (const c of n.children || []) if (c.t === 'project' || c.t === 'sfolder') walk(c);
  };
  const roots = solNode ? [solNode] : state.solutions.length ? state.solutions.map((s) => s.solution) : state.project ? [state.project] : [];
  for (const root of roots) for (const c of root.children || []) walk(c);
  return out;
}

function projectForFile(p) {
  let best = null;
  for (const n of projectNodes()) {
    if (n.dir && (p.startsWith(n.dir + '/') || p.startsWith(n.dir + '\\')) && (!best || n.dir.length > best.dir.length)) best = n;
  }
  return best;
}

const isMsbuildNode = (n) => !!(n && /proj$/i.test(n.path || ''));

function startupProject(solNode = null) {
  const sol = solNode || (state.active && solutionForNode(projectForFile(state.active.path))) || state.project;
  if (!sol || sol.t !== 'solution') return null;
  const saved = (state.settings.startupProjects || {})[sol.path];
  const list = projectNodes(sol).filter(isMsbuildNode);
  return list.find((n) => n.path === saved) || list.find((n) => /exe/i.test(n.outputType || '')) || null;
}

function targetFromProject(n, config) {
  if (isMsbuildNode(n)) return { kind: 'msbuild', path: n.path, sdk: n.sdk, outputType: n.outputType, config, name: n.name };
  return { kind: n.kind, path: n.path, dir: n.dir, activeFile: state.active && state.active.path, name: n.name };
}

function targetFromSolution(sol, config) {
  if (sol.projectOnly && sol.children[0]) return targetFromProject(sol.children[0], config);
  const st = startupProject(sol);
  return {
    kind: 'solution',
    path: sol.path,
    config,
    name: sol.name,
    hasOldStyle: projectNodes(sol).some((n) => isMsbuildNode(n) && n.sdk === false),
    startup: st && { path: st.path, sdk: st.sdk, outputType: st.outputType, name: st.name },
  };
}

/** 決定建置 / 執行的對象：方案 → 目前檔案所屬專案 → 目前檔案 */
function buildTarget(node) {
  const config = state.settings.buildConfig || 'Debug';
  if (node && node.t === 'solution') return targetFromSolution(node, config);
  if (node) return targetFromProject(node, config);
  const active = state.active && !state.active.readOnly ? state.active.path : null;
  const activeProj = active ? projectForFile(active) : null;
  const activeSol = (activeProj && solutionForNode(activeProj)) || state.project;
  if (activeSol && activeSol.t === 'solution') return targetFromSolution(activeSol, config);
  const pn = activeProj || projectNodes()[0];
  if ((pn && pn.kind !== undefined) || isMsbuildNode(pn)) return targetFromProject(pn, config);
  if (active) return { kind: 'file', path: active };
  return null;
}

const TASK_NAMES = { build: '建置', rebuild: '重建', clean: '清除', run: '執行', test: '測試' };

async function runBuildTask(id, node) {
  const target = buildTarget(node);
  let task = null;
  if (target) task = (await fvs.listTasks(target)).find((t) => t.id === id);
  // 專案沒有對應工作時，改用目前檔案（例如單一 .js / .php / .java）
  if (!task && state.active && (id === 'run' || id === 'build')) {
    const ft = await fvs.listTasks({ kind: 'file', path: state.active.path });
    task = ft.find((t) => (id === 'run' ? t.id === 'run' : t.group === 'build'));
  }
  if (!task) {
    if (id === 'run' && target && (target.kind === 'solution' || target.kind === 'msbuild')) {
      setMessage('沒有可執行的專案：請在方案總管對主程式專案按右鍵 →「設定為啟始專案」（輸出類型需為 Exe / WinExe）');
    } else setMessage(`沒有可用的「${TASK_NAMES[id] || id}」工作`);
    return null;
  }
  return runTaskObj(task);
}

async function runTaskObj(task, { noSave = false } = {}) {
  if (!noSave) await saveAll(); // 同 Visual Studio：建置、執行前先存檔
  if (task.terminal) {
    await panel.newTerminal({ cwd: task.cwd, cmd: task.cmd, title: task.label, matchProblems: true });
    return null;
  }
  setBuildStatus(`${task.label}…`);
  const r = await panel.runTask(task);
  setBuildStatus(null);
  if (r.errors) {
    panel.show('problems');
    setMessage(`${task.label}失敗：${r.errors} 個錯誤${r.warnings ? `，${r.warnings} 個警告` : ''}`);
  } else {
    setMessage(r.code === 0 ? `${task.label}成功${r.warnings ? `（${r.warnings} 個警告）` : ''}` : `${task.label}結束（代碼 ${r.code}）`);
  }
  return r;
}

async function runCurrentFile(kind = 'run') {
  if (!state.active) return setMessage('請先開啟檔案');
  const ft = await fvs.listTasks({ kind: 'file', path: state.active.path });
  const task = ft.find((t) => (kind === 'run' ? t.id === 'run' : t.group === 'build'));
  if (!task) return setMessage(`「${state.active.name}」沒有可${kind === 'run' ? '執行' : '檢查'}的方式`);
  return runTaskObj(task);
}

async function pickTask(node) {
  const target = buildTarget(node);
  const list = target ? await fvs.listTasks(target) : [];
  const fileTasks = !node && state.active ? await fvs.listTasks({ kind: 'file', path: state.active.path }) : [];
  const all = [...list.map((t) => ({ ...t, src: target.name || '' })), ...fileTasks.map((t) => ({ ...t, src: '目前檔案' }))];
  if (!all.length) return setMessage('沒有可執行的工作');
  const v = await openDialog({
    title: '執行工作',
    fields: [{ id: 't', type: 'list', label: target ? `對象：${target.name || target.path}` : '', value: '0', options: all.map((t, i) => ({ value: String(i), label: t.label, desc: t.detail || t.src })) }],
    okLabel: '執行',
  });
  if (v) runTaskObj(all[+v.t]);
}

/** npm / composer 指令碼節點 */
async function runScript(node) {
  let proj = node.parent;
  while (proj && proj.t !== 'project') proj = proj.parent;
  if (!proj) return;
  const tasks = await fvs.listTasks(targetFromProject(proj));
  const name = node.name;
  const task = tasks.find((t) => t.id === `script:${name}`) || tasks.find((t) => t.cmd.endsWith(` ${name}`) || (name === 'start' && t.id === 'run') || (name === 'build' && t.id === 'build') || (name === 'test' && t.id === 'test'));
  if (task) runTaskObj(task);
}

function setStartupProject(node) {
  const sol = solutionForNode(node) || state.project;
  if (!sol || sol.t !== 'solution') return;
  const map = { ...(state.settings.startupProjects || {}), [sol.path]: node.path };
  updateSetting({ startupProjects: map });
  state.settings.startupProjects = map;
  syncStartupProjects();
  slnTree.render();
  setMessage(`啟始專案：${node.name}`);
}

function setBuildStatus(text) {
  $('sb-build').innerHTML = text ? `<i class="codicon codicon-sync codicon-modifier-spin"></i> ${text.replace(/[<>&]/g, '')}` : '';
}

function updateConfigStatus() {
  const el = $('sb-config');
  const show = state.project && state.project.t === 'solution';
  el.textContent = show ? state.settings.buildConfig || 'Debug' : '';
}

/** 建置錯誤標在編輯器上（紅色波浪線） */
let markedModels = new Set();
function applyBuildMarkers(all) {
  const byFile = new Map();
  for (const p of all) {
    if (!p.file || !p.line) continue;
    const k = p.file.toLowerCase();
    if (!byFile.has(k)) byFile.set(k, []);
    byFile.get(k).push(p);
  }
  const now = new Set();
  for (const m of monaco.editor.getModels()) {
    if (m.uri.scheme !== 'file') continue;
    const list = byFile.get(m.uri.fsPath.toLowerCase());
    if (list) {
      monaco.editor.setModelMarkers(
        m,
        'build',
        list.map((p) => ({
          severity: p.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
          message: p.message,
          code: p.code || undefined,
          source: p.source,
          startLineNumber: p.line,
          startColumn: p.col || 1,
          endLineNumber: p.line,
          endColumn: m.getLineMaxColumn(Math.min(p.line, m.getLineCount())),
        }))
      );
      now.add(m);
    } else if (markedModels.has(m)) monaco.editor.setModelMarkers(m, 'build', []);
  }
  markedModels = now;
}

function updateProblemStatus(errs, warns) {
  $('sb-problems').innerHTML = state.folder || errs || warns ? `<i class="codicon codicon-error"></i>${errs}<i class="codicon codicon-warning"></i>${warns}` : '';
}

async function afterExplorerChange() {
  await reloadProjectView();
  await tree.refresh();
  quickOpen.invalidate();
  await checkExternalChanges();
  if (scm) scm.schedule();
}

function pickMeta(r) {
  return {
    encoding: r.encoding,
    encodingLabel: r.encodingLabel,
    bom: r.bom,
    guessed: r.guessed,
    eol: r.eol,
    mixedEol: r.mixedEol,
    mtimeMs: r.mtimeMs,
  };
}

function activate(tab) {
  const prev = state.active;
  if (prev && prev !== tab && state.tabs.includes(prev)) {
    prev.viewState = prev.diff ? diffEditor.saveViewState() : mainEditor.saveViewState();
    if (state.settings.autoSave === 'onFocusChange' && isDirty(prev)) {
      saveTab(prev, { silentAutoSave: true });
    }
  }
  state.active = tab;
  const isDiff = !!(tab && tab.diff);
  $('editor-panes').classList.toggle('hidden', isDiff);
  $('diff-host').classList.toggle('hidden', !isDiff);
  if (tab && isDiff) {
    const de = ensureDiffEditor();
    mainEditor.setModel(null);
    de.setModel({ original: tab.diff.original, modified: tab.model });
    de.getModifiedEditor().updateOptions({ readOnly: !!tab.diff.virtual || !!tab.readOnly });
    editor = de.getModifiedEditor();
    $('diff-title').textContent = tab.diff.title;
    $('diff-count').textContent = '';
    if (tab.viewState) de.restoreViewState(tab.viewState);
    else setTimeout(() => state.active === tab && de.goToDiff('next'), 300);
    editor.focus();
  } else if (tab) {
    if (diffEditor) diffEditor.setModel(null);
    editor = mainEditor;
    editor.setModel(tab.model);
    editor.updateOptions({ readOnly: !!tab.readOnly });
    if (tab.viewState) editor.restoreViewState(tab.viewState);
    editor.focus();
  } else {
    if (diffEditor) diffEditor.setModel(null);
    editor = mainEditor;
    editor.setModel(null);
  }
  if (tab && !(tab.diff && tab.diff.virtual)) {
    if (state.explorerMode === 'project') slnTree.reveal(tab.path);
    else tree.reveal(tab.path);
    if (!tab.diff) state.recent = [tab.path, ...state.recent.filter((p) => !samePath(p, tab.path))].slice(0, 50);
  }
  outline.setTab(tab, true);
  if (navbar) {
    const proj = tab && !tab.diff ? projectForFile(tab.path) : null;
    navbar.setTab(tab, proj ? proj.name : '其他檔案', tab?.symbols || []);
    if (tab && !tab.diff && editor.getPosition()) navbar.updateCursor(editor.getPosition().lineNumber);
  }
  if (webDesigner) webDesigner.setTab(tab);
  renderTabs();
  updateStatus();
  scheduleSaveSession();
  if (state.view === 'debug') updateDebugTarget();
}

function disposeTab(tab) {
  const i = state.tabs.indexOf(tab);
  if (i >= 0) state.tabs.splice(i, 1);
  if (splitCtrl && splitCtrl.tab === tab) closeSplit();
  if (quickDiff) quickDiff.detach(tab);
  if (tab.diff) {
    if (state.active === tab && diffEditor) diffEditor.setModel(null);
    tab.diff.original.dispose();
  }
  releaseModel(tab.model);
}

async function closeTab(tab) {
  if (!tab) return true;
  const shared = state.tabs.some((t) => t !== tab && t.model === tab.model);
  if (isDirty(tab) && !shared && !(tab.diff && tab.diff.virtual)) {
    const choice = await fvs.ask({
      type: 'warning',
      buttons: ['儲存', '不要儲存', '取消'],
      cancelId: 2,
      message: `要儲存「${tab.name}」的變更嗎？`,
      detail: '若不儲存，您的變更將會遺失。',
    });
    if (choice === 2) return false;
    if (choice === 0 && !(await saveTab(tab))) return false;
  }
  const i = state.tabs.indexOf(tab);
  const wasActive = state.active === tab;
  disposeTab(tab);
  if (wasActive) {
    state.active = null;
    activate(state.tabs[Math.min(i, state.tabs.length - 1)] || null);
  } else {
    renderTabs();
    scheduleSaveSession();
  }
  reportDirty();
  return true;
}

async function closeOtherTabs(keepTab) {
  for (const t of [...state.tabs]) {
    if (t === keepTab || t.pinned) continue;
    if (!(await closeTab(t))) return false;
  }
  return true;
}

async function closeTabsToRight(tab) {
  const idx = state.tabs.indexOf(tab);
  if (idx < 0) return true;
  for (const t of [...state.tabs.slice(idx + 1)]) {
    if (t.pinned) continue;
    if (!(await closeTab(t))) return false;
  }
  return true;
}

async function closeAllTabs() {
  for (const t of [...state.tabs]) {
    if (!(await closeTab(t))) return false;
  }
  return true;
}

function togglePinTab(tab) {
  if (!tab) return;
  tab.pinned = !tab.pinned;
  if (tab.pinned) tab.preview = false;
  // 釘選分頁固定排在左側
  const pinned = state.tabs.filter((t) => t.pinned);
  const normal = state.tabs.filter((t) => !t.pinned);
  state.tabs = [...pinned, ...normal];
  renderTabs();
  scheduleSaveSession();
}

async function tabContextMenu(tab) {
  const idx = state.tabs.indexOf(tab);
  const hasRight = idx >= 0 && state.tabs.slice(idx + 1).some((t) => !t.pinned);
  const hasOthers = state.tabs.some((t) => t !== tab && !t.pinned);
  const isMacPlatform = state.platform === 'darwin';
  const items = [
    { id: 'pin', label: tab.pinned ? '取消釘選' : '釘選分頁' },
    ...(!tab.diff ? [{ id: 'split', label: '在右側分割開啟' }] : []),
    { type: 'separator' },
    { id: 'close', label: '關閉' },
    { id: 'closeOthers', label: '關閉其他分頁', enabled: hasOthers },
    { id: 'closeRight', label: '關閉右側分頁', enabled: hasRight },
    { id: 'closeAll', label: '關閉全部分頁' },
    { type: 'separator' },
    { id: 'copyPath', label: '複製完整路徑' },
    { id: 'reveal', label: isMacPlatform ? '在 Finder 中顯示' : '在檔案總管中顯示' },
  ];
  const id = await fvs.popupMenu(items);
  if (id === 'pin') togglePinTab(tab);
  else if (id === 'split') openInSplit(tab);
  else if (id === 'close') closeTab(tab);
  else if (id === 'closeOthers') closeOtherTabs(tab);
  else if (id === 'closeRight') closeTabsToRight(tab);
  else if (id === 'closeAll') closeAllTabs();
  else if (id === 'copyPath') fvs.copyText(tab.path);
  else if (id === 'reveal') fvs.reveal(tab.path);
}

function nextTab(dir) {
  if (state.tabs.length < 2) return;
  const i = state.tabs.indexOf(state.active);
  activate(state.tabs[(i + dir + state.tabs.length) % state.tabs.length]);
}

let dragTab = null;
function renderTabs() {
  const box = $('tabs');
  box.replaceChildren();
  for (const t of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (t === state.active ? ' active' : '') + (isDirty(t) ? ' dirty' : '') + (t.pinned ? ' pinned' : '');
    el.title = t.diff ? `${t.path}（${t.diff.title}）` : t.path;
    el.draggable = true;
    if (t.pinned) {
      const pin = document.createElement('i');
      pin.className = 'codicon codicon-pinned tab-pin';
      pin.title = '已釘選（點右鍵可取消釘選）';
      el.appendChild(pin);
    }
    const label = document.createElement('span');
    label.className = 'tab-label';
    label.textContent = t.name;
    if (t.diff) {
      const d = document.createElement('span');
      d.className = 'tab-sub';
      d.textContent = t.diff.label;
      label.prepend(Object.assign(document.createElement('i'), { className: 'codicon codicon-diff tab-diff-icon' }));
      label.appendChild(d);
    }
    if (t.preview) label.style.fontStyle = 'italic';
    const close = document.createElement('span');
    close.className = 'tab-close';
    close.innerHTML = '<i class="codicon codicon-close"></i>';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(t);
    });
    el.append(label, close);
    el.addEventListener('click', () => activate(t));
    el.addEventListener('dblclick', () => {
      t.preview = false;
      renderTabs();
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      tabContextMenu(t);
    });
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) closeTab(t);
    });
    // 拖曳排序（釘選與一般分頁各自區段內排序）
    el.addEventListener('dragstart', (e) => {
      dragTab = t;
      el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', () => {
      dragTab = null;
      el.classList.remove('dragging');
      for (const x of box.querySelectorAll('.tab.drag-over')) x.classList.remove('drag-over');
    });
    el.addEventListener('dragover', (e) => {
      if (!dragTab || dragTab === t || !!dragTab.pinned !== !!t.pinned) return;
      e.preventDefault();
      el.classList.add('drag-over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drag-over');
      if (!dragTab || dragTab === t || !!dragTab.pinned !== !!t.pinned) return;
      const from = state.tabs.indexOf(dragTab);
      const to = state.tabs.indexOf(t);
      if (from < 0 || to < 0) return;
      state.tabs.splice(from, 1);
      state.tabs.splice(to, 0, dragTab);
      renderTabs();
      scheduleSaveSession();
    });
    box.appendChild(el);
    if (t === state.active) requestAnimationFrame(() => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }
  $('welcome').classList.toggle('hidden', state.tabs.length > 0);
}

// ---------------------------------------------------------------- 分割編輯器、工作階段與工具列（委派至獨立模組）

function openInSplit(tab) {
  if (webDesigner && webDesigner.isActiveVisual()) webDesigner.setMode('source');
  if (splitCtrl) splitCtrl.open(tab);
}

function closeSplit() {
  if (splitCtrl) splitCtrl.close();
}

function toggleSplit() {
  if (splitCtrl && splitCtrl.tab) return closeSplit();
  if (!state.active || state.active.diff) return setMessage('請先開啟檔案再分割檢視');
  openInSplit(state.active);
}

function workspaceKey() {
  if (state.solutions.length) return state.solutions[0].solution.path;
  if (state.folder) return state.folder.path;
  return null;
}

function saveSessionNow() {
  if (sessionMgr) sessionMgr.saveNow();
}

function scheduleSaveSession() {
  if (sessionMgr) sessionMgr.schedule();
}

async function restoreSession() {
  if (sessionMgr) await sessionMgr.restore();
}

function syncToolbar() {
  if (toolbarCtrl) {
    toolbarCtrl.sync({
      showToolbar: state.settings.showToolbar,
      buildConfig: state.settings.buildConfig,
      isSplit: !!(splitCtrl && splitCtrl.tab),
      effectiveTheme: resolveEffectiveTheme(state.settings.theme),
    });
  }
}

// ---------------------------------------------------------------- 自動儲存（Auto Save）

const autoSaveTimers = new WeakMap();
function scheduleAutoSave(tab) {
  if (state.settings.autoSave !== 'afterDelay') return;
  if (!tab || tab.readOnly || (tab.diff && tab.diff.virtual)) return;
  clearTimeout(autoSaveTimers.get(tab));
  const delay = Math.max(300, Number(state.settings.autoSaveDelay) || 1500);
  autoSaveTimers.set(
    tab,
    setTimeout(() => {
      autoSaveTimers.delete(tab);
      if (state.tabs.includes(tab) && isDirty(tab)) saveTab(tab, { silentAutoSave: true });
    }, delay)
  );
}

async function autoSaveDirtyTabs() {
  if (state.settings.autoSave !== 'onFocusChange') return;
  for (const t of [...state.tabs]) {
    if (!t.readOnly && !(t.diff && t.diff.virtual) && isDirty(t)) {
      await saveTab(t, { silentAutoSave: true });
    }
  }
}

// ---------------------------------------------------------------- 程式碼清除與書籤

async function runCodeCleanup(tab = state.active, { quiet = false } = {}) {
  if (!tab || tab.readOnly || (tab.diff && tab.diff.virtual)) return false;
  const cc = state.settings.codeCleanup || {};
  const ec = tab.editorConfig || {};
  const model = tab.model;
  if (cc.formatOnCleanup && tab === state.active) {
    const fmt = editor.getAction('editor.action.formatDocument');
    if (fmt) await fmt.run();
  }
  const eol = ec.eol || model.getEOL();
  const res = cleanupText(model.getValue(), {
    trimTrailingWhitespace: typeof ec.trimTrailingWhitespace === 'boolean' ? ec.trimTrailingWhitespace : cc.trimTrailingWhitespace !== false,
    insertFinalNewline: typeof ec.insertFinalNewline === 'boolean' ? ec.insertFinalNewline : cc.insertFinalNewline !== false,
    trimFinalNewlines: cc.trimFinalNewlines !== false,
    eol,
  });
  if (res.changed) {
    const fullRange = model.getFullModelRange();
    model.pushEditOperations([], [{ range: fullRange, text: res.text }], () => null);
    if (!quiet) {
      const parts = [];
      if (res.stats.trimmedLines) parts.push(`清除 ${res.stats.trimmedLines} 行尾空白`);
      if (res.stats.trimmedFinalNewlines) parts.push('移除多餘空行');
      if (res.stats.addedFinalNewline) parts.push('補上結尾換行');
      setMessage(`程式碼清除完成${parts.length ? `（${parts.join('、')}）` : ''}`);
    }
  } else if (!quiet) {
    setMessage('程式碼已乾淨，無需變更');
  }
  return res.changed;
}

async function bookmarkCommand(arg) {
  if (!bookmarks) return;
  const m = editor && editor.getModel();
  const pos = editor && editor.getPosition();
  const curPath = m && m.uri.scheme === 'file' ? m.uri.fsPath : null;
  const curLine = pos ? pos.lineNumber : 1;
  switch (arg) {
    case 'toggle':
      if (!m || m.uri.scheme !== 'file') return setMessage('請先開啟檔案再設定書籤');
      return bookmarks.toggle(m, curLine);
    case 'next':
      return bookmarks.jump(1, curPath, curLine);
    case 'prev':
      return bookmarks.jump(-1, curPath, curLine);
    case 'clear':
      return bookmarks.clearAll();
    case 'list': {
      const items = bookmarks.all();
      if (!items.length) return setMessage('目前沒有任何書籤');
      const v = await openDialog({
        title: `書籤清單（共 ${items.length} 個）`,
        fields: [{
          id: 'bm',
          type: 'list',
          value: '0',
          options: items.map((it, i) => ({ value: String(i), label: `${basename(it.path)} : 第 ${it.line} 行`, desc: it.path })),
        }],
        okLabel: '前往',
      });
      if (v) {
        const pick = items[+v.bm];
        if (pick) await openAt(pick.path, pick.line, 1, 0, false);
      }
      return;
    }
  }
}

function refreshDirty(tab) {
  renderTabs();
  if (tab === state.active) updateStatus();
  reportDirty();
}

function reportDirty() {
  fvs.setDirtyCount(new Set(state.tabs.filter(isDirty).map((t) => t.model)).size);
}

// ---------------------------------------------------------------- 存檔

/** @returns {Promise<boolean>} 是否成功 */
async function saveTab(tab, opts = {}) {
  if (!tab || tab.readOnly || (tab.diff && tab.diff.virtual)) return false;
  if (state.settings.codeCleanup?.cleanupOnSave && !opts.skipCleanup) {
    await runCodeCleanup(tab, { quiet: true });
  }
  const req = {
    path: tab.path,
    text: tab.model.getValue(),
    encoding: tab.meta.encoding,
    bom: tab.meta.bom,
    expectedMtimeMs: tab.meta.mtimeMs,
    allowLossy: !!opts.allowLossy,
    force: !!opts.force,
  };
  let r;
  try {
    r = await fvs.writeFile(req);
  } catch (e) {
    showError('存檔失敗', e);
    return false;
  }

  if (r.conflict) {
    if (opts.silentAutoSave) {
      setMessage(`自動儲存已略過：${tab.name} 已被其他程式修改`);
      return false;
    }
    const c = await fvs.ask({
      type: 'warning',
      buttons: ['覆寫', '取消'],
      message: `「${tab.name}」已被其他程式修改。`,
      detail: '要用編輯器中的內容覆寫磁碟上的檔案嗎？',
    });
    return c === 0 ? saveTab(tab, { ...opts, force: true }) : false;
  }

  if (r.lossy) {
    if (opts.silentAutoSave) {
      setMessage(`自動儲存已略過：${tab.name} 含有 ${tab.meta.encodingLabel} 無法表示的字元`);
      return false;
    }
    const c = await fvs.ask({
      type: 'warning',
      buttons: ['改用 UTF-8 儲存', `仍以 ${tab.meta.encodingLabel} 儲存`, '取消'],
      cancelId: 2,
      message: `內容有 ${tab.meta.encodingLabel} 無法表示的字元「${r.char ?? '?'}」。`,
      detail: `若仍以 ${tab.meta.encodingLabel} 儲存，這些字元會變成「?」。`,
    });
    if (c === 0) {
      setEncodingMeta(tab, 'utf8', false);
      return saveTab(tab, { ...opts, force: opts.force });
    }
    if (c === 1) return saveTab(tab, { ...opts, allowLossy: true });
    return false;
  }

  tab.meta.mtimeMs = r.mtimeMs;
  tab.meta.guessed = false;
  tab.meta.mixedEol = false;
  tab.savedAltId = tab.model.getAlternativeVersionId();
  tab.metaDirty = false;
  tab.externalChange = false;
  tab.preview = false;
  syncSiblings(tab);
  refreshDirty(tab);
  if (scm) scm.schedule();
  if (state.project && MANIFEST_RE.test(tab.path)) reloadProjectView();
  if (state.folder && /[\\/]\.fvs[\\/]settings\.json$/i.test(tab.path)) {
    await loadWorkspaceOverrides(state.folder.path);
    setMessage('已重新套用專案設定 (.fvs/settings.json)');
    return true;
  }
  setMessage(`已儲存 ${tab.name}（${tab.meta.encodingLabel}${tab.meta.bom ? ' BOM' : ''}，${eolName(tab.model.getEOL())}）`);
  return true;
}

async function saveAll() {
  for (const t of state.tabs.filter((x) => !(x.diff && x.diff.virtual))) {
    if (isDirty(t) && !(await saveTab(t))) return false;
  }
  return true;
}

// ---------------------------------------------------------------- 編碼與換行

const eolName = (eol) => (eol === '\r\n' ? 'CRLF' : 'LF');

function encodingLabel(id) {
  return (state.encodings.find((e) => e.id === id) || { label: id.toUpperCase() }).label;
}

function setEncodingMeta(tab, enc, bom) {
  tab.meta.encoding = enc;
  tab.meta.encodingLabel = encodingLabel(enc);
  tab.meta.bom = bom;
  tab.meta.guessed = false;
}

async function reopenWithEncoding(tab, enc) {
  if (isDirty(tab)) {
    const c = await fvs.ask({
      type: 'warning',
      buttons: ['捨棄變更並重新開啟', '取消'],
      message: `「${tab.name}」有未儲存的變更。`,
      detail: '以其他編碼重新開啟會捨棄目前的變更。',
    });
    if (c !== 0) return;
  }
  let r;
  try {
    r = await fvs.readFile(tab.path, enc);
  } catch (e) {
    showError('重新開啟失敗', e);
    return;
  }
  if (r.error) return;
  const vs = editor.saveViewState();
  tab.model.setValue(r.text);
  tab.model.setEOL(r.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
  tab.meta = pickMeta(r);
  tab.savedAltId = tab.model.getAlternativeVersionId();
  tab.metaDirty = false;
  syncSiblings(tab);
  if (tab === state.active) editor.restoreViewState(vs);
  refreshDirty(tab);
  if (quickDiff) quickDiff.refreshAll(true);
  setMessage(`已用 ${tab.meta.encodingLabel} 重新開啟 ${tab.name}`);
}

function saveWithEncoding(tab, enc, bom) {
  setEncodingMeta(tab, enc, bom);
  tab.metaDirty = true;
  refreshDirty(tab);
  saveTab(tab);
}

function setEol(tab, eol) {
  tab.model.pushEOL(eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
  tab.meta.eol = eol;
  tab.meta.mixedEol = false;
  refreshDirty(tab);
}

// ---------------------------------------------------------------- 外部修改偵測

async function checkExternalChanges() {
  const seen = new Set();
  for (const t of [...state.tabs]) {
    if ((t.diff && t.diff.virtual) || seen.has(t.model)) continue;
    seen.add(t.model);
    let st;
    try {
      st = await fvs.stat(t.path);
    } catch {
      continue; // 被刪除：保留在編輯器，存檔時會重建
    }
    if (Math.abs(st.mtimeMs - t.meta.mtimeMs) <= 1) continue;
    if (!isDirty(t)) {
      // 沒有修改過 → 自動重新載入，保留原本的編碼設定
      const r = await fvs.readFile(t.path, t.meta.guessed ? undefined : t.meta.encoding);
      if (r.error) continue;
      const vs = t === state.active ? editor.saveViewState() : null;
      t.model.setValue(r.text);
      t.model.setEOL(r.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
      t.meta = pickMeta(r);
      t.savedAltId = t.model.getAlternativeVersionId();
      syncSiblings(t);
      if (vs) editor.restoreViewState(vs);
      refreshDirty(t);
      setMessage(`${t.name} 已被其他程式修改，已重新載入`);
    } else if (!t.externalChange) {
      t.externalChange = true;
      setMessage(`注意：${t.name} 已被其他程式修改，存檔時會詢問是否覆寫`);
    }
  }
}

// ---------------------------------------------------------------- 狀態列

let messageTimer = null;
function setMessage(text, sticky = false) {
  const el = $('sb-message');
  el.textContent = text;
  clearTimeout(messageTimer);
  if (!sticky && state.folder) {
    messageTimer = setTimeout(() => (el.textContent = state.folder ? state.folder.name : ''), 6000);
  }
}

function showError(title, e) {
  const msg = String(e && e.message ? e.message : e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  fvs.ask({ type: 'error', buttons: ['確定'], message: title, detail: msg });
}

function updateCursorStatus() {
  const t = state.active;
  if (!t) {
    $('sb-cursor').textContent = '';
    return;
  }
  const pos = editor.getPosition();
  const sel = editor.getSelection();
  let text = pos ? `第 ${pos.lineNumber} 行，第 ${pos.column} 欄` : '';
  if (sel && !sel.isEmpty()) {
    const n = t.model.getValueInRange(sel).length;
    text += `（已選取 ${n}）`;
  }
  $('sb-cursor').textContent = text;
}

function updateStatus() {
  const t = state.active;
  const enc = $('sb-encoding');
  const eol = $('sb-eol');
  const lang = $('sb-language');
  const indent = $('sb-indent');
  updateLspStatus();
  if (!t) {
    for (const el of [enc, eol, lang, indent]) el.textContent = '';
    updateCursorStatus();
    return;
  }
  enc.textContent = t.meta.encodingLabel.split(' ')[0] + (t.meta.bom ? ' BOM' : '') + (t.meta.guessed ? ' (?)' : '');
  enc.title = t.meta.guessed
    ? `編碼為自動判斷：${t.meta.encodingLabel}。若顯示亂碼，請點選「以編碼重新開啟」。`
    : `編碼：${t.meta.encodingLabel}${t.meta.bom ? '（含 BOM）' : ''}`;
  eol.textContent = eolName(t.model.getEOL()) + (t.meta.mixedEol ? ' (混合)' : '');
  eol.classList.toggle('warn', t.meta.mixedEol);
  eol.title = t.meta.mixedEol ? '原檔案混用 CRLF 與 LF，存檔時會統一為顯示的換行' : '行尾序列';
  lang.textContent = langName(t.model.getLanguageId());
  const o = t.model.getOptions();
  indent.textContent = o.insertSpaces ? `空格: ${o.tabSize}` : `Tab 大小: ${o.tabSize}`;
  updateCursorStatus();
}

const LSP_LANGS = new Set(['vb', 'csharp', 'java', 'php', 'javascript', 'typescript']);

function updateLspStatus() {
  const el = $('sb-lsp');
  const t = state.active;
  el.className = 'sb-item clickable';
  if (!t || t.readOnly || !state.folder || !LSP_LANGS.has(t.model.getLanguageId())) {
    el.innerHTML = '';
    return;
  }
  const st = lsp.statusFor(t.model.getLanguageId());
  if (st.configured === null) {
    el.innerHTML = '';
  } else if (st.configured === false) {
    el.innerHTML = '<i class="codicon codicon-circle-slash"></i>';
    el.classList.add('muted');
    el.title = '此語言尚未設定語言伺服器（使用內建的大綱與自動完成）。點選以設定。';
  } else if (st.state === 'error') {
    el.innerHTML = '<i class="codicon codicon-error"></i> LSP';
    el.classList.add('warn');
    el.title = `語言伺服器錯誤：${st.error || ''}`;
  } else if (st.state === 'running' && st.ready) {
    el.innerHTML = st.progress
      ? `<i class="codicon codicon-sync codicon-modifier-spin"></i> ${st.progress.replace(/[<>&]/g, '')}`
      : '<i class="codicon codicon-check"></i> LSP';
    el.title = `語言伺服器執行中：${st.info.command}`;
  } else {
    el.innerHTML = '<i class="codicon codicon-sync codicon-modifier-spin"></i> LSP';
    el.title = '語言伺服器啟動中…';
  }
}

// ---------------------------------------------------------------- 內建 Roslyn 語言服務

let roslynOffered = false;
let roslynBuilding = false;

/** 第一次開啟 VB／C# 檔案時，詢問是否建置語言服務 */
async function maybeOfferRoslynBuild(info) {
  if (!info || info.builtin !== 'roslyn' || !info.needsBuild || roslynOffered || roslynBuilding) return;
  roslynOffered = true;
  const c = await fvs.ask({
    type: 'question',
    buttons: ['立即建置', '稍後'],
    cancelId: 1,
    message: '要啟用 VB.NET／C# 的智慧提示嗎？',
    detail: '需要先建置內建的 Roslyn 語言服務（使用 .NET SDK，第一次約 1 分鐘，只需做一次）。\n之後就有自動完成、參數提示、錯誤波浪線、移至定義、重新命名等功能。\n\n稍後也可以點狀態列右下角的 LSP 圖示建置。',
  });
  if (c === 0) buildRoslyn();
}

async function buildRoslyn() {
  if (roslynBuilding) return;
  const task = await fvs.lspRoslynBuildTask();
  if (!task) return;
  roslynBuilding = true;
  try {
    setMessage('正在建置 VB／C# 語言服務…');
    const r = await runTaskObj(task, { noSave: true });
    if (r && r.code === 0) {
      setMessage('VB／C# 語言服務建置完成，啟動中…');
      for (const lang of ['vb', 'csharp']) if (lsp.statusFor(lang).configured) await lsp.restart(lang);
      for (const t of state.tabs) ensureLsp(t);
    } else if (r) {
      panel.show('output');
      await fvs.ask({
        type: 'error',
        buttons: ['確定'],
        message: 'VB／C# 語言服務建置失敗',
        detail: '請確認已安裝 .NET SDK 6 以上（終端機執行 dotnet --version 檢查），錯誤訊息在「輸出」分頁。\n安裝：https://dotnet.microsoft.com/download',
      });
    }
  } finally {
    roslynBuilding = false;
    updateStatus();
  }
}

async function openLspConfig() {
  const p = await fvs.lspConfigPath();
  await openFile(p, { preview: false });
  setMessage('編輯完存檔後會立即套用');
}

/** 依最新的副檔名對應重新套用已開啟分頁與檔案樹圖示 */
function applyLanguageMappingsToOpenTabs() {
  const seen = new Set();
  for (const t of state.tabs) {
    if (t.manualLanguage) continue;
    const nextLang = languageOf(t.name);
    if (!seen.has(t.model)) {
      seen.add(t.model);
      if (t.model.getLanguageId() !== nextLang) monaco.editor.setModelLanguage(t.model, nextLang);
    }
    if (t.diff && t.diff.original && !t.diff.original.isDisposed() && t.diff.original.getLanguageId() !== nextLang) {
      monaco.editor.setModelLanguage(t.diff.original, nextLang);
    }
  }
  if (tree) tree.render();
  if (slnTree && slnTree.data) slnTree.render();
  updateStatus();
}

async function openOptions(initialPage = 'textEditor.fileExtension', prefillExt = '') {
  const patch = await openOptionsDialog({
    settings: state.settings,
    encodings: state.encodings,
    initialPage,
    prefillExt,
    onOpenLspConfig: () => openLspConfig(),
  });
  if (!patch) return;
  await updateSetting(patch);
  setCustomLanguageMappings(state.settings.fileExtensions, state.settings.extensionlessLanguage);
  applyTheme(state.settings.theme);
  mainEditor.updateOptions({
    fontSize: state.settings.fontSize,
    wordWrap: state.settings.wordWrap,
    tabSize: state.settings.tabSize,
    minimap: { enabled: state.settings.minimap !== false },
    renderWhitespace: state.settings.renderWhitespace || 'selection',
  });
  applyEffectiveSettings();
  setMessage('已套用選項設定');
}

function setupStatusBar() {
  $('sb-lsp').addEventListener('click', (e) => {
    const t = state.active;
    if (!t) return;
    const lang = t.model.getLanguageId();
    const st = lsp.statusFor(lang);
    const items = [{ title: st.configured ? `${langName(lang)} 語言伺服器：${st.info ? st.info.command : ''}` : `${langName(lang)} 尚未設定語言伺服器` }];
    if (st.configured) {
      if (st.error) items.push({ label: st.error, action: () => {} });
      if (st.info && st.info.builtin === 'roslyn') items.push({ label: st.info.needsBuild ? '建置 VB／C# 語言服務…' : '重新建置 VB／C# 語言服務', action: () => buildRoslyn() });
      items.push({ label: '重新啟動', action: () => lsp.restart(lang).then(updateStatus) });
      if (st.info) {
        items.push({
          label: '顯示記錄',
          action: async () => {
            const f = await fvs.lspLogFile(st.info.serverId);
            if (f) openFile(f, { preview: false, readOnly: true });
          },
        });
      }
    }
    items.push({ sep: true }, { label: '語言伺服器設定…', action: openLspConfig });
    showPopup(e.currentTarget, items);
  });

  $('sb-encoding').addEventListener('click', (e) => {
    const t = state.active;
    if (!t) return;
    const items = [{ title: '以編碼重新開啟' }];
    for (const en of state.encodings) {
      items.push({
        label: en.label,
        hint: en.id === t.meta.encoding ? '目前' : '',
        action: () => reopenWithEncoding(t, en.id),
      });
    }
    items.push({ sep: true }, { title: '以編碼儲存' });
    items.push({ label: 'UTF-8', action: () => saveWithEncoding(t, 'utf8', false) });
    items.push({ label: 'UTF-8 含 BOM', hint: 'Visual Studio 預設', action: () => saveWithEncoding(t, 'utf8', true) });
    for (const en of state.encodings.filter((x) => x.id !== 'utf8')) {
      const bom = en.id === 'utf16le' || en.id === 'utf16be';
      items.push({ label: en.label, action: () => saveWithEncoding(t, en.id, bom) });
    }
    showPopup(e.currentTarget, items);
  });

  $('sb-eol').addEventListener('click', (e) => {
    const t = state.active;
    if (!t) return;
    const cur = t.model.getEOL();
    showPopup(e.currentTarget, [
      { title: '選取行尾序列' },
      { label: 'CRLF', hint: 'Windows', checked: cur === '\r\n', action: () => setEol(t, '\r\n') },
      { label: 'LF', hint: 'Mac / Linux', checked: cur === '\n', action: () => setEol(t, '\n') },
    ]);
  });

  $('sb-language').addEventListener('click', (e) => {
    const t = state.active;
    if (!t) return;
    const cur = t.model.getLanguageId();
    const items = [{ title: '選取語言模式' }]
      .concat(
        EDITOR_EXPERIENCES.map((exp) => ({
          label: exp.shortLabel,
          checked: exp.id === cur,
          action: () => {
            t.manualLanguage = true;
            monaco.editor.setModelLanguage(t.model, exp.id);
            updateStatus();
          },
        }))
      )
      .concat([
        { sep: true },
        {
          label: '設定副檔名對應…',
          hint: extOf(t.name) ? `.${extOf(t.name)}` : '無副檔名',
          action: () => openOptions('textEditor.fileExtension', extOf(t.name)),
        },
      ]);
    showPopup(e.currentTarget, items);
  });

  $('sb-indent').addEventListener('click', (e) => {
    const t = state.active;
    if (!t) return;
    const o = t.model.getOptions();
    const set = (patch) => {
      t.model.updateOptions(patch);
      updateStatus();
    };
    showPopup(e.currentTarget, [
      { title: '縮排' },
      { label: '使用空格縮排', checked: o.insertSpaces, action: () => set({ insertSpaces: true }) },
      { label: '使用 Tab 縮排', checked: !o.insertSpaces, action: () => set({ insertSpaces: false }) },
      { sep: true },
      ...[2, 4, 8].map((n) => ({ label: `大小 ${n}`, checked: o.tabSize === n, action: () => set({ tabSize: n, indentSize: n }) })),
      { sep: true },
      { label: '將縮排轉換為空格', action: () => editor.getAction('editor.action.indentationToSpaces')?.run() },
      { label: '將縮排轉換為 Tab', action: () => editor.getAction('editor.action.indentationToTabs')?.run() },
    ]);
  });
}

// ---------------------------------------------------------------- 外觀

let systemTheme = 'dark';

function resolveEffectiveTheme(theme) {
  if (theme === 'light' || theme === 'dark') return theme;
  return systemTheme === 'light' ? 'light' : 'dark';
}

function applyTheme(theme) {
  const eff = resolveEffectiveTheme(theme);
  document.body.classList.toggle('theme-light', eff === 'light');
  document.body.classList.toggle('theme-dark', eff !== 'light');
  monaco.editor.setTheme(eff === 'light' ? 'vs' : 'vs-dark');
  if (panel) panel.setTheme(eff);
  syncToolbar();
}

async function toggleTheme() {
  const eff = resolveEffectiveTheme(state.settings.theme);
  const next = eff === 'light' ? 'dark' : 'light';
  applyTheme(next);
  await updateSetting({ theme: next });
  setMessage(`已切換為${next === 'light' ? '亮色' : '暗色'}模式`);
}

async function updateSetting(patch) {
  globalSettings = await fvs.setSettings(patch);
  state.settings = {
    ...globalSettings,
    ...workspaceOverrides,
    fileExtensions: { ...(globalSettings.fileExtensions || {}), ...(workspaceOverrides.fileExtensions || {}) },
    codeCleanup: { ...(globalSettings.codeCleanup || {}), ...(workspaceOverrides.codeCleanup || {}) },
  };
}

function setupSidebar(width) {
  const sb = $('sidebar');
  sb.style.width = `${width}px`;
  const sp = $('splitter');
  sp.addEventListener('mousedown', (e) => {
    e.preventDefault();
    sp.classList.add('dragging');
    const startX = e.clientX;
    const startW = sb.offsetWidth;
    const move = (ev) => (sb.style.width = `${Math.max(160, startW + ev.clientX - startX)}px`);
    const up = () => {
      sp.classList.remove('dragging');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      fvs.setSidebarWidth(sb.offsetWidth);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}

function toggleSidebar() {
  const sb = $('sidebar');
  sb.classList.toggle('collapsed');
  $('splitter').classList.toggle('hidden', sb.classList.contains('collapsed'));
}

// ---------------------------------------------------------------- 歡迎頁

function renderRecent() {
  fvs.getState().then((s) => {
    const ul = $('recent-list');
    ul.replaceChildren();
    if (!s.recentFolders.length) {
      ul.innerHTML = '<li class="recent-path">（沒有最近開啟的資料夾）</li>';
      return;
    }
    for (const f of s.recentFolders) {
      const li = document.createElement('li');
      const a = document.createElement('button');
      a.className = 'link-btn';
      a.textContent = basename(f);
      if (SOLUTION_RE.test(f)) a.insertAdjacentHTML('afterbegin', '<span class="badge b-sln">SLN</span> ');
      a.addEventListener('click', () => openRecentPath(f));
      const p = document.createElement('span');
      p.className = 'recent-path';
      p.textContent = f;
      p.title = f;
      const rm = document.createElement('button');
      rm.className = 'icon-btn recent-remove';
      rm.title = '從清單移除';
      rm.innerHTML = '<i class="codicon codicon-close"></i>';
      rm.addEventListener('click', async () => {
        await fvs.removeRecent(f);
        renderRecent();
      });
      li.append(a, p, rm);
      ul.appendChild(li);
    }
  });
}

// ---------------------------------------------------------------- 選單指令

function runEditorCommand(id) {
  // 焦點在方案總管時：F2 改名
  const ae = document.activeElement;
  if (id === 'editor.action.rename' && ae && (ae.id === 'tree' || ae.id === 'solution-tree')) {
    if (ae.id === 'tree') {
      const e = tree.selectedEntry();
      if (e) actions.keyRename(null, e.path);
    } else {
      const n = slnTree.selectedNode();
      if (n) actions.keyRename(n);
    }
    return;
  }
  if (id === 'undo' || id === 'redo') {
    const ae = document.activeElement;
    // 焦點在尋找框等輸入欄位時，復原的是輸入欄位本身
    if (!editor.hasTextFocus() && ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) {
      document.execCommand(id);
      return;
    }
    if (state.active) editor.trigger('menu', id, null);
    return;
  }
  if (!state.active) return;
  editor.focus();
  const action = editor.getAction(id);
  if (action) action.run();
  else editor.trigger('menu', id, null);
}

async function gitCommand(arg) {
  if (arg === 'view') return showView('scm');
  if (!gitState || !gitState.root) {
    showView('scm');
    return setMessage('目前的資料夾不是 Git 存放庫');
  }
  const t = state.active;
  const f = t && gitState.files.find((x) => samePath(x.path, t.path));
  switch (arg) {
    case 'commit':
      showView('scm');
      return scm.commit();
    case 'pull':
    case 'push':
    case 'fetch':
    case 'sync':
      return scm.remote(arg);
    case 'branch':
      return scm.pickBranch();
    case 'createBranch':
      return scm.createBranch();
    case 'refresh':
      return scm.refresh();
    case 'history':
      return scm.history(t && !t.diff ? t.path : null);
    case 'logAll':
      return scm.history(null);
    case 'diffFile':
      if (!t) return;
      if (!f) return setMessage('這個檔案沒有變更');
      return openDiff({ path: t.path, group: f.y !== '.' ? 'changes' : 'staged', letter: f.y !== '.' ? f.y : f.x, x: f.x, origPath: f.origPath });
    case 'stageFile':
      if (!t || !f) return setMessage('這個檔案沒有變更');
      await saveTab(t).catch(() => {});
      return scm.stage([f]);
  }
}

async function onMenu({ cmd, arg }) {
  switch (cmd) {
    case 'git':
      return gitCommand(arg);
    case 'debug':
      return debugCommand(arg);
    case 'openFile':
      return openFile(arg, { preview: false });
    case 'save':
      return saveTab(state.active);
    case 'saveAll':
      return saveAll();
    case 'closeTab':
      return closeTab(state.active);
    case 'closeAllTabs':
      return closeAllTabs();
    case 'editor':
      return runEditorCommand(arg);
    case 'toggleSidebar':
      return toggleSidebar();
    case 'toggleWordWrap': {
      const ww = state.settings.wordWrap === 'on' ? 'off' : 'on';
      mainEditor.updateOptions({ wordWrap: ww });
      return updateSetting({ wordWrap: ww });
    }
    case 'fontSize': {
      const size = arg === 0 ? 14 : Math.min(40, Math.max(8, state.settings.fontSize + arg));
      mainEditor.updateOptions({ fontSize: size });
      if (diffEditor) diffEditor.updateOptions({ fontSize: size });
      return updateSetting({ fontSize: size });
    }
    case 'theme':
      applyTheme(arg);
      return updateSetting({ theme: arg });
    case 'nextTab':
      return nextTab(arg);
    case 'quickOpen':
      return quickOpen.show(arg || '');
    case 'searchView': {
      showView('search');
      const sel = editor.getSelection();
      const seed = sel && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber ? editor.getModel().getValueInRange(sel) : '';
      return searchView.focus(arg, seed);
    }
    case 'showView':
      return showView(arg);
    case 'openLspConfig':
      return openLspConfig();
    case 'openOptions':
      return openOptions(arg || 'textEditor.fileExtension');
    case 'openWorkspaceSettings': {
      if (!state.folder) return setMessage('請先開啟資料夾或方案再建立專案設定');
      try {
        const p = await fvs.openWorkspaceSettings(state.folder.path);
        await openFile(p, { preview: false });
        setMessage('編輯 .fvs/settings.json 並存檔後會立即套用到目前專案');
      } catch (e) {
        showError('無法開啟專案設定', e);
      }
      return;
    }
    case 'addSolution':
      return chooseSolution({ append: true });
    case 'closeSolution':
      return closeSolution();
    case 'toggleToolbar': {
      const next = state.settings.showToolbar === false;
      await updateSetting({ showToolbar: next });
      syncToolbar();
      return;
    }
    case 'toggleNavbar': {
      const next = state.settings.showNavbar === false;
      await updateSetting({ showNavbar: next });
      if (navbar) navbar.setVisible(next);
      return;
    }
    case 'toggleSplit':
      return toggleSplit();
    case 'webDesigner':
      if (!webDesigner || !webDesigner.tab) return setMessage('目前開啟的檔案不是 HTML / ASPX 網頁檔');
      return webDesigner.setMode(arg);
    case 'codeCleanup':
      return runCodeCleanup(state.active);
    case 'bookmark':
      return bookmarkCommand(arg);
    case 'newItem':
      return actions.newItemForActive();
    case 'task':
      return runBuildTask(arg);
    case 'stopTasks':
      panel.stopAll();
      return setMessage('已停止執行中的工作');
    case 'runFile':
      return runCurrentFile('run');
    case 'checkFile':
      return runCurrentFile('check');
    case 'pickTask':
      return pickTask();
    case 'config':
      await updateSetting({ buildConfig: arg });
      updateConfigStatus();
      syncToolbar();
      return setMessage(`建置組態：${arg}`);
    case 'panel':
      return panel.show(arg);
    case 'togglePanel':
      return panel.toggle();
    case 'newTerminal':
      return panel.newTerminal({ cwd: state.folder && state.folder.path });
  }
}

// ---------------------------------------------------------------- 側邊欄檢視

function showView(view) {
  const sb = $('sidebar');
  if (sb.classList.contains('collapsed')) toggleSidebar();
  state.view = view;
  for (const b of document.querySelectorAll('#activitybar .ab-btn')) b.classList.toggle('active', b.dataset.view === view);
  $('view-explorer').classList.toggle('hidden', view !== 'explorer');
  $('view-search').classList.toggle('hidden', view !== 'search');
  $('view-scm').classList.toggle('hidden', view !== 'scm');
  $('view-debug').classList.toggle('hidden', view !== 'debug');
  if (view === 'debug') updateDebugTarget();
  if (view === 'scm' && scm) {
    scm.refresh();
    setTimeout(() => $('scm-message').focus(), 0);
  }
}

function setupOutlinePanel(collapsed) {
  const sec = $('outline-section');
  sec.classList.toggle('collapsed', !!collapsed);
  $('outline-header').addEventListener('click', () => {
    sec.classList.toggle('collapsed');
    updateSetting({ outlineCollapsed: sec.classList.contains('collapsed') });
  });
  // 拖曳調整大綱高度
  const handle = $('outline-resize');
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = sec.offsetHeight;
    const move = (ev) => (sec.style.height = `${Math.max(80, Math.min(window.innerHeight - 200, startH - (ev.clientY - startY)))}px`);
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
}

// ---------------------------------------------------------------- 啟動

async function main() {
  const s = await fvs.getState();
  state.platform = s.platform;
  if (s.version) $('welcome-version').textContent = `v${s.version}`;
  globalSettings = s.settings;
  state.settings = { ...s.settings };
  state.encodings = s.encodings;
  setCustomLanguageMappings(state.settings.fileExtensions, state.settings.extensionlessLanguage);
  document.body.classList.add(`platform-${s.platform}`);

  systemTheme = (await fvs.getSystemTheme().catch(() => 'dark')) || 'dark';
  createEditor();
  registerCompletions();
  applyTheme(state.settings.theme);

  lsp = new LspClients({
    onChange: () => updateLspStatus(),
    // 伺服器就緒後，大綱改用伺服器的結果
    onReady: () => setTimeout(() => outline.setTab(state.active, true), 1500),
    onMessage: (m) => setMessage(m),
    ensureModels: (uris) => ensureShadowModels(uris),
    openForEdit: async (uris) => {
      // 重新命名會修改的檔案：開成分頁（取代背景模型），使用者可以檢查後存檔
      const cur = state.active;
      for (const u of uris) {
        const p = monaco.Uri.parse(u).fsPath;
        if (fileTabOf(p)) continue;
        const shadow = monaco.editor.getModel(monaco.Uri.file(p));
        if (shadow && !state.tabs.some((t) => t.model === shadow)) shadow.dispose();
        await openFile(p, { preview: false });
      }
      if (cur && state.tabs.includes(cur)) activate(cur);
      if (uris.length > 1) setMessage(`重新命名修改了 ${uris.length} 個檔案，請檢查後全部儲存（⌥⌘S）`);
    },
    onStatus: (info) => maybeOfferRoslynBuild(info),
    onConfigChanged: () => {
      for (const t of state.tabs) ensureLsp(t);
      updateStatus();
    },
  });
  navbar = new NavigationBar($('navbar'), {
    onReveal: (line) => gotoLine(line),
  });
  navbar.setVisible(state.settings.showNavbar !== false);
  outline = new OutlineView($('outline'), {
    getLspSymbols: (model) => lsp.documentSymbols(model),
    onReveal: (line) => gotoLine(line),
    onSymbols: (tab, syms) => {
      if (navbar && tab === state.active) navbar.setSymbols(tab, syms, editor.getPosition()?.lineNumber || 1);
    },
  });
  quickOpen = new QuickOpen({
    getRoot: () => state.folder,
    getRecent: () => state.recent,
    getActive: () => state.active,
    getSymbols: () => (state.active ? state.active.symbols : []),
    openFile: async (p, line, col) => {
      const tab = await openFile(p, { preview: false });
      if (tab && line) gotoLine(line, col || 1);
    },
    gotoLine: (line, col) => gotoLine(line, col),
    sep: pathSep,
    onClose: () => editor.focus(),
  });
  searchView = new SearchView({
    getRoot: () => state.folder,
    getDefaultRoots: () => defaultSearchRoots(),
    getTabs: () => state.tabs,
    findTab: (p) => state.tabs.find((t) => samePath(t.path, p)),
    openAt,
    ask: (o) => fvs.ask(o),
    setMessage: (m) => setMessage(m),
    labelOf: encodingLabel,
    onReplacedOnDisk: () => (state.explorerMode === 'project' ? reloadProjectView() : tree.refresh()),
  });
  for (const b of document.querySelectorAll('#activitybar .ab-btn')) {
    b.addEventListener('click', () => {
      if (b.dataset.view === state.view && !$('sidebar').classList.contains('collapsed')) toggleSidebar();
      else if (b.dataset.view === 'search') onMenu({ cmd: 'searchView', arg: 'find' });
      else showView(b.dataset.view);
    });
  }
  setupOutlinePanel(state.settings.outlineCollapsed);

  panel = new Panel({
    openAt: (p, line, col) => openAt(p, line, col, 0, false),
    onProblems: (all, errs, warns) => {
      applyBuildMarkers(all);
      updateProblemStatus(errs, warns);
    },
    onRunning: (n) => {
      if (!n) setBuildStatus(null);
    },
    getCwd: () => (state.folder ? state.folder.path : null),
    setMessage: (m) => setMessage(m),
  });
  panel.setTheme(resolveEffectiveTheme(state.settings.theme));

  debugView = new DebugView({
    samePath,
    openAt: (p, line, col) => openAt(p, line, col || 1, 0, false),
    getSettings: () => state.settings,
    saveSettings: (patch) => updateSetting(patch),
    setMessage: (m) => setMessage(m),
    showPanel: (v) => panel.show(v),
    showView: () => showView('debug'),
    restart: () => debugCommand('restart'),
    onStartClick: () => (debugView.active ? debugView.stop() : debugCommand('start')),
  });
  debugView.attachEditor(mainEditor);
  if (diffEditor) debugView.attachEditor(diffEditor.getModifiedEditor());
  monaco.editor.onDidCreateModel((m) => setTimeout(() => !m.isDisposed() && debugView.onModel(m), 0));
  for (const m of monaco.editor.getModels()) debugView.onModel(m);

  quickDiff = new QuickDiff({ getStatus: () => gitState, samePath });
  scm = new ScmView({
    getFolder: () => state.folder,
    openFile: (p) => openFile(p, { preview: false }),
    openDiff: (item) => openDiff(item),
    runTask: (task) => runTaskObj(task, { noSave: true }),
    setMessage: (m) => setMessage(m),
    onStatus: (st) => onGitStatus(st),
    saveAll: () => saveAll(),
    onDiscarded: () => checkExternalChanges(),
    onCheckout: () => {
      checkExternalChanges();
      if (state.explorerMode === 'project') reloadProjectView();
      else tree.refresh();
    },
    onRemoteDone: () => checkExternalChanges(),
  });
  $('sb-branch').addEventListener('click', () => scm.pickBranch());
  $('sb-problems').addEventListener('click', () => panel.toggle('problems'));
  $('sb-config').addEventListener('click', (e) =>
    showPopup(e.currentTarget, [
      { title: '建置組態' },
      ...['Debug', 'Release'].map((c) => ({ label: c, checked: (state.settings.buildConfig || 'Debug') === c, action: () => onMenu({ cmd: 'config', arg: c }) })),
    ])
  );
  setupSidebar(s.sidebarWidth || 280);
  setupStatusBar();

  actions = createExplorerActions({
    getState: () => state,
    openFile: (p, o) => openFile(p, o),
    openSolution: (p) => openSolutionPath(p),
    addSolution: () => chooseSolution({ append: true }),
    closeSolution: (n) => closeSolution(n),
    retarget: (pairs) => retargetTabs(pairs),
    closeUnder: (paths) => closeTabsUnder(paths),
    afterChange: () => afterExplorerChange(),
    setMessage: (m) => setMessage(m),
    showError: (t, e) => showError(t, e),
    findTab: (p) => state.tabs.find((t) => samePath(t.path, p)),
    isDirty: (t) => isDirty(t),
    saveTab: (t) => saveTab(t),
    build: (node, id) => runBuildTask(id, node),
    pickTask: (node) => pickTask(node),
    setStartup: (node) => setStartupProject(node),
    isStartup: (node) => {
      const st = startupProject(solutionForNode(node));
      return !!st && st.path === node.path;
    },
    runScript: (node) => runScript(node),
    searchInScope: (scope, mode = 'find') => {
      showView('search');
      const sel = editor && editor.getModel() ? editor.getSelection() : null;
      const seed = sel && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber ? editor.getModel().getValueInRange(sel) : '';
      searchView.focus(mode, seed, scope);
    },
  });
  tree = new FileTree($('tree'), {
    onOpenFile: (p, o) => openFile(p, o),
    onOpenSolution: (p) => openSolutionPath(p),
    onError: (e) => showError('無法讀取資料夾', e),
    onContextMenu: (p, type) => actions.folderMenu(p, type),
    onRename: (p) => actions.keyRename(null, p),
    onDelete: (p) => actions.keyDelete(null, p),
    onCut: (p) => actions.cut([p]),
    onPaste: (dir) => actions.paste(dir),
  });
  slnTree = new SolutionTree($('solution-tree'), {
    onOpenFile: (p, o) => openFile(p, o),
    onEditFile: (p) => openFile(p, { preview: false }),
    onCloseSolution: (n) => closeSolution(n),
    onMessage: (m) => setMessage(m),
    onRunScript: (n) => runScript(n),
    onContextMenu: (n) => actions.solutionMenu(n),
    onRename: (n) => actions.keyRename(n),
    onDelete: (n) => actions.keyDelete(n),
    onCut: (n) => actions.cut([n.path]),
    onPaste: (n) => {
      const dir = n.t === 'file' ? n.path.slice(0, Math.max(n.path.lastIndexOf('/'), n.path.lastIndexOf('\\'))) : n.path || n.dir;
      if (dir) actions.paste(dir);
    },
  });
  $('btn-add-solution').addEventListener('click', () => chooseSolution({ append: true }));
  $('btn-close-solution').addEventListener('click', (e) => handleCloseSolutionButton(e.currentTarget));
  $('btn-switch-view').addEventListener('click', () => {
    const next = state.explorerMode === 'project' ? 'folder' : 'project';
    setExplorerMode(next);
    updateSetting({ explorerMode: next });
  });
  $('btn-show-all').addEventListener('click', () => {
    state.showAll = !state.showAll;
    $('btn-show-all').classList.toggle('on', state.showAll);
    reloadProjectView();
  });

  for (const id of ['btn-open-folder', 'btn-open-folder-2', 'w-open-folder']) $(id).addEventListener('click', chooseFolder);
  for (const id of ['btn-open-solution-2', 'w-open-solution']) $(id).addEventListener('click', () => chooseSolution());
  $('w-open-file').addEventListener('click', chooseFiles);
  $('btn-refresh').addEventListener('click', () => {
    if (state.explorerMode === 'project') reloadProjectView();
    else tree.refresh();
    quickOpen.invalidate();
  });
  $('btn-collapse').addEventListener('click', () => (state.explorerMode === 'project' ? slnTree.collapseAll() : tree.collapseAll()));

  fvs.on('menu', onMenu);
  fvs.on('open-folder', (f) => setFolder(f));
  fvs.on('open-solution', (r) => setSolution(r));
  bookmarks = new BookmarkManager({
    samePath,
    getSettings: () => state.settings,
    saveSettings: (patch) => updateSetting(patch),
    openAt: (p, line) => openAt(p, line, 1, 0, false),
    setMessage: (m) => setMessage(m),
  });
  bookmarks.attachEditor(mainEditor);
  monaco.editor.onDidCreateModel((m) => setTimeout(() => !m.isDisposed() && bookmarks.onModel(m), 0));
  for (const m of monaco.editor.getModels()) bookmarks.onModel(m);

  splitCtrl = new SplitEditorController({
    $,
    editorFont: EDITOR_FONT,
    getSettings: () => state.settings,
    wireEditor: (ed) => {
      wireCodeEditor(ed);
      if (debugView) debugView.attachEditor(ed);
      if (bookmarks) bookmarks.attachEditor(ed);
    },
    retainModel,
    releaseModel,
    onCloseFocus: (se) => {
      if (editor === se) editor = mainEditor;
      mainEditor?.focus();
    },
  });
  sessionMgr = new SessionManager({
    getWorkspaceKey: () => workspaceKey(),
    getTabs: () => state.tabs,
    getActive: () => state.active,
    getMainEditor: () => mainEditor,
    getSettings: () => state.settings,
    saveSettings: (patch) => fvs.setSettings(patch),
    openFile: (p, o) => openFile(p, o),
    activate: (t) => activate(t),
    renderTabs: () => renderTabs(),
    setTabs: (list) => (state.tabs = list),
    samePath,
  });
  webDesigner = new WebDesignerController({
    $,
    getSiteRoot: (filePath) => {
      const proj = projectForFile(filePath);
      return (proj && proj.dir) || (state.folder && state.folder.path) || null;
    },
    jumpToSource: (line, col) => {
      if (!state.active || state.active.diff) return;
      const pos = { lineNumber: line, column: col || 1 };
      mainEditor.setPosition(pos);
      mainEditor.revealPositionInCenter(pos);
      if (webDesigner && webDesigner.mode !== 'design') mainEditor.focus();
    },
    applySourceEdit: (startOffset, endOffset, replacement) => {
      const tab = state.active;
      if (!tab || tab.diff || tab.readOnly) return false;
      const model = tab.model;
      const startPos = model.getPositionAt(startOffset);
      const endPos = model.getPositionAt(endOffset);
      const range = new monaco.Range(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column);
      model.pushEditOperations([], [{ range, text: replacement }], () => null);
      return true;
    },
    beforeOpenVisual: () => {
      if (splitCtrl && splitCtrl.tab) closeSplit();
    },
    onLayoutChange: () => {
      if (mainEditor) mainEditor.layout();
    },
    setMessage: (m) => setMessage(m),
  });
  toolbarCtrl = new ToolbarController($, {
    save: () => saveTab(state.active),
    saveAll: () => saveAll(),
    undo: () => runEditorCommand('undo'),
    redo: () => runEditorCommand('redo'),
    setConfig: (c) => onMenu({ cmd: 'config', arg: c }),
    startDebug: () => debugCommand('start'),
    run: () => runBuildTask('run'),
    build: () => runBuildTask('build'),
    toggleComment: () => runEditorCommand('editor.action.commentLine'),
    codeCleanup: () => runCodeCleanup(state.active),
    bookmark: (a) => bookmarkCommand(a),
    toggleSplit: () => toggleSplit(),
    toggleTheme: () => toggleTheme(),
    openOptions: () => openOptions(),
  });
  syncToolbar();
  fvs.on('theme:systemChanged', (nextSys) => {
    systemTheme = nextSys || 'dark';
    if (state.settings.theme === 'system') applyTheme('system');
  });

  // 主動檔案監看事件（外部修改即時同步分頁與檔案樹）
  let watchRefreshTimer = null;
  fvs.on('fs:changed', (payload) => {
    checkExternalChanges();
    if (state.folder && payload && Array.isArray(payload.files) && payload.files.some((f) => /[\\/]\.fvs[\\/]settings\.json$/i.test(f))) {
      loadWorkspaceOverrides(state.folder.path);
    }
    clearTimeout(watchRefreshTimer);
    watchRefreshTimer = setTimeout(() => {
      if (state.explorerMode === 'project') reloadProjectView();
      else tree.refresh();
      quickOpen.invalidate();
      if (scm) scm.schedule(250);
    }, 500);
  });

  fvs.on('app:save-all-then-close', async () => {
    saveSessionNow();
    if (await saveAll()) fvs.closeNow();
  });
  window.addEventListener('beforeunload', () => saveSessionNow());
  window.addEventListener('blur', () => autoSaveDirtyTabs());

  window.addEventListener('focus', () => {
    checkExternalChanges();
    if (scm) scm.schedule(200);
  });

  renderTabs();
  updateStatus();
  renderRecent();

  const startFolder = s.startupFolder || s.lastFolder;
  if (startFolder) {
    await openRecentPath(startFolder);
    await restoreSession();
  }
}

main().catch((e) => {
  console.error(e);
  showError('啟動失敗', e);
});

// 方便除錯
window.__fvs = { state, monaco, get editor() { return editor; }, openFile, openOptions, onMenu, ensureShadowModels, get searchView() { return searchView; }, get quickOpen() { return quickOpen; }, get lsp() { return lsp; }, get outline() { return outline; }, get slnTree() { return slnTree; }, get actions() { return actions; }, get panel() { return panel; }, get scm() { return scm; }, get debugView() { return debugView; }, startDebugging, buildRoslyn: () => buildRoslyn(), get quickDiff() { return quickDiff; }, runBuildTask, runTaskObj, openSolutionPath, openRecentPath, setExplorerMode };
