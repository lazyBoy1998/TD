'use strict';

/**
 * Lightweight DOM context menu shared by the editor, tab strip, file tree and inputs.
 *
 * Item shapes:
 *   { label, shortcut?, disabled?, danger?, action? }   regular row
 *   { label, children: [...] }                          submenu row
 *   { type: 'separator' } / { type: 'header', label }   divider / caption
 *
 * The menu DOM lives outside the editor root, so it never contributes to block
 * serialization or caret offsets. Submenus open on hover/click to the right
 * (or to the left when they would overflow the viewport).
 */
window.ContextMenu = (function () {
  const panels = []; // deepest last: [{ el, items, activeIndex }]
  let isOpen = false;

  function createPanel(items) {
    const el = document.createElement('div');
    el.className = 'ctx-menu';
    el.setAttribute('role', 'menu');
    el.tabIndex = -1;

    // Keep focus and text selection where they were while the menu is clicked.
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });

    items.forEach((item, index) => {
      if (!item) return;
      if (item.type === 'separator') {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        sep.setAttribute('role', 'separator');
        el.appendChild(sep);
        return;
      }
      if (item.type === 'header') {
        const header = document.createElement('div');
        header.className = 'ctx-label';
        header.textContent = item.label || '';
        el.appendChild(header);
        return;
      }
      const hasChildren = Array.isArray(item.children) && item.children.length > 0;
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'ctx-item'
        + (item.disabled ? ' disabled' : '')
        + (item.danger ? ' danger' : '')
        + (hasChildren ? ' has-sub' : '');
      row.dataset.panel = String(panelIndexOf(el));
      row.dataset.index = String(index);
      row.setAttribute('role', 'menuitem');
      if (hasChildren) row.setAttribute('aria-haspopup', 'menu');

      const label = document.createElement('span');
      label.className = 'ctx-text';
      label.textContent = item.label || '';
      row.appendChild(label);
      if (hasChildren) {
        const arrow = document.createElement('span');
        arrow.className = 'ctx-arrow';
        arrow.textContent = '▸';
        row.appendChild(arrow);
      } else if (item.shortcut) {
        const hint = document.createElement('span');
        hint.className = 'ctx-shortcut';
        hint.textContent = item.shortcut;
        row.appendChild(hint);
      }

      row.addEventListener('mouseenter', () => {
        if (item.disabled) return;
        const panel = panels[panelIndexOf(el)];
        if (panel) setActive(panel, index);
        if (hasChildren) openSubmenu(panelIndexOf(el), index);
        else closePanelsAbove(panelIndexOf(el));
      });
      row.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (item.disabled) return;
        if (hasChildren) openSubmenu(panelIndexOf(el), index);
        else trigger(panelIndexOf(el), index);
      });

      el.appendChild(row);
    });

    return el;
  }

  function panelIndexOf(el) {
    for (let i = 0; i < panels.length; i++) {
      if (panels[i].el === el) return i;
    }
    return -1;
  }

  function rowsOf(panel) {
    return Array.prototype.slice.call(panel.el.querySelectorAll(':scope > .ctx-item'));
  }

  function setActive(panel, index) {
    if (!panel) return;
    panel.activeIndex = index;
    rowsOf(panel).forEach((row) => {
      row.classList.toggle('active', Number(row.dataset.index) === index);
    });
  }

  function enabledIndexes(panel) {
    return rowsOf(panel)
      .filter((row) => !row.classList.contains('disabled'))
      .map((row) => Number(row.dataset.index));
  }

  function moveActive(panel, step) {
    const enabled = enabledIndexes(panel);
    if (!enabled.length) return;
    const pos = enabled.indexOf(panel.activeIndex);
    const next = pos === -1
      ? (step > 0 ? enabled[0] : enabled[enabled.length - 1])
      : enabled[(pos + step + enabled.length) % enabled.length];
    setActive(panel, next);
  }

  function positionPanel(el, x, y, preferLeft) {
    el.style.visibility = 'hidden';
    el.classList.remove('hidden');
    el.style.left = '0px';
    el.style.top = '0px';
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 6;
    let left = x;
    let top = y;
    if (preferLeft) {
      left = x - rect.width - 4;
      if (left < margin) left = Math.max(margin, x + 4);
    } else if (left + rect.width + margin > vw) {
      left = Math.max(margin, x - rect.width);
    }
    if (top + rect.height + margin > vh) top = Math.max(margin, vh - rect.height - margin);
    if (top < margin) top = margin;
    if (left < margin) left = margin;
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
    el.style.visibility = 'visible';
  }

  function closePanelsAbove(depth) {
    while (panels.length > depth + 1) {
      const extra = panels.pop();
      if (extra && extra.el && extra.el.parentNode) extra.el.parentNode.removeChild(extra.el);
    }
  }

  function openSubmenu(depth, index) {
    const parent = panels[depth];
    if (!parent) return;
    const item = parent.items[index];
    if (!item || !Array.isArray(item.children) || !item.children.length) return;
    closePanelsAbove(depth);

    const subItems = item.children;
    const subEl = createPanel(subItems);
    document.body.appendChild(subEl);
    panels.push({ el: subEl, items: subItems, activeIndex: -1 });

    const row = rowsOf(parent).find((r) => Number(r.dataset.index) === index);
    const rowRect = row ? row.getBoundingClientRect() : parent.el.getBoundingClientRect();
    const preferLeft = rowRect.right + subEl.offsetWidth + 8 > window.innerWidth;
    positionPanel(subEl, rowRect.right - 2, rowRect.top - 5, preferLeft);
  }

  function trigger(depth, index) {
    const panel = panels[depth];
    const item = panel && panel.items[index];
    if (!item || item.disabled || typeof item.action !== 'function') return;
    close();
    item.action();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    while (panels.length) {
      const panel = panels.pop();
      if (panel && panel.el && panel.el.parentNode) panel.el.parentNode.removeChild(panel.el);
    }
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    document.removeEventListener('scroll', close, true);
  }

  function onDocMouseDown(e) {
    if (panels.some((panel) => panel.el === e.target || panel.el.contains(e.target))) return;
    close();
  }

  function onKeyDown(e) {
    if (!isOpen) return;
    const panel = panels[panels.length - 1];
    if (!panel) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (panels.length > 1) closePanelsAbove(panels.length - 2);
      else close();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      moveActive(panel, e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'ArrowRight') {
      const item = panel.items[panel.activeIndex];
      if (item && Array.isArray(item.children) && item.children.length) {
        e.preventDefault();
        e.stopPropagation();
        openSubmenu(panels.length - 1, panel.activeIndex);
      }
      return;
    }
    if (e.key === 'ArrowLeft') {
      if (panels.length > 1) {
        e.preventDefault();
        e.stopPropagation();
        closePanelsAbove(panels.length - 2);
      }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      if (panel.activeIndex >= 0) {
        e.preventDefault();
        e.stopPropagation();
        const item = panel.items[panel.activeIndex];
        if (item && Array.isArray(item.children) && item.children.length) {
          openSubmenu(panels.length - 1, panel.activeIndex);
        } else {
          trigger(panels.length - 1, panel.activeIndex);
        }
      }
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  function open(options) {
    const items = ((options && options.items) || []).filter(Boolean);
    if (!items.length) return;
    if (isOpen) close();
    const el = createPanel(items);
    document.body.appendChild(el);
    panels.push({ el, items, activeIndex: -1 });
    const x = typeof options.x === 'number' ? options.x : 0;
    const y = typeof options.y === 'number' ? options.y : 0;
    positionPanel(el, x, y, false);
    isOpen = true;
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', close, true);
  }

  return { open, close };
})();
