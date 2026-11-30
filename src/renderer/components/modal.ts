/**
 * Modal — 统一模态框可访问性与焦点管理
 *
 * 职责：
 * - role="dialog" / aria-modal / aria-labelledby
 * - 打开时聚焦首个可交互元素，关闭时恢复触发元素焦点
 * - Tab 焦点陷阱、Esc 关闭
 * - 背景 inert，避免屏幕阅读器与键盘进入被遮挡区域
 *
 * 使用方式：
 *   openModal(overlayEl, triggerEl, { onClose: () => closeXxx() })
 *   closeModal(overlayEl)
 */

interface ModalEntry {
  el: HTMLElement;
  trigger: HTMLElement | null;
  onClose?: () => void;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const stack: ModalEntry[] = [];
const inerted = new Set<HTMLElement>();
let titleSeq = 0;

function isVisible(el: HTMLElement): boolean {
  if (el.hidden) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  return !el.closest('[hidden]');
}

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.closest('[hidden]')) return false;
    return isVisible(el);
  });
}

function ensureLabelledBy(el: HTMLElement, trigger: HTMLElement | null): void {
  const existing = el.getAttribute('aria-labelledby');
  if (existing && document.getElementById(existing)) return;

  const heading = el.querySelector<HTMLElement>('[data-modal-title], .modal-header h3, h3, h2');
  if (heading) {
    if (!heading.id) heading.id = `modal-title-${++titleSeq}`;
    el.setAttribute('aria-labelledby', heading.id);
    el.removeAttribute('aria-label');
    return;
  }

  const label = trigger?.getAttribute('aria-label') || trigger?.getAttribute('title') || trigger?.textContent?.trim();
  if (label) el.setAttribute('aria-label', label);
}

function syncBackdropInert(): void {
  const active = stack.length > 0 ? stack[stack.length - 1].el : null;

  for (const child of Array.from(document.body.children) as HTMLElement[]) {
    if (child.tagName === 'SCRIPT' || child.tagName === 'STYLE') continue;
    const containsActive = !!active && (child === active || child.contains(active));
    const shouldInert = !!active && !containsActive;

    if (shouldInert && !child.hasAttribute('inert')) {
      child.setAttribute('inert', '');
      inerted.add(child);
    } else if (!shouldInert && inerted.has(child)) {
      child.removeAttribute('inert');
      inerted.delete(child);
    }
  }

  if (!active) {
    for (const el of inerted) el.removeAttribute('inert');
    inerted.clear();
    document.body.classList.remove('has-modal');
  } else {
    document.body.classList.add('has-modal');
  }
}

function focusFirst(el: HTMLElement, preferred?: HTMLElement | null): void {
  const target =
    preferred && el.contains(preferred) && isVisible(preferred)
      ? preferred
      : getFocusable(el).find((item) => item.matches('input, select, textarea, [autofocus]')) ?? getFocusable(el)[0];

  if (target) {
    target.focus();
  } else {
    if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
    el.focus();
  }
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (stack.length === 0) return;
  const entry = stack[stack.length - 1];
  const el = entry.el;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (entry.onClose) entry.onClose();
    else closeModal(el);
    return;
  }

  if (event.key !== 'Tab') return;

  const focusables = getFocusable(el);
  if (focusables.length === 0) {
    event.preventDefault();
    el.focus();
    return;
  }

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement as HTMLElement | null;

  if (!active || !el.contains(active)) {
    event.preventDefault();
    first.focus();
    return;
  }

  if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  }
}

let listening = false;
function ensureListener(): void {
  if (listening) return;
  listening = true;
  document.addEventListener('keydown', onDocumentKeydown, true);
}

export interface OpenModalOptions {
  /** Esc / 点击遮罩等“请求关闭”时执行；应最终调用 closeModal。 */
  onClose?: () => void;
  /** 指定初始焦点元素（必须在模态框内）。 */
  initialFocus?: HTMLElement | null;
}

/** 打开模态框（overlay 根元素，display 由本函数切换）。 */
export function openModal(el: HTMLElement, trigger?: HTMLElement | null, options: OpenModalOptions = {}): void {
  if (!el) return;
  ensureListener();

  const existingIndex = stack.findIndex((entry) => entry.el === el);
  if (existingIndex >= 0) stack.splice(existingIndex, 1);

  const activeTrigger =
    trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);

  el.style.display = '';
  el.hidden = false;
  el.removeAttribute('aria-hidden');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  ensureLabelledBy(el, activeTrigger);

  stack.push({ el, trigger: activeTrigger, onClose: options.onClose });
  syncBackdropInert();
  focusFirst(el, options.initialFocus);
}

/** 关闭指定模态框；省略参数时关闭最上层。 */
export function closeModal(el?: HTMLElement | null): void {
  const index = el ? stack.findIndex((entry) => entry.el === el) : stack.length - 1;
  if (index < 0) {
    if (el) {
      el.style.display = 'none';
      el.setAttribute('aria-hidden', 'true');
    }
    return;
  }

  const [entry] = stack.splice(index, 1);
  entry.el.style.display = 'none';
  entry.el.setAttribute('aria-hidden', 'true');

  syncBackdropInert();

  const top = stack[stack.length - 1];
  if (top) {
    // 嵌套模态框关闭后，把焦点放回上一层，而不是页面背景。
    const topTrigger = top.trigger;
    if (topTrigger && top.el.contains(topTrigger) && isVisible(topTrigger)) {
      topTrigger.focus();
    } else {
      focusFirst(top.el);
    }
    return;
  }

  const trigger = entry.trigger;
  if (trigger && trigger.isConnected && !trigger.closest('[inert]')) {
    trigger.focus();
  }
}

/** 当前是否有模态框打开。 */
export function isModalOpen(): boolean {
  return stack.length > 0;
}

/** 当前最上层模态框元素。 */
export function getOpenModal(): HTMLElement | null {
  return stack.length > 0 ? stack[stack.length - 1].el : null;
}
