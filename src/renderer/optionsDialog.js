// Visual Studio 風格的「選項」對話框（工具 → 選項 → 文字編輯器 → 副檔名…）
import { EDITOR_EXPERIENCES, experienceLabel, normalizeExt } from './languages.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);

const NAV_GROUPS = [
  {
    id: 'env',
    label: '環境',
    keywords: 'environment theme font encoding 佈景主題 字型 編碼',
    items: [
      { id: 'env.general', label: '一般', keywords: 'theme dark light font size encoding fallback big5 utf8 佈景主題 深色 淺色 字型大小 預設編碼' },
    ],
  },
  {
    id: 'textEditor',
    label: '文字編輯器',
    keywords: 'text editor file extension word wrap tab minimap 副檔名 自動換行 縮排 縮圖',
    items: [
      { id: 'textEditor.general', label: '一般', keywords: 'word wrap tab size minimap whitespace toolbar navbar 自動換行 縮排 縮圖 空白字元 工具列 導覽列' },
      { id: 'textEditor.fileExtension', label: '副檔名', keywords: 'file extension mapping ejs html vb csharp extensionless 副檔名 編輯器 編輯經驗 無副檔名' },
      { id: 'textEditor.codeCleanup', label: '程式碼清除', keywords: 'code cleanup trim whitespace newline format save 程式碼清除 空白 換行 格式化 存檔' },
      { id: 'textEditor.lsp', label: '語言伺服器', keywords: 'lsp language server roslyn intelephense jdtls 智慧提示' },
    ],
  },
];

/**
 * 開啟「選項」對話框
 * @param {object} opts
 * @param {object} opts.settings 目前設定
 * @param {Array<{id:string,label:string}>} opts.encodings 支援的編碼清單
 * @param {string} [opts.initialPage='textEditor.fileExtension'] 預設顯示的頁面 id
 * @param {string} [opts.prefillExt=''] 預先填入的副檔名（例如從狀態列開啟時）
 * @param {() => void} [opts.onOpenLspConfig] 開啟語言伺服器設定檔
 * @returns {Promise<object|null>} 按確定時回傳更新後的設定 patch，取消時回傳 null
 */
