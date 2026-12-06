// Visual Studio 風格編輯器頂部導覽列（專案 / 類別・型別 / 成員）
import { SymbolKind as K } from '../shared/symbols.mjs';
import { KIND_ICON } from './outline.js';

const CONTAINER_KINDS = new Set([K.Class, K.Module, K.Interface, K.Struct, K.Enum, K.Namespace, K.Package]);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);

/**
 * 從大綱符號樹抽出「型別（容器）」清單，以及各型別底下的成員
 * @param {any[]} symbols
 */
export function extractNavStructure(symbols = []) {
  const containers = [];
  const topMembers = [];

  const collectContainers = (list, prefix = '') => {
    for (const s of list || []) {
      if (CONTAINER_KINDS.has(s.kind)) {
        const displayName = prefix ? `${prefix}.${s.name}` : s.name;
        const ownMembers = [];
        for (const c of s.children || []) {
          if (CONTAINER_KINDS.has(c.kind)) {
            collectContainers([c], displayName);
          } else {
            ownMembers.push(c);
          }
        }
        containers.push({
          key: `${s.line}:${displayName}`,
          name: displayName,
          kind: s.kind,
          line: s.line,
          endLine: s.endLine || s.line,
          members: ownMembers,
        });
      } else {
        topMembers.push(s);
      }
    }
  };

  collectContainers(symbols);
  if (topMembers.length > 0 || containers.length === 0) {
    containers.unshift({
      key: '__global__',
      name: '(全域)',
      kind: K.File,
      line: topMembers[0]?.line || 1,
      endLine: Number.MAX_SAFE_INTEGER,
      members: topMembers,
      isGlobal: true,
    });
  }
  return containers;
}

/** 依游標所在行號找出對應的型別與成員 */
export function findNavAtLine(containers, line) {
  let activeContainer = null;
  for (const c of containers) {
    if (c.isGlobal) continue;
    if (line >= c.line && line <= c.endLine) {
      if (!activeContainer || (c.endLine - c.line) <= (activeContainer.endLine - activeContainer.line)) {
        activeContainer = c;
      }
    }
  }
  if (!activeContainer) activeContainer = containers[0] || null;
  let activeMember = null;
  if (activeContainer) {
    for (const m of activeContainer.members) {
      const end = m.endLine || m.line;
      if (line >= m.line && line <= end) {
        activeMember = m;
        break;
      }
    }
    if (!activeMember) {
      // 游標位於某成員下方但尚未進入下一個成員時，取最接近且不超過游標的成員
      for (const m of activeContainer.members) {
        if (m.line <= line) activeMember = m;
      }
    }
  }
  return { container: activeContainer, member: activeMember };
}

export class NavigationBar {
  /**
   * @param {HTMLElement} el
   * @param {{ onReveal: (line: number) => void }} hooks
   */
  constructor(el, hooks) {
    this.el = el;
    this.hooks = hooks;
    this.visible = true;
    this.tab = null;
    this.projectName = '';
    this.containers = [];
    this.activeContainerKey = '';
    this.activeMemberLine = '';

    this.el.innerHTML = `
      <div class="nav-slot nav-project" title="目前檔案所屬專案">
        <i class="codicon codicon-project nav-icon"></i>
        <span class="nav-project-label">其他檔案</span>
      </div>
      <div class="nav-slot nav-type">
        <i class="codicon codicon-symbol-class nav-icon" id="nav-type-icon"></i>
        <select id="nav-type-select" title="型別 / 類別"></select>
      </div>
      <div class="nav-slot nav-member">
        <i class="codicon codicon-symbol-method nav-icon" id="nav-member-icon"></i>
        <select id="nav-member-select" title="成員 / 方法"></select>
      </div>
    `;

    this.projectLabel = this.el.querySelector('.nav-project-label');
    this.typeIcon = this.el.querySelector('#nav-type-icon');
    this.typeSelect = this.el.querySelector('#nav-type-select');
    this.memberIcon = this.el.querySelector('#nav-member-icon');
    this.memberSelect = this.el.querySelector('#nav-member-select');

    this.typeSelect.addEventListener('change', () => {
      const c = this.containers.find((x) => x.key === this.typeSelect.value);
      if (!c) return;
      this.activeContainerKey = c.key;
      this.renderMembers(c, null);
      if (!c.isGlobal) this.hooks.onReveal(c.line);
      else if (c.members[0]) this.hooks.onReveal(c.members[0].line);
    });

    this.memberSelect.addEventListener('change', () => {
      const line = parseInt(this.memberSelect.value, 10);
      if (line > 0) this.hooks.onReveal(line);
    });
  }

  setVisible(v) {
    this.visible = !!v;
    this.updateVisibility();
  }

  updateVisibility() {
    const show = this.visible && !!this.tab && !this.tab.diff;
    this.el.classList.toggle('hidden', !show);
  }

  setTab(tab, projectName = '', symbols = []) {
    this.tab = tab;
    this.projectName = projectName || '其他檔案';
    this.projectLabel.textContent = this.projectName;
    this.projectLabel.title = this.projectName;
    this.updateVisibility();
    this.setSymbols(tab, symbols);
  }

  setSymbols(tab, symbols = [], cursorLine = 1) {
    if (tab !== this.tab) return;
    this.containers = extractNavStructure(symbols);
    this.typeSelect.innerHTML = this.containers
      .map((c) => `<option value="${esc(c.key)}">${esc(c.name)}</option>`)
      .join('');
    this.updateCursor(cursorLine);
  }

  renderMembers(container, activeMember) {
    if (!container || !container.members.length) {
      this.memberSelect.innerHTML = '<option value="">（無成員）</option>';
      this.memberSelect.disabled = true;
      this.memberIcon.className = 'codicon codicon-symbol-method nav-icon';
      return;
    }
    this.memberSelect.disabled = false;
    this.memberSelect.innerHTML = container.members
      .map((m) => `<option value="${m.line}">${esc(m.name)}${m.detail ? ` ${esc(m.detail)}` : ''}</option>`)
      .join('');
    const target = activeMember || container.members[0];
    if (target) {
      this.memberSelect.value = String(target.line);
      const ic = KIND_ICON[target.kind] || 'symbol-method';
      this.memberIcon.className = `codicon codicon-${ic} sym-${ic} nav-icon`;
    }
  }

  updateCursor(line) {
    if (!this.tab || !this.containers.length) return;
    const { container, member } = findNavAtLine(this.containers, line);
    if (!container) return;
    if (container.key !== this.activeContainerKey) {
      this.activeContainerKey = container.key;
      this.typeSelect.value = container.key;
      const ic = KIND_ICON[container.kind] || 'symbol-class';
      this.typeIcon.className = `codicon codicon-${ic} sym-${ic} nav-icon`;
      this.renderMembers(container, member);
    } else if (member && String(member.line) !== this.memberSelect.value) {
      this.memberSelect.value = String(member.line);
      const ic = KIND_ICON[member.kind] || 'symbol-method';
      this.memberIcon.className = `codicon codicon-${ic} sym-${ic} nav-icon`;
    }
  }
}
