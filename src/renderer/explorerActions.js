// 方案總管 / 資料夾檢視的右鍵選單與檔案、專案操作（第 4 階段）
import { openDialog, prompt } from './dialog.js';

const fvs = window.fvs;
const basename = (p) => p.split(/[\\/]/).pop();
const dirname = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')));
const isMac = navigator.platform.toLowerCase().includes('mac');
const REVEAL_LABEL = isMac ? '在 Finder 中顯示' : '在檔案總管中顯示';

/**
 * @param {object} ctx
 * @param {()=>any} ctx.getState
 * @param {(p:string, o?:object)=>Promise<any>} ctx.openFile
 * @param {(pairs:string[][])=>Promise<void>} ctx.retarget 改名後更新已開啟的分頁
 * @param {(paths:string[])=>void} ctx.closeUnder 刪除後關閉分頁
 * @param {()=>Promise<void>} ctx.afterChange 重新整理樹與方案
 * @param {(t:string)=>void} ctx.setMessage
 * @param {(title:string, e:any)=>void} ctx.showError
 * @param {(p:string)=>any} ctx.findTab
 * @param {(tab:any)=>Promise<boolean>} ctx.saveTab
 * @param {(tab:any)=>boolean} ctx.isDirty
 * @param {(p:string)=>Promise<void>} ctx.openSolution
 */