export function openOptionsDialog({ settings, encodings = [], initialPage = 'textEditor.fileExtension', prefillExt = '', onOpenLspConfig } = {}) {
  return new Promise((resolve) => {
    // 草稿狀態（按「確定」才會套用）
    const draft = {
      theme: ['dark', 'light', 'system'].includes(settings.theme) ? settings.theme : 'dark',
      fontSize: Number(settings.fontSize) || 14,
      fallbackEncoding: settings.fallbackEncoding || 'cp950',
      autoSave: ['afterDelay', 'onFocusChange'].includes(settings.autoSave) ? settings.autoSave : 'off',
      autoSaveDelay: Math.max(300, Number(settings.autoSaveDelay) || 1500),
      wordWrap: settings.wordWrap === 'on' ? 'on' : 'off',
      tabSize: Number(settings.tabSize) || 4,
      minimap: settings.minimap !== false,
      renderWhitespace: settings.renderWhitespace || 'selection',
      showToolbar: settings.showToolbar !== false,
      showNavbar: settings.showNavbar !== false,
      fileExtensions: { ...(settings.fileExtensions || {}) },
      extensionlessEnabled: !!settings.extensionlessLanguage,
      extensionlessLanguage: settings.extensionlessLanguage || 'vb',
      codeCleanup: {
        trimTrailingWhitespace: settings.codeCleanup?.trimTrailingWhitespace !== false,
        insertFinalNewline: settings.codeCleanup?.insertFinalNewline !== false,
        trimFinalNewlines: settings.codeCleanup?.trimFinalNewlines !== false,
        formatOnCleanup: !!settings.codeCleanup?.formatOnCleanup,
        cleanupOnSave: !!settings.codeCleanup?.cleanupOnSave,
      },
    };

    let activePage = initialPage || 'textEditor.fileExtension';
    let filterText = '';
    const expanded = new Set(NAV_GROUPS.map((g) => g.id));
    let selectedExt = '';

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay options-overlay';

    const box = document.createElement('div');
    box.className = 'modal options-modal';
    box.innerHTML = `
      <div class="options-header">
        <span class="options-title">選項</span>
        <button class="icon-btn options-close" data-b="cancel" title="關閉 (Esc)"><i class="codicon codicon-close"></i></button>
      </div>
      <div class="options-body">
        <aside class="options-nav">
          <div class="options-search-wrap">
            <input type="text" class="options-search" placeholder="搜尋選項" spellcheck="false" />
            <i class="codicon codicon-search options-search-icon"></i>
          </div>
          <div class="options-tree" tabindex="0"></div>
        </aside>
        <section class="options-content"></section>
      </div>
      <div class="options-footer">
        <button class="primary-btn" data-b="ok">確定</button>
        <button class="primary-btn secondary" data-b="cancel">取消</button>
      </div>
    `;
    overlay.appendChild(box);
    document.body.appendChild(overlay);

    const searchInput = box.querySelector('.options-search');
    const treeEl = box.querySelector('.options-tree');
    const contentEl = box.querySelector('.options-content');

    const experienceOptionsHtml = (selectedId) =>
      EDITOR_EXPERIENCES.map((e) => `<option value="${esc(e.id)}"${e.id === selectedId ? ' selected' : ''}>${esc(e.label)}</option>`).join('');

    function renderTree() {
      const q = filterText.trim().toLowerCase();
      treeEl.replaceChildren();
      let firstVisibleItem = null;
      let activeVisible = false;

      for (const group of NAV_GROUPS) {
        const matchedItems = group.items.filter((it) => {
          if (!q) return true;
          return `${group.label} ${group.keywords} ${it.label} ${it.keywords}`.toLowerCase().includes(q);
        });
        if (q && !matchedItems.length) continue;

        const isOpen = q ? true : expanded.has(group.id);
        const gRow = document.createElement('div');
        gRow.className = 'opt-tree-group';
        gRow.innerHTML = `<i class="codicon codicon-chevron-${isOpen ? 'down' : 'right'}"></i><span>${esc(group.label)}</span>`;
        gRow.addEventListener('click', () => {
          if (expanded.has(group.id)) expanded.delete(group.id);
          else expanded.add(group.id);
          renderTree();
        });
        treeEl.appendChild(gRow);

        if (isOpen) {
          for (const it of matchedItems) {
            if (!firstVisibleItem) firstVisibleItem = it.id;
            if (it.id === activePage) activeVisible = true;
            const iRow = document.createElement('div');
            iRow.className = 'opt-tree-item' + (it.id === activePage ? ' active' : '');
            iRow.textContent = it.label;
            iRow.dataset.page = it.id;
            iRow.addEventListener('click', () => {
              activePage = it.id;
              renderTree();
              renderContent();
            });
            treeEl.appendChild(iRow);
          }
        }
      }

      if (q && !activeVisible && firstVisibleItem) {
        activePage = firstVisibleItem;
        const el = treeEl.querySelector(`.opt-tree-item[data-page="${CSS.escape(activePage)}"]`);
        if (el) el.classList.add('active');
        renderContent();
      }
      if (!treeEl.children.length) {
        treeEl.innerHTML = '<div class="opt-tree-empty">找不到符合的選項</div>';
      }
    }

    function renderFileExtensionPage() {
      contentEl.innerHTML = `
        <div class="opt-ext-page">
          <div class="opt-ext-top">
            <div class="opt-field opt-ext-field">
              <label for="opt-ext-input">副檔名(E):</label>
              <input id="opt-ext-input" type="text" spellcheck="false" placeholder="例如 ejs" />
            </div>
            <div class="opt-field opt-editor-field">
              <label for="opt-ext-editor">編輯器(I):</label>
              <select id="opt-ext-editor">${experienceOptionsHtml('html')}</select>
            </div>
            <div class="opt-ext-btns">
              <button type="button" id="opt-ext-add" class="primary-btn small">加入(D)</button>
              <button type="button" id="opt-ext-remove" class="primary-btn secondary small">移除(R)</button>
            </div>
          </div>
          <div id="opt-ext-msg" class="opt-ext-msg"></div>
          <div class="opt-ext-table-wrap" tabindex="0">
            <div class="opt-ext-thead">
              <span class="col-ext">副檔名</span>
              <span class="col-exp">編輯經驗</span>
            </div>
            <div id="opt-ext-rows" class="opt-ext-tbody"></div>
          </div>
          <div class="opt-extless-row">
            <label class="check">
              <input type="checkbox" id="opt-extless-check"${draft.extensionlessEnabled ? ' checked' : ''} />
              <span>將無副檔名的檔案對應到(M):</span>
            </label>
            <select id="opt-extless-select"${draft.extensionlessEnabled ? '' : ' disabled'}>${experienceOptionsHtml(draft.extensionlessLanguage)}</select>
          </div>
        </div>
      `;

      const extInput = contentEl.querySelector('#opt-ext-input');
      const editorSelect = contentEl.querySelector('#opt-ext-editor');
      const addBtn = contentEl.querySelector('#opt-ext-add');
      const removeBtn = contentEl.querySelector('#opt-ext-remove');
      const msgEl = contentEl.querySelector('#opt-ext-msg');
      const tableWrap = contentEl.querySelector('.opt-ext-table-wrap');
      const rowsEl = contentEl.querySelector('#opt-ext-rows');
      const extlessCheck = contentEl.querySelector('#opt-extless-check');
      const extlessSelect = contentEl.querySelector('#opt-extless-select');

      const sortedExts = () => Object.keys(draft.fileExtensions).sort((a, b) => a.localeCompare(b));

      function updateButtons() {
        const norm = normalizeExt(extInput.value);
        const raw = extInput.value.trim();
        addBtn.disabled = !norm;
        addBtn.textContent = norm && draft.fileExtensions[norm] ? '套用(A)' : '加入(D)';
        removeBtn.disabled = !selectedExt || !draft.fileExtensions[selectedExt];
        if (raw && !norm) msgEl.textContent = '副檔名不能包含空白或特殊路徑字元（/ \\ : * ? " < > |）';
        else msgEl.textContent = '';
      }

      function renderRows() {
        const list = sortedExts();
        rowsEl.replaceChildren();
        if (!list.length) {
          rowsEl.innerHTML = '<div class="opt-ext-empty">尚未設定自訂副檔名對應（例如輸入 ejs 並選擇「Web Form / HTML 編輯器」）</div>';
          selectedExt = '';
          updateButtons();
          return;
        }
        if (selectedExt && !draft.fileExtensions[selectedExt]) selectedExt = '';
        for (const ext of list) {
          const langId = draft.fileExtensions[ext];
          const row = document.createElement('div');
          row.className = 'opt-ext-row' + (ext === selectedExt ? ' active' : '');
          row.dataset.ext = ext;
          row.innerHTML = `<span class="col-ext">${esc(ext)}</span><span class="col-exp">${esc(experienceLabel(langId))}</span>`;
          row.addEventListener('click', () => {
            selectedExt = ext;
            extInput.value = ext;
            editorSelect.value = langId;
            renderRows();
          });
          rowsEl.appendChild(row);
        }
        updateButtons();
      }

      function commitAdd() {
        const norm = normalizeExt(extInput.value);
        if (!norm) {
          updateButtons();
          return;
        }
        draft.fileExtensions[norm] = editorSelect.value;
        selectedExt = norm;
        extInput.value = norm;
        renderRows();
        const activeRow = rowsEl.querySelector(`.opt-ext-row[data-ext="${CSS.escape(norm)}"]`);
        if (activeRow) activeRow.scrollIntoView({ block: 'nearest' });
      }

      function commitRemove() {
        if (!selectedExt || !draft.fileExtensions[selectedExt]) return;
        const list = sortedExts();
        const idx = list.indexOf(selectedExt);
        delete draft.fileExtensions[selectedExt];
        const nextList = sortedExts();
        selectedExt = nextList[Math.min(idx, nextList.length - 1)] || '';
        if (selectedExt) {
          extInput.value = selectedExt;
          editorSelect.value = draft.fileExtensions[selectedExt];
        } else {
          extInput.value = '';
        }
        renderRows();
      }

      extInput.addEventListener('input', updateButtons);
      extInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          commitAdd();
        }
      });
      addBtn.addEventListener('click', commitAdd);
      removeBtn.addEventListener('click', commitRemove);

      tableWrap.addEventListener('keydown', (e) => {
        const list = sortedExts();
        if (!list.length) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          let i = list.indexOf(selectedExt);
          i = i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
          selectedExt = list[i];
          extInput.value = selectedExt;
          editorSelect.value = draft.fileExtensions[selectedExt];
          renderRows();
          rowsEl.querySelector('.opt-ext-row.active')?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          commitRemove();
        }
      });

      extlessCheck.addEventListener('change', () => {
        draft.extensionlessEnabled = extlessCheck.checked;
        extlessSelect.disabled = !draft.extensionlessEnabled;
      });
      extlessSelect.addEventListener('change', () => {
        draft.extensionlessLanguage = extlessSelect.value;
      });

      if (prefillExt) {
        const norm = normalizeExt(prefillExt);
        if (norm) {
          extInput.value = norm;
          if (draft.fileExtensions[norm]) {
            selectedExt = norm;
            editorSelect.value = draft.fileExtensions[norm];
          }
        }
      }

      renderRows();
      requestAnimationFrame(() => extInput.focus());
    }

    function renderEnvGeneralPage() {
      const encOptions = (encodings.length ? encodings : [{ id: 'cp950', label: 'Big5 (CP950)' }, { id: 'utf8', label: 'UTF-8' }])
        .map((e) => `<option value="${esc(e.id)}"${e.id === draft.fallbackEncoding ? ' selected' : ''}>${esc(e.label)}</option>`)
        .join('');
      contentEl.innerHTML = `
        <div class="opt-form-page">
          <div class="opt-section-title">環境 — 一般</div>
          <div class="opt-field">
            <label for="opt-theme">佈景主題:</label>
            <select id="opt-theme">
              <option value="dark"${draft.theme === 'dark' ? ' selected' : ''}>深色模式</option>
              <option value="light"${draft.theme === 'light' ? ' selected' : ''}>亮色模式</option>
              <option value="system"${draft.theme === 'system' ? ' selected' : ''}>跟隨系統</option>
            </select>
          </div>
          <div class="opt-field">
            <label for="opt-fontsize">編輯器字型大小 (8–40):</label>
            <input id="opt-fontsize" type="number" min="8" max="40" value="${esc(draft.fontSize)}" />
          </div>
          <div class="opt-field">
            <label for="opt-fallback-enc">預設編碼（無法自動判斷檔案編碼時使用）:</label>
            <select id="opt-fallback-enc">${encOptions}</select>
          </div>
          <div class="opt-field">
            <label for="opt-autosave">自動儲存（Auto Save）:</label>
            <select id="opt-autosave">
              <option value="off"${draft.autoSave === 'off' ? ' selected' : ''}>關閉（手動儲存）</option>
              <option value="afterDelay"${draft.autoSave === 'afterDelay' ? ' selected' : ''}>延遲後自動儲存</option>
              <option value="onFocusChange"${draft.autoSave === 'onFocusChange' ? ' selected' : ''}>切換分頁或失焦時自動儲存</option>
            </select>
          </div>
          <div class="opt-field">
            <label for="opt-autosave-delay">自動儲存延遲（毫秒，300–30000）:</label>
            <input id="opt-autosave-delay" type="number" min="300" max="30000" step="100" value="${esc(draft.autoSaveDelay)}"${draft.autoSave === 'afterDelay' ? '' : ' disabled'} />
          </div>
        </div>
      `;
      contentEl.querySelector('#opt-theme').addEventListener('change', (e) => (draft.theme = e.target.value));
      contentEl.querySelector('#opt-fontsize').addEventListener('change', (e) => {
        const n = Math.min(40, Math.max(8, Number(e.target.value) || 14));
        draft.fontSize = n;
        e.target.value = String(n);
      });
      contentEl.querySelector('#opt-fallback-enc').addEventListener('change', (e) => (draft.fallbackEncoding = e.target.value));
      const delayEl = contentEl.querySelector('#opt-autosave-delay');
      contentEl.querySelector('#opt-autosave').addEventListener('change', (e) => {
        draft.autoSave = e.target.value;
        delayEl.disabled = draft.autoSave !== 'afterDelay';
      });
      delayEl.addEventListener('change', (e) => {
        const n = Math.min(30000, Math.max(300, Number(e.target.value) || 1500));
        draft.autoSaveDelay = n;
        e.target.value = String(n);
      });
    }

    function renderTextEditorGeneralPage() {
      contentEl.innerHTML = `
        <div class="opt-form-page">
          <div class="opt-section-title">文字編輯器 — 一般</div>
          <div class="opt-field">
            <label class="check">
              <input type="checkbox" id="opt-wordwrap"${draft.wordWrap === 'on' ? ' checked' : ''} />
              <span>自動換行</span>
            </label>
          </div>
          <div class="opt-field">
            <label class="check">
              <input type="checkbox" id="opt-minimap"${draft.minimap ? ' checked' : ''} />
              <span>顯示右側程式碼縮圖（Minimap）</span>
            </label>
          </div>
          <div class="opt-field">
            <label for="opt-tabsize">預設 Tab 大小:</label>
            <select id="opt-tabsize">
              ${[2, 4, 8].map((n) => `<option value="${n}"${draft.tabSize === n ? ' selected' : ''}>${n} 個空格</option>`).join('')}
            </select>
          </div>
          <div class="opt-field">
            <label for="opt-whitespace">顯示空白字元:</label>
            <select id="opt-whitespace">
              <option value="none"${draft.renderWhitespace === 'none' ? ' selected' : ''}>不顯示</option>
              <option value="selection"${draft.renderWhitespace === 'selection' ? ' selected' : ''}>僅選取範圍</option>
              <option value="boundary"${draft.renderWhitespace === 'boundary' ? ' selected' : ''}>行首與行尾</option>
              <option value="all"${draft.renderWhitespace === 'all' ? ' selected' : ''}>全部顯示</option>
            </select>
          </div>
        </div>
      `;
      contentEl.querySelector('#opt-wordwrap').addEventListener('change', (e) => (draft.wordWrap = e.target.checked ? 'on' : 'off'));
      contentEl.querySelector('#opt-minimap').addEventListener('change', (e) => (draft.minimap = e.target.checked));
      contentEl.querySelector('#opt-tabsize').addEventListener('change', (e) => (draft.tabSize = Number(e.target.value) || 4));
      contentEl.querySelector('#opt-whitespace').addEventListener('change', (e) => (draft.renderWhitespace = e.target.value));
    }

    function renderCodeCleanupPage() {
      const cc = draft.codeCleanup;
      contentEl.innerHTML = `
        <div class="opt-form-page">
          <div class="opt-section-title">文字編輯器 — 程式碼清除</div>
          <p class="opt-desc">設定「執行程式碼清除」（⇧⌘L / Ctrl+Shift+L）或存檔時要自動執行的整理動作。</p>
          <div class="opt-field">
            <label class="check">
              <input type="checkbox" id="opt-cc-trim"${cc.trimTrailingWhitespace ? ' checked' : ''} />
              <span>移除每行尾端多餘空白與 Tab</span>
            </label>
          </div>
          <div class="opt-field">
            <label class="check">
              <input type="checkbox" id="opt-cc-eof"${cc.insertFinalNewline ? ' checked' : ''} />
              <span>確保檔案結尾有換行符號</span>
            </label>
          </div>
          <div class="opt-field">
            <label class="check">
              <input type="checkbox" id="opt-cc-trim-eof"${cc.trimFinalNewlines ? ' checked' : ''} />
              <span>移除檔案結尾多餘的空白行</span>
            </label>
          </div>
          <div class="opt-field">
            <label class="check">
              <input type="checkbox" id="opt-cc-format"${cc.formatOnCleanup ? ' checked' : ''} />
              <span>執行程式碼清除時一併格式化文件</span>
            </label>
          </div>
          <div class="opt-field">
            <label class="check">
              <input type="checkbox" id="opt-cc-onsave"${cc.cleanupOnSave ? ' checked' : ''} />
              <span>存檔時自動執行程式碼清除</span>
            </label>
          </div>
        </div>
      `;
      contentEl.querySelector('#opt-cc-trim').addEventListener('change', (e) => (cc.trimTrailingWhitespace = e.target.checked));
      contentEl.querySelector('#opt-cc-eof').addEventListener('change', (e) => (cc.insertFinalNewline = e.target.checked));
      contentEl.querySelector('#opt-cc-trim-eof').addEventListener('change', (e) => (cc.trimFinalNewlines = e.target.checked));
      contentEl.querySelector('#opt-cc-format').addEventListener('change', (e) => (cc.formatOnCleanup = e.target.checked));
      contentEl.querySelector('#opt-cc-onsave').addEventListener('change', (e) => (cc.cleanupOnSave = e.target.checked));
    }

    function renderLspPage() {
      contentEl.innerHTML = `
        <div class="opt-form-page">
          <div class="opt-section-title">文字編輯器 — 語言伺服器（LSP）</div>
          <p class="opt-desc">
            VB.NET 與 C# 使用內建的 Roslyn 語言服務；PHP（Intelephense）、Java（Eclipse JDT LS）等外部語言伺服器可在設定檔中啟用。
          </p>
          <div>
            <button type="button" id="opt-open-lsp" class="primary-btn secondary small">開啟 languageServers.json…</button>
          </div>
        </div>
      `;
      contentEl.querySelector('#opt-open-lsp').addEventListener('click', () => {
        done(false);
        if (onOpenLspConfig) onOpenLspConfig();
      });
    }

    function renderContent() {
      switch (activePage) {
        case 'env.general':
          return renderEnvGeneralPage();
        case 'textEditor.general':
          return renderTextEditorGeneralPage();
        case 'textEditor.codeCleanup':
          return renderCodeCleanupPage();
        case 'textEditor.lsp':
          return renderLspPage();
        case 'textEditor.fileExtension':
        default:
          return renderFileExtensionPage();
      }
    }

    const done = (ok) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      if (!ok) return resolve(null);
      resolve({
        theme: draft.theme,
        fontSize: draft.fontSize,
        fallbackEncoding: draft.fallbackEncoding,
        autoSave: draft.autoSave,
        autoSaveDelay: draft.autoSaveDelay,
        wordWrap: draft.wordWrap,
        tabSize: draft.tabSize,
        minimap: draft.minimap,
        renderWhitespace: draft.renderWhitespace,
        showToolbar: draft.showToolbar,
        showNavbar: draft.showNavbar,
        fileExtensions: draft.fileExtensions,
        extensionlessLanguage: draft.extensionlessEnabled ? draft.extensionlessLanguage : '',
        codeCleanup: { ...draft.codeCleanup },
      });
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        done(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
    };

    searchInput.addEventListener('input', () => {
      filterText = searchInput.value;
      renderTree();
    });

    document.addEventListener('keydown', onKey, true);
    box.querySelector('[data-b="ok"]').addEventListener('click', () => done(true));
    for (const btn of box.querySelectorAll('[data-b="cancel"]')) btn.addEventListener('click', () => done(false));
    overlay.addEventListener('mousedown', (e) => e.target === overlay && done(false));

    renderTree();
    renderContent();
  });
}
