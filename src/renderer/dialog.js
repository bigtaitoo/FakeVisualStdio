// 簡單的對話框（輸入名稱、選擇範本、加入套件…）
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]);

/**
 * @param {object} o
 * @param {string} o.title
 * @param {Array<{id:string, label?:string, type:'text'|'select'|'list'|'checkbox'|'note', value?:any, options?:Array<{value:string,label:string,desc?:string}>,
 *   placeholder?:string, selectBase?:boolean, button?:{label:string, onClick:(values:object, set:(id:string,v:any)=>void, status:(t:string)=>void)=>any}}>} o.fields
 * @param {string} [o.okLabel]
 * @param {(values:object)=>string|null} [o.validate] 回傳錯誤訊息
 * @param {(id:string, values:object, set:(id:string,v:any)=>void)=>void} [o.onChange]
 * @returns {Promise<object|null>}
 */
export function openDialog(o) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const box = document.createElement('div');
    box.className = 'modal';
    box.innerHTML = `<div class="modal-title">${esc(o.title)}</div><div class="modal-body"></div><div class="modal-error"></div>
      <div class="modal-buttons"><button class="primary-btn" data-b="ok">${esc(o.okLabel || '確定')}</button><button class="primary-btn secondary" data-b="cancel">取消</button></div>`;
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    const body = box.querySelector('.modal-body');
    const errEl = box.querySelector('.modal-error');
    const inputs = {};
    const values = {};

    const set = (id, v) => {
      values[id] = v;
      const el = inputs[id];
      if (!el) return;
      if (el.type === 'checkbox') el.checked = !!v;
      else if (el.classList && el.classList.contains('modal-list')) {
        for (const r of el.querySelectorAll('.ml-item')) r.classList.toggle('active', r.dataset.value === v);
      } else el.value = v ?? '';
    };
    const status = (t, isErr = false) => {
      errEl.textContent = t || '';
      errEl.classList.toggle('info', !isErr);
    };

    for (const f of o.fields) {
      values[f.id] = f.value ?? (f.type === 'checkbox' ? false : '');
      const row = document.createElement('div');
      row.className = 'modal-row' + (f.type === 'list' ? ' grow' : '');
      if (f.label && f.type !== 'checkbox') {
        const l = document.createElement('label');
        l.textContent = f.label;
        row.appendChild(l);
      }
      let el;
      if (f.type === 'note') {
        el = document.createElement('div');
        el.className = 'modal-note';
        el.textContent = f.value || '';
      } else if (f.type === 'select') {
        el = document.createElement('select');
        el.innerHTML = f.options.map((op) => `<option value="${esc(op.value)}">${esc(op.label)}</option>`).join('');
        el.value = values[f.id];
        el.addEventListener('change', () => {
          values[f.id] = el.value;
          o.onChange && o.onChange(f.id, values, set);
        });
      } else if (f.type === 'list') {
        el = document.createElement('div');
        el.className = 'modal-list';
        el.tabIndex = 0;
        el.innerHTML = f.options
          .map((op) => `<div class="ml-item${op.value === values[f.id] ? ' active' : ''}" data-value="${esc(op.value)}"><span>${esc(op.label)}</span>${op.desc ? `<span class="ml-desc">${esc(op.desc)}</span>` : ''}</div>`)
          .join('');
        el.addEventListener('click', (e) => {
          const it = e.target.closest('.ml-item');
          if (!it) return;
          set(f.id, it.dataset.value);
          o.onChange && o.onChange(f.id, values, set);
        });
        el.addEventListener('dblclick', (e) => e.target.closest('.ml-item') && done(true));
        el.addEventListener('keydown', (e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          const vals = f.options.map((x) => x.value);
          let i = vals.indexOf(values[f.id]);
          i = Math.max(0, Math.min(vals.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
          set(f.id, vals[i]);
          el.querySelector('.ml-item.active')?.scrollIntoView({ block: 'nearest' });
          o.onChange && o.onChange(f.id, values, set);
        });
      } else if (f.type === 'checkbox') {
        const l = document.createElement('label');
        l.className = 'check';
        el = document.createElement('input');
        el.type = 'checkbox';
        el.checked = !!values[f.id];
        el.addEventListener('change', () => {
          values[f.id] = el.checked;
          o.onChange && o.onChange(f.id, values, set);
        });
        l.append(el, document.createTextNode(' ' + (f.label || '')));
        row.appendChild(l);
      } else {
        el = document.createElement('input');
        el.type = 'text';
        el.spellcheck = false;
        el.placeholder = f.placeholder || '';
        el.value = values[f.id];
        el.addEventListener('input', () => {
          values[f.id] = el.value;
          f.touched = true;
          o.onChange && o.onChange(f.id, values, set);
        });
      }
      inputs[f.id] = el;
      if (f.type !== 'checkbox') {
        if (f.button) {
          const wrap = document.createElement('div');
          wrap.className = 'modal-inline';
          const b = document.createElement('button');
          b.className = 'primary-btn secondary small';
          b.textContent = f.button.label;
          b.addEventListener('click', async () => {
            b.disabled = true;
            try {
              await f.button.onClick(values, set, status);
            } catch (e) {
              status(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
            } finally {
              b.disabled = false;
            }
          });
          wrap.append(el, b);
          row.appendChild(wrap);
        } else row.appendChild(el);
      }
      body.appendChild(row);
    }

    const done = (ok) => {
      if (ok) {
        const err = o.validate && o.validate(values);
        if (err) {
          status(err, true);
          return;
        }
      }
      overlay.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(ok ? values : null);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        done(false);
      } else if (e.key === 'Enter' && !e.isComposing && document.activeElement && document.activeElement.tagName !== 'BUTTON') {
        e.preventDefault();
        done(true);
      }
    };
    document.addEventListener('keydown', onKey, true);
    box.querySelector('[data-b=ok]').addEventListener('click', () => done(true));
    box.querySelector('[data-b=cancel]').addEventListener('click', () => done(false));
    overlay.addEventListener('mousedown', (e) => e.target === overlay && done(false));

    // 焦點：第一個文字欄位；selectBase 時只選取副檔名前的部分
    requestAnimationFrame(() => {
      const first = o.fields.find((f) => f.autofocus) || o.fields.find((f) => f.type === 'text');
      if (!first) return;
      const el = inputs[first.id];
      el.focus();
      if (first.selectBase && typeof el.value === 'string') {
        const dot = el.value.lastIndexOf('.');
        el.setSelectionRange(0, dot > 0 ? dot : el.value.length);
      } else el.select && el.select();
    });
  });
}

/** 單一文字欄位 */
export async function prompt(title, label, value = '', opts = {}) {
  const r = await openDialog({
    title,
    fields: [{ id: 'v', type: 'text', label, value, selectBase: opts.selectBase, placeholder: opts.placeholder }],
    okLabel: opts.okLabel,
    validate: (v) => (opts.validate ? opts.validate(v.v) : v.v.trim() ? null : '請輸入名稱'),
  });
  return r ? r.v.trim() : null;
}