export function createExplorerActions(ctx) {
  let clipboard = null; // { paths, project }

  // ------------------------------------------------------------ 專案資訊

  function projectInfo(n) {
    if (!n) return null;
    return { path: n.path, dir: n.dir, sdk: !!n.sdk, lang: n.lang, kind: n.kind, website: !!n.website, rootNamespace: n.rootNamespace, name: n.name };
  }
  function projectOfNode(node) {
    let p = node;
    while (p && p.t !== 'project') p = p.parent;
    return p && !p.missing ? p : null;
  }
  function rootTrees() {
    const st = ctx.getState();
    if (st.solutions && st.solutions.length) return st.solutions.map((s) => s.solution);
    return st.project ? [st.project] : [];
  }
  /** 依路徑找所屬專案（最深的那個） */
  function projectNodeForPath(p) {
    const roots = rootTrees();
    if (!roots.length) return null;
    let best = null;
    const walk = (n) => {
      if (n.t === 'project' && n.dir && !n.missing && (p === n.dir || p.startsWith(n.dir + '/') || p.startsWith(n.dir + '\\'))) {
        if (!best || n.dir.length > best.dir.length) best = n;
      }
      for (const c of n.children || []) if (c.t === 'project' || c.t === 'sfolder') walk(c);
    };
    for (const root of roots) for (const c of root.children || []) walk(c);
    return best;
  }
  function solutionNodeOf(node) {
    let p = node;
    while (p && p.t !== 'solution') p = p.parent;
    return p || null;
  }
  function solutionInfo(node) {
    const st = ctx.getState();
    const s = (node && solutionNodeOf(node)) || st.project;
    if (!s || s.t !== 'solution' || s.projectOnly) return null;
    return { slnPath: s.path, dir: s.dir };
  }
  function allProjects(node) {
    const solNode = node && solutionNodeOf(node);
    const roots = solNode ? [solNode] : rootTrees();
    const out = [];
    const walk = (n) => {
      if (n.t === 'project' && !n.missing && !n.website && /proj$/i.test(n.path || '')) out.push(n);
      for (const c of n.children || []) if (c.t === 'project' || c.t === 'sfolder') walk(c);
    };
    for (const root of roots) for (const c of root.children || []) walk(c);
    return out;
  }
  const isMsbuild = (proj) => !!(proj && /proj$/i.test(proj.path || ''));

  // ------------------------------------------------------------ 執行操作

  /** 專案檔、方案檔在編輯器裡有未儲存的修改時，先存檔 */
  async function guardDirty(paths) {
    for (const p of paths.filter(Boolean)) {
      const tab = ctx.findTab(p);
      if (tab && ctx.isDirty(tab)) {
        const c = await fvs.ask({ type: 'warning', buttons: ['儲存後繼續', '取消'], message: `「${basename(p)}」有未儲存的修改。`, detail: '要先儲存才能修改這個檔案。' });
        if (c !== 0 || !(await ctx.saveTab(tab))) return false;
      }
    }
    return true;
  }

  async function run(name, args, { openCreated = false } = {}) {
    const guard = [args.project && args.project.path, args.slnPath];
    if (!(await guardDirty(guard))) return null;
    try {
      const r = await fvs.op(name, args);
      if (r.renamed && r.renamed.length) await ctx.retarget(r.renamed);
      if (r.removed && r.removed.length) ctx.closeUnder(r.removed);
      await ctx.afterChange();
      if (openCreated && r.main) await ctx.openFile(r.main, { preview: false });
      return r;
    } catch (e) {
      ctx.showError('操作失敗', e);
      return null;
    }
  }

  // ------------------------------------------------------------ 指令

  async function existsPath(p) {
    try {
      await fvs.stat(p);
      return true;
    } catch {
      return false;
    }
  }

  /** 預設名稱已存在時遞增編號（Form1 → Form2），同 Visual Studio */
  async function uniqueName(dir, t) {
    if (t.fixedName || !t.name) return t.fixedName || '';
    const m = t.name.match(/^(.*?)(\d*)$/);
    let n = m[2] ? parseInt(m[2], 10) : 0;
    let cand = t.name;
    while (await existsPath(`${dir}/${cand}${t.ext}`)) cand = `${m[1]}${++n}`;
    return cand + t.ext;
  }

  async function newItem(dir, proj) {
    const lang = proj ? proj.lang : 'other';
    const { items } = await fvs.templates(lang);
    if (!items.length) return;
    let current = items[0];
    let currentDefault = await uniqueName(dir, current);
    const v = await openDialog({
      title: `新增項目${proj ? ` － ${proj.name}` : ''}`,
      fields: [
        { id: 'template', type: 'list', label: '範本', value: current.id, options: items.map((t) => ({ value: t.id, label: t.label, desc: t.ext })) },
        { id: 'name', type: 'text', label: '名稱', value: currentDefault, selectBase: true },
        { id: 'where', type: 'note', label: '位置', value: proj && proj.dir && dir.startsWith(proj.dir) ? (dir.slice(proj.dir.length + 1) || '（專案根目錄）') : dir },
      ],
      okLabel: '新增',
      onChange(id, values, set) {
        if (id !== 'template') return;
        const t = items.find((x) => x.id === values.template);
        const typedBase = values.name.replace(/\.[^.]*$/, '');
        const wasDefault = !values.name || values.name === currentDefault;
        current = t;
        if (t.fixedName || wasDefault) {
          uniqueName(dir, t).then((nm) => {
            currentDefault = nm;
            if (current === t) set('name', nm);
          });
        } else set('name', typedBase + t.ext);
      },
      validate: (v) => (v.name.trim() ? null : '請輸入名稱'),
    });
    if (!v) return;
    await run('newItem', { dir, template: v.template, name: v.name.trim(), project: projectInfo(proj) }, { openCreated: true });
  }

  async function newFolder(dir, proj) {
    const name = await prompt('新增資料夾', '資料夾名稱', 'NewFolder');
    if (name) await run('newFolder', { dir, name, project: projectInfo(proj) });
  }

  async function rename(p, proj) {
    const name = await prompt('重新命名', '新名稱', basename(p), { selectBase: true, okLabel: '重新命名' });
    if (!name || name === basename(p)) return;
    await run('renamePath', { path: p, newName: name, project: projectInfo(proj) });
  }

  async function remove(paths, proj) {
    const names = paths.map(basename);
    const c = await fvs.ask({
      type: 'warning',
      buttons: ['刪除', '取消'],
      message: paths.length === 1 ? `要刪除「${names[0]}」嗎？` : `要刪除這 ${paths.length} 個項目嗎？`,
      detail: `會移到${isMac ? '垃圾桶' : '資源回收筒'}，可以復原。${isMsbuild(proj) ? '\n專案檔中的項目也會一併移除。' : ''}`,
    });
    if (c !== 0) return;
    await run('deletePaths', { paths, project: projectInfo(proj), mode: 'trash' });
  }

  async function exclude(paths, proj) {
    await run('deletePaths', { paths, project: projectInfo(proj), mode: 'exclude' });
    ctx.setMessage('已從專案中排除（檔案仍保留在磁碟上）');
  }

  async function include(paths, proj) {
    await run('includeInProject', { paths, project: projectInfo(proj) });
  }

  async function syncProjectFolder(proj) {
    if (!proj) return;
    const r = await run('syncProjectFolder', { project: projectInfo(proj) });
    if (!r) return;
    if (r.autoManaged) {
      ctx.setMessage(`「${proj.name}」會自動對應資料夾內容，已重新整理`);
      return;
    }
    const fc = (r.addedFiles || []).length;
    const dc = (r.addedFolders || []).length;
    if (!fc && !dc) {
      ctx.setMessage(`「${proj.name}」已與資料夾同步，沒有未關聯的檔案或資料夾`);
      return;
    }
    const parts = [];
    if (fc) parts.push(`${fc} 個檔案`);
    if (dc) parts.push(`${dc} 個資料夾`);
    ctx.setMessage(`已自動同步「${proj.name}」：加入 ${parts.join('、')}`);
  }

  async function addExisting(dir, proj) {
    const files = await fvs.pickFiles({ title: '加入現有項目', multi: true, defaultPath: dir });
    if (files.length) await run('addExisting', { files, targetDir: dir, project: projectInfo(proj) });
  }

  async function addExistingFolder(dir, proj) {
    const folders = await fvs.pickFolders({ title: '加入現有的資料夾', multi: true, defaultPath: dir });
    if (folders.length) await run('addExistingFolders', { folders, targetDir: dir, project: projectInfo(proj) });
  }

  async function newFileQuick(dir, proj) {
    const name = await prompt('新增檔案', '檔案名稱（含副檔名）', '', { placeholder: '例如 Default.aspx、helper.js、notes.txt' });
    if (name) await run('newItem', { dir, template: 'empty', name: name.trim(), project: projectInfo(proj) }, { openCreated: true });
  }

  async function newEditorConfig(dir, proj) {
    const sep = dir.includes('\\') ? '\\' : '/';
    const target = `${dir}${sep}.editorconfig`;
    if (await existsPath(target)) {
      await ctx.openFile(target, { preview: false });
      ctx.setMessage('已開啟現有的 .editorconfig');
      return;
    }
    await run('newItem', { dir, template: 'editorconfig', name: '.editorconfig', project: projectInfo(proj) }, { openCreated: true });
  }

  async function removeItemsFromNode(node, proj) {
    const candidates = (node.children || []).filter((c) => (c.t === 'file' || (c.t === 'folder' && !c.shallow)) && c.path);
    if (!candidates.length) {
      ctx.setMessage('此項目底下沒有可移除的程式或資料夾');
      return;
    }
    const v = await openDialog({
      title: `移除程式或資料夾 － ${node.name}`,
      fields: [{
        id: 'target',
        type: 'list',
        label: '選擇要移除的程式或資料夾',
        value: '0',
        options: candidates.map((c, i) => ({
          value: String(i),
          label: `${c.t === 'folder' ? '📁 ' : '📄 '}${c.name}`,
          desc: c.t === 'folder' ? '資料夾' : '檔案',
        })),
      }],
      okLabel: '移除',
    });
    if (!v) return;
    const picked = candidates[Number(v.target)];
    if (!picked) return;
    const paths = picked.t === 'file' ? [picked.path, ...(picked.children || []).filter((c) => c.t === 'file').map((c) => c.path)] : [picked.path];
    await remove(paths, proj);
  }

  function cut(paths) {
    clipboard = { paths };
    ctx.setMessage(`已剪下 ${paths.length} 個項目，到目的資料夾按右鍵選「貼上」`);
  }

  async function paste(dir) {
    if (!clipboard) return;
    const srcProj = projectNodeForPath(clipboard.paths[0]);
    const dstProj = projectNodeForPath(dir + '/x');
    if ((srcProj && srcProj.path) !== (dstProj && dstProj.path)) {
      ctx.setMessage('目前只支援在同一個專案內搬移');
      return;
    }
    const r = await run('movePaths', { sources: clipboard.paths, targetDir: dir, project: projectInfo(dstProj) });
    if (r) clipboard = null;
  }

  async function newSolutionFolder(parentGuid, targetNode) {
    const sol = solutionInfo(targetNode);
    if (!sol) return;
    const name = await prompt('新增方案資料夾', '名稱', 'NewFolder');
    if (name) await run('slnAddFolder', { slnPath: sol.slnPath, name, parentGuid });
  }

  async function newProject(parentGuid, parentName, targetNode) {
    const sol = solutionInfo(targetNode);
    const st = ctx.getState();
    const baseDir = sol ? sol.dir : st.folder && st.folder.path;
    if (!baseDir) return;
    const { projects } = await fvs.templates('vb');
    const v = await openDialog({
      title: '新增專案（SDK 型，.NET）',
      fields: [
        { id: 'lang', type: 'select', label: '語言', value: 'vb', options: [{ value: 'vb', label: 'Visual Basic' }, { value: 'csharp', label: 'C#' }] },
        { id: 'kind', type: 'list', label: '專案類型', value: projects[0].id, options: projects.map((p) => ({ value: p.id, label: p.label })) },
        { id: 'name', type: 'text', label: '專案名稱', value: '', placeholder: '例如 OrderSystem.Core' },
        { id: 'framework', type: 'select', label: '架構', value: 'net10.0', options: [{ value: 'net10.0', label: '.NET 10（長期支援）' }, { value: 'net8.0', label: '.NET 8' }, { value: 'net9.0', label: '.NET 9' }] },
        { id: 'where', type: 'note', label: '位置', value: baseDir },
      ],
      okLabel: '建立',
      validate: (x) => (/^[A-Za-z_][\w.]*$/.test(x.name.trim()) ? null : '專案名稱請用英文字母、數字、底線或點'),
    });
    if (!v) return;
    await run('slnNewProject', { slnPath: sol ? sol.slnPath : null, baseDir, name: v.name.trim(), lang: v.lang, kind: v.kind, framework: v.framework, parentGuid, parentName });
  }

  async function addExistingProject(parentGuid, parentName, targetNode) {
    const sol = solutionInfo(targetNode);
    if (!sol) return;
    const files = await fvs.pickFiles({ title: '加入現有專案', filters: [{ name: '專案', extensions: ['vbproj', 'csproj', 'fsproj', 'njsproj', 'phpproj'] }], defaultPath: sol.dir });
    if (files[0]) await run('slnAddExistingProject', { slnPath: sol.slnPath, projPath: files[0], parentGuid, parentName });
  }

  async function removeFromSolution(node) {
    const sol = solutionInfo(node);
    if (!sol) return;
    const isFolder = node.t === 'sfolder';
    const c = await fvs.ask({
      type: 'warning',
      buttons: ['移除', '取消'],
      message: `要從方案移除「${node.name}」嗎？`,
      detail: isFolder ? '方案資料夾裡的專案也會一起從方案移除。專案檔案不會刪除。' : '只會從方案移除，專案檔案不會刪除。',
    });
    if (c !== 0) return;
    const rel = node.path ? node.path.slice(sol.dir.length + 1) : null;
    await run('slnRemoveProject', { slnPath: sol.slnPath, guid: node.guid, relPath: rel, isFolder, name: node.name });
  }

  async function addAssemblyRef(proj) {
    const v = await openDialog({
      title: `加入組件參考 － ${proj.name}`,
      fields: [
        { id: 'name', type: 'text', label: '組件名稱', placeholder: '例如 System.Xml、System.Data.Linq', value: '' },
        {
          id: 'hint',
          type: 'text',
          label: '或選擇 DLL 檔（HintPath）',
          value: '',
          button: {
            label: '瀏覽…',
            onClick: async (vals, set) => {
              const f = await fvs.pickFiles({ title: '選擇組件', filters: [{ name: '組件', extensions: ['dll', 'exe'] }] });
              if (f[0]) {
                set('hint', f[0]);
                if (!vals.name) set('name', basename(f[0]).replace(/\.(dll|exe)$/i, ''));
              }
            },
          },
        },
      ],
      okLabel: '加入',
      validate: (x) => (x.name.trim() ? null : '請輸入組件名稱'),
    });
    if (v) await run('addAssemblyRef', { project: projectInfo(proj), name: v.name.trim(), hintPath: v.hint || null });
  }

  async function addProjectRef(proj) {
    const others = allProjects().filter((p) => p.path !== proj.path);
    if (!others.length) {
      ctx.setMessage('方案中沒有其他專案');
      return;
    }
    const v = await openDialog({
      title: `加入專案參考 － ${proj.name}`,
      fields: [{ id: 'p', type: 'list', label: '專案', value: others[0].path, options: others.map((p) => ({ value: p.path, label: p.name, desc: p.framework || '' })) }],
      okLabel: '加入',
    });
    if (v) await run('addProjectRef', { project: projectInfo(proj), refProjPath: v.p });
  }

  function registryOf(proj) {
    if (isMsbuild(proj)) return 'nuget';
    return proj.kind === 'gradle' ? 'maven' : proj.kind;
  }

  async function addPackage(proj, presetId = '') {
    const reg = registryOf(proj);
    const label = { nuget: 'NuGet 套件', npm: 'npm 套件', composer: 'Composer 套件', maven: 'Maven 套件（groupId:artifactId）' }[reg];
    const devLabel = { npm: '開發用（devDependencies）', composer: '開發用（require-dev）', maven: '測試用（test）' }[reg];
    const fields = [
      { id: 'id', type: 'text', label, value: presetId, placeholder: { nuget: 'Dapper', npm: 'express', composer: 'monolog/monolog', maven: 'com.microsoft.sqlserver:mssql-jdbc' }[reg] },
      {
        id: 'version',
        type: 'text',
        label: '版本',
        value: '',
        button: {
          label: '查詢最新版',
          onClick: async (vals, set, status) => {
            if (!vals.id.trim()) return status('請先輸入套件名稱', true);
            status('查詢中…');
            const ver = await fvs.latestVersion({ kind: proj.kind === 'gradle' ? 'gradle' : reg, id: vals.id });
            set('version', ver);
            status(`最新版：${ver}`);
          },
        },
      },
    ];
    if (devLabel) fields.push({ id: 'dev', type: 'checkbox', label: devLabel, value: false });
    const v = await openDialog({ title: `加入套件 － ${proj.name}`, fields, okLabel: '加入', validate: (x) => (x.id.trim() ? null : '請輸入套件名稱') });
    if (!v) return;
    if (!(await guardDirty([proj.path]))) return;
    try {
      const r = await fvs.op('addPackage', { project: projectInfo(proj), id: v.id.trim(), version: v.version.trim(), dev: !!v.dev });
      await ctx.afterChange();
      ctx.setMessage(`已加入 ${v.id.trim()}${r.hint ? '。' + r.hint : ''}`);
    } catch (e) {
      ctx.showError('無法加入套件', e);
    }
  }

  async function removeRef(node, proj) {
    const c = await fvs.ask({ type: 'question', buttons: ['移除', '取消'], message: `要移除參考「${node.name}」嗎？` });
    if (c !== 0) return;
    const type = node.kind === 'package' ? 'package' : node.kind === 'project' ? 'project' : node.kind === 'com' ? 'com' : 'assembly';
    await run('removeRef', { project: projectInfo(proj), type, name: node.name });
  }

  async function renamePackage(node, proj) {
    const src = node.parent;
    const name = await prompt('重新命名套件', '新的套件名稱', node.name, { okLabel: '重新命名' });
    if (!name || name === node.name) return;
    await run('renameJavaPackage', { srcRoot: src.path, oldPkg: node.name, newPkg: name, projectDir: proj ? proj.dir : src.path });
    ctx.setMessage('已更新 package 宣告與專案內的 import（其他引用請用語言伺服器的重新命名）');
  }

  async function newJavaPackage(srcRootPath, base = '') {
    const name = await prompt('新增套件', '套件名稱', base ? base + '.' : '', { placeholder: 'com.abc.mes.service' });
    if (!name) return;
    if (!/^[a-zA-Z_]\w*(\.[a-zA-Z_]\w*)*$/.test(name)) return ctx.setMessage('套件名稱不正確');
    let dir = srcRootPath;
    for (const seg of name.split('.')) {
      const next = `${dir}/${seg}`;
      let ok = true;
      try {
        await fvs.stat(next);
      } catch {
        ok = false;
      }
      if (!ok) await fvs.op('newFolder', { dir, name: seg, project: null });
      dir = next;
    }
    await ctx.afterChange();
  }

  // ------------------------------------------------------------ 右鍵選單

  const SEP = { type: 'separator' };

  /** 收集節點對應的搜尋根目錄（方案會包含外部專案資料夾；方案資料夾會收集旗下所有專案） */
  function collectScopeRoots(node) {
    const out = [];
    const seen = new Set();
    const push = (p) => {
      if (!p || typeof p !== 'string') return;
      const k = p.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push(p);
    };
    const walkProjects = (n) => {
      if (!n) return;
      if (n.t === 'project' && !n.missing && n.dir) push(n.dir);
      for (const c of n.children || []) if (c.t === 'project' || c.t === 'sfolder') walkProjects(c);
    };
    if (!node) return out;
    if (node.t === 'solution') {
      push(node.dir);
      for (const d of node.projectDirs || []) push(d);
      walkProjects(node);
    } else if (node.t === 'workspace') {
      const st = ctx.getState();
      push(node.dir || (st.folder && st.folder.path));
      walkProjects(node);
    } else if (node.t === 'sfolder') {
      walkProjects(node);
    } else if (node.t === 'project') {
      push(node.dir);
    } else if (node.path) {
      push(node.path);
    }
    return out;
  }

  /** 方案總管節點的選單 */
  async function solutionMenu(node) {
    const proj = projectOfNode(node);
    const sol = solutionInfo(node);
    const items = [];
    const act = {};
    const add = (label, fn, opts = {}) => {
      const id = `a${items.length}_${Math.random().toString(36).slice(2, 7)}`;
      act[id] = fn;
      return { id, label, ...opts };
    };
    const pushSearch = (targetLabel, scope) => {
      if (!ctx.searchInScope || !scope || !scope.roots.length) return;
      if (items.length && items[items.length - 1] !== SEP) items.push(SEP);
      items.push(
        add(`在${targetLabel}中尋找…`, () => ctx.searchInScope(scope, 'find')),
        add(`在${targetLabel}中取代…`, () => ctx.searchInScope(scope, 'replace'))
      );
    };
    const msb = isMsbuild(proj);
    const old = msb && !proj.sdk;
    const pathItems = (p) => [add(REVEAL_LABEL, () => fvs.reveal(p)), add('複製完整路徑', () => fvs.copyText(p))];

    switch (node.t) {
      case 'solution':
      case 'workspace': {
        if (sol) {
          items.push(add('建置方案', () => ctx.build(node, 'build')), add('重建方案', () => ctx.build(node, 'rebuild')), add('清除方案', () => ctx.build(node, 'clean')), SEP);
          items.push({
            label: '加入',
            submenu: [add('新增專案…', () => newProject(null, null, node)), add('現有專案…', () => addExistingProject(null, null, node)), SEP, add('新增方案資料夾', () => newSolutionFolder(null, node))],
          });
          pushSearch('方案', { kind: 'solution', label: `方案：${node.name}`, roots: collectScopeRoots(node) });
          items.push(SEP, add('編輯方案檔', () => ctx.openFile(node.path, { preview: false })));
        } else if (node.t === 'workspace') {
          items.push(add('新增 .NET 專案…', () => newProject(null, null, node)));
          pushSearch('工作區', { kind: 'workspace', label: `工作區：${node.name}`, roots: collectScopeRoots(node) });
        } else {
          pushSearch('方案', { kind: 'solution', label: `方案：${node.name}`, roots: collectScopeRoots(node) });
        }
        if (node.t === 'solution') {
          if (ctx.addSolution) items.push(SEP, add('多開其他方案…', () => ctx.addSolution()));
          if (ctx.closeSolution) items.push(add('關閉方案', () => ctx.closeSolution(node)));
        }
        items.push(SEP, ...pathItems(node.path || node.dir));
        break;
      }
      case 'sfolder': {
        items.push({
          label: '加入',
          submenu: [add('新增專案…', () => newProject(node.guid, node.name, node)), add('現有專案…', () => addExistingProject(node.guid, node.name, node)), SEP, add('新增方案資料夾', () => newSolutionFolder(node.guid, node))],
        });
        pushSearch('方案資料夾', { kind: 'sfolder', label: `方案資料夾：${node.name}`, roots: collectScopeRoots(node) });
        items.push(SEP, add('從方案移除', () => removeFromSolution(node)));
        break;
      }
      case 'project': {
        if (!proj) break;
        const addSub = [
          add('新增項目(W)…', () => newItem(proj.dir, proj), { accelerator: isMac ? 'Cmd+Shift+A' : 'Ctrl+Shift+A' }),
          add('現有項目(G)…', () => addExisting(proj.dir, proj), { accelerator: 'Shift+Alt+A' }),
          add('新增資料夾(D)', () => newFolder(proj.dir, proj)),
          add('現有的資料夾(F)…', () => addExistingFolder(proj.dir, proj)),
          SEP,
          add('新增 EditorConfig', () => newEditorConfig(proj.dir, proj)),
          add('新增檔案…', () => newFileQuick(proj.dir, proj)),
        ];
        items.push({ label: '加入', submenu: addSub });
        items.push(add('移除程式或資料夾…', () => removeItemsFromNode(node, proj)));
        items.push(add('自動同步資料夾內容', () => syncProjectFolder(proj)));
        if (msb) {
          items.push({
            label: '加入參考',
            submenu: [add('專案參考…', () => addProjectRef(proj)), add('組件參考…', () => addAssemblyRef(proj), { enabled: old })],
          });
          items.push(add('加入 NuGet 套件…', () => addPackage(proj)));
        } else if (!proj.website && ['npm', 'composer', 'maven', 'gradle'].includes(proj.kind)) {
          items.push(add('加入套件…', () => addPackage(proj)));
        }
        pushSearch('專案', { kind: 'project', label: `專案：${proj.name}`, roots: collectScopeRoots(proj) });
        // 建置與執行（網站專案沒有專案檔建置目標，略過建置與編輯專案檔）
        if (!proj.website) {
          items.push(SEP, add('建置', () => ctx.build(proj, 'build')));
          if (msb) items.push(add('重建', () => ctx.build(proj, 'rebuild')), add('清除', () => ctx.build(proj, 'clean')));
          items.push(add('執行', () => ctx.build(proj, 'run')), add('執行工作…', () => ctx.pickTask(proj)));
          if (sol && msb && /exe/i.test(proj.outputType || '')) {
            items.push(add(ctx.isStartup(proj) ? '✓ 啟始專案' : '設定為啟始專案', () => ctx.setStartup(proj), { enabled: !ctx.isStartup(proj) }));
          }
          items.push(SEP, add(`編輯 ${basename(proj.path)}`, () => ctx.openFile(proj.path, { preview: false })));
        }
        if (sol && node.guid) items.push(SEP, add('從方案移除', () => removeFromSolution(node)));
        if (clipboard) items.push(SEP, add('貼上', () => paste(proj.dir)));
        items.push(SEP, ...pathItems(proj.dir));
        break;
      }
      case 'folder':
      case 'srcroot': {
        const addSub = [
          add('新增項目(W)…', () => newItem(node.path, proj), { accelerator: isMac ? 'Cmd+Shift+A' : 'Ctrl+Shift+A' }),
          add('現有項目(G)…', () => addExisting(node.path, proj), { accelerator: 'Shift+Alt+A' }),
          add('新增資料夾(D)', () => newFolder(node.path, proj)),
          add('現有的資料夾(F)…', () => addExistingFolder(node.path, proj)),
          SEP,
          add('新增 EditorConfig', () => newEditorConfig(node.path, proj)),
          add('新增檔案…', () => newFileQuick(node.path, proj)),
        ];
        if (node.t === 'srcroot' && !node.resource) addSub.push(SEP, add('新增套件…', () => newJavaPackage(node.path)));
        items.push({ label: '加入', submenu: addSub });
        pushSearch('此資料夾', { kind: 'folder', label: `資料夾：${node.name}`, roots: [node.path] });
        if (node.t === 'folder' && !node.shallow) {
          items.push(SEP, add('剪下', () => cut([node.path])));
          if (clipboard) items.push(add('貼上', () => paste(node.path)));
          items.push(add('重新命名…', () => rename(node.path, proj), { accelerator: 'F2' }), add('刪除', () => remove([node.path], proj)));
          if (old && !node.notInProject) items.push(add('從專案中排除', () => exclude([node.path], proj)));
          if (old && node.notInProject) items.push(add('加入至專案', () => include([node.path], proj)));
        } else if (clipboard) items.push(SEP, add('貼上', () => paste(node.path)));
        items.push(SEP, ...pathItems(node.path));
        break;
      }
      case 'package': {
        items.push(add('新增 Java 類別…', () => newItem(node.path, proj)), add('新增子套件…', () => newJavaPackage(node.parent.path, node.name.startsWith('（') ? '' : node.name)));
        pushSearch('此套件', { kind: 'folder', label: `套件：${node.name}`, roots: [node.path] });
        if (!node.name.startsWith('（')) items.push(SEP, add('重新命名套件…', () => renamePackage(node, proj)));
        if (clipboard) items.push(add('貼上', () => paste(node.path)));
        items.push(SEP, ...pathItems(node.path));
        break;
      }
      case 'file': {
        const dir = dirname(node.path);
        // 相依檔（Form1.Designer.vb）跟著主檔處理
        const withDeps = [node.path, ...node.children.filter((c) => c.t === 'file').map((c) => c.path)];
        items.push(add('開啟', () => ctx.openFile(node.path, { preview: false })));
        items.push(SEP, add('剪下', () => cut([node.path])));
        if (clipboard) items.push(add('貼上', () => paste(dir)));
        items.push(add('重新命名…', () => rename(node.path, proj), { accelerator: 'F2' }), add('刪除', () => remove(withDeps, proj)));
        if (old && !node.notInProject && !node.missing) items.push(add('從專案中排除', () => exclude(withDeps, proj)));
        if (old && node.missing) items.push(add('從專案移除遺失的檔案', () => exclude([node.path], proj)));
        if (old && node.notInProject) items.push(add('加入至專案', () => include([node.path], proj)));
        items.push(SEP, ...pathItems(node.path));
        break;
      }
      case 'refs':
      case 'refgroup':
        if (proj && msb) {
          items.push(add('加入專案參考…', () => addProjectRef(proj)));
          if (old) items.push(add('加入組件參考…', () => addAssemblyRef(proj)));
          items.push(add('加入 NuGet 套件…', () => addPackage(proj)));
        } else if (proj) items.push(add('加入套件…', () => addPackage(proj)));
        break;
      case 'ref':
        if (!proj) break;
        if (node.kind === 'package') items.push(add('更新版本…', () => addPackage(proj, node.name)));
        if (['package', 'project', 'assembly', 'com'].includes(node.kind)) items.push(add('移除', () => removeRef(node, proj)));
        if (node.kind === 'project' && node.path) items.push(add('開啟專案檔', () => ctx.openFile(node.path, { preview: false })));
        break;
      case 'script':
        items.push(add(`執行 ${node.name}`, () => ctx.runScript(node)));
        break;
      case 'scripts':
        if (proj) items.push(add('執行工作…', () => ctx.pickTask(proj)));
        break;
      default:
        break;
    }
    if (!items.length) return;
    const id = await fvs.popupMenu(items);
    if (id && act[id]) act[id]();
  }

  /** 資料夾檢視的選單（也會依路徑找出所屬專案，舊式專案一樣同步專案檔） */
  async function folderMenu(p, type) {
    const st = ctx.getState();
    const target = p || (st.folder && st.folder.path);
    if (!target) return;
    const isDir = !p || type === 'dir';
    const dir = isDir ? target : dirname(target);
    const projNode = projectNodeForPath(target);
    const items = [];
    const act = {};
    const add = (label, fn, opts = {}) => {
      const id = `f${items.length}_${Math.random().toString(36).slice(2, 7)}`;
      act[id] = fn;
      return { id, label, ...opts };
    };
    items.push(add('新增檔案…', () => newItem(dir, projNode)), add('新增資料夾', () => newFolder(dir, projNode)));
    if (isDir && ctx.searchInScope) {
      const scope = { kind: 'folder', label: `資料夾：${basename(dir)}`, roots: [dir] };
      items.push(
        SEP,
        add('在此資料夾中尋找…', () => ctx.searchInScope(scope, 'find')),
        add('在此資料夾中取代…', () => ctx.searchInScope(scope, 'replace'))
      );
    }
    if (p) {
      if (/\.(sln|slnx)$/i.test(p)) items.unshift(add('以方案開啟', () => ctx.openSolution(p)), SEP);
      items.push(SEP, add('剪下', () => cut([p])));
      if (clipboard) items.push(add('貼上', () => paste(dir)));
      items.push(add('重新命名…', () => rename(p, projNode), { accelerator: 'F2' }), add('刪除', () => remove([p], projNode)));
    } else if (clipboard) items.push(SEP, add('貼上', () => paste(dir)));
    items.push(SEP, add(REVEAL_LABEL, () => fvs.reveal(target)), add('複製完整路徑', () => fvs.copyText(target)));
    const id = await fvs.popupMenu(items);
    if (id && act[id]) act[id]();
  }

  /** 鍵盤：F2 改名、Delete 刪除 */
  function keyRename(node, p) {
    if (node) {
      if (node.t === 'file' || (node.t === 'folder' && !node.shallow)) return rename(node.path, projectOfNode(node));
      if (node.t === 'package') return renamePackage(node, projectOfNode(node));
      return null;
    }
    if (p) return rename(p, projectNodeForPath(p));
    return null;
  }
  function keyDelete(node, p) {
    if (node) {
      if (node.t === 'file') return remove([node.path, ...node.children.filter((c) => c.t === 'file').map((c) => c.path)], projectOfNode(node));
      if (node.t === 'folder' && !node.shallow) return remove([node.path], projectOfNode(node));
      return null;
    }
    if (p) return remove([p], projectNodeForPath(p));
    return null;
  }

  return {
    solutionMenu,
    folderMenu,
    keyRename,
    keyDelete,
    cut: (paths) => cut(paths),
    paste,
    addPackage,
    newProject,
    newItem,
    newItemForActive: () => {
      const st = ctx.getState();
      const base = st.active ? dirname(st.active.path) : st.folder && st.folder.path;
      if (!base) return;
      newItem(base, projectNodeForPath(base + '/x'));
    },
  };
}
