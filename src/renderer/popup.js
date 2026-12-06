// 狀態列用的小型彈出選單
const el = () => document.getElementById('popup');
let closeHandler = null;

/**
 * @param {HTMLElement} anchor 對齊的元素
 * @param {Array<{title?:string, sep?:boolean, label?:string, hint?:string, checked?:boolean, action?:()=>void}>} items
 */
export function showPopup(anchor, items) {
  hidePopup();
  const box = el();
  box.replaceChildren();
  for (const it of items) {
    const d = document.createElement('div');
    if (it.sep) d.className = 'popup-sep';
    else if (it.title) {
      d.className = 'popup-title';
      d.textContent = it.title;
    } else {
      d.className = 'popup-item' + (it.checked ? ' checked' : '');
      const l = document.createElement('span');
      l.textContent = it.label;
      d.appendChild(l);
      if (it.hint) {
        const h = document.createElement('span');
        h.className = 'hint';
        h.textContent = it.hint;
        d.appendChild(h);
      }
      d.addEventListener('click', (e) => {
        e.stopPropagation();
        hidePopup();
        it.action && it.action();
      });
    }
    box.appendChild(d);
  }
  box.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  const w = box.offsetWidth;
  const h = box.offsetHeight;
  box.style.left = `${Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4))}px`;
  box.style.top = `${Math.max(4, r.top - h - 4)}px`;

  closeHandler = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    if (e.type === 'mousedown' && box.contains(e.target)) return;
    hidePopup();
  };
  setTimeout(() => {
    document.addEventListener('mousedown', closeHandler, true);
    document.addEventListener('keydown', closeHandler, true);
  });
}

export function hidePopup() {
  el().classList.add('hidden');
  if (closeHandler) {
    document.removeEventListener('mousedown', closeHandler, true);
    document.removeEventListener('keydown', closeHandler, true);
    closeHandler = null;
  }
}
