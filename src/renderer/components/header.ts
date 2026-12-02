/**
 * Header - 顶部导航组件
 */

import { state, KEYS } from '../state/state.js';
import { formatSize, escapeHtml } from '../utils/utils.js';
import { OllamaAPI } from '../api/ollama.js';
import { LLM_PROVIDER_LABELS, type LlmProvider } from '../../shared/contracts/ollama.js';
import { logConnection, logError, logDebug, logInfo } from '../services/log-service.js';
import { openModal, closeModal } from './modal.js';

let connStatusEl: HTMLElement;
let connectionCheckSeq = 0;
let connectionInfoSeq = 0;
let runningModelsSeq = 0;

const LOG_COLLAPSED_KEY = 'metona.layout.logCollapsed';
const WORKSPACE_COLLAPSED_KEY = 'metona.layout.workspaceCollapsed';
const MORE_MENU_IDS = [
  'btnHelp',
  'btnMemory',
  'btnTools',
  'btnTokenDashboard',
  'btnMetrics',
  'btnHistory',
  'btnSearxng',
];

let logCollapsed = false;
let workspaceCollapsed = false;
let wsDrawerOpen = false;
let syncingLog = false;

function readStoredBool(key: string): boolean | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

function storeBool(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    /* localStorage 不可用时仅本次生效 */
  }
}

function isWideLog(): boolean {
  return window.matchMedia('(min-width: 1200px)').matches;
}

function isWideWorkspace(): boolean {
  return window.matchMedia('(min-width: 1024px)').matches;
}

function getLayoutEls(): {
  app: HTMLElement | null;
  log: HTMLElement | null;
  workspace: HTMLElement | null;
  backdrop: HTMLElement | null;
} {
  return {
    app: document.querySelector('#app'),
    log: document.querySelector('#logPanel'),
    workspace: document.querySelector('#workspacePanel'),
    backdrop: document.querySelector('#drawerBackdrop'),
  };
}

function updateDrawerBackdrop(): void {
  const { backdrop } = getLayoutEls();
  if (!backdrop) return;
  const logDrawerOpen = !logCollapsed && !isWideLog() && window.innerWidth >= 1024;
  const workspaceDrawerOpen = !isWideWorkspace() && wsDrawerOpen;
  backdrop.hidden = !(logDrawerOpen || workspaceDrawerOpen);
}

function updateLogButton(): void {
  const btn = document.querySelector('#btnToggleLog');
  if (btn) {
    btn.setAttribute('aria-expanded', String(!logCollapsed));
    btn.setAttribute('title', logCollapsed ? '展开执行日志' : '收起执行日志');
    btn.setAttribute('aria-label', logCollapsed ? '展开执行日志' : '收起执行日志');
  }
}

function setLogCollapsed(collapsed: boolean, persist = true): void {
  const { app, log } = getLayoutEls();
  logCollapsed = collapsed;
  syncingLog = true;
  if (app) app.classList.toggle('log-collapsed', collapsed);
  if (log) log.style.display = collapsed ? 'none' : '';
  syncingLog = false;
  updateLogButton();
  updateDrawerBackdrop();
  if (persist) storeBool(LOG_COLLAPSED_KEY, collapsed);
}

function updateWorkspaceButton(): void {
  const btn = document.querySelector('#btnToggleWorkspace');
  const expanded = isWideWorkspace() ? !workspaceCollapsed : wsDrawerOpen;
  if (btn) {
    btn.setAttribute('aria-expanded', String(expanded));
    btn.setAttribute('title', expanded ? '收起工作空间' : '展开工作空间');
    btn.setAttribute('aria-label', expanded ? '收起工作空间' : '展开工作空间');
  }
  const closeBtn = document.querySelector('#btnCollapseWorkspace');
  if (closeBtn) {
    closeBtn.setAttribute('aria-expanded', String(expanded));
    closeBtn.setAttribute('title', '收起工作空间');
    closeBtn.setAttribute('aria-label', '收起工作空间');
  }
}

function applyWorkspaceVisibility(): void {
  const { app, workspace } = getLayoutEls();
  if (!app || !workspace) return;

  if (isWideWorkspace()) {
    wsDrawerOpen = false;
    app.classList.remove('ws-drawer-open');
    app.classList.toggle('workspace-collapsed', workspaceCollapsed);
    workspace.style.display = workspaceCollapsed ? 'none' : '';
  } else {
    app.classList.remove('workspace-collapsed');
    app.classList.toggle('ws-drawer-open', wsDrawerOpen);
    workspace.style.display = '';
  }
  updateWorkspaceButton();
  updateDrawerBackdrop();
}

function setWorkspaceCollapsed(collapsed: boolean, persist = true): void {
  workspaceCollapsed = collapsed;
  applyWorkspaceVisibility();
  if (persist) storeBool(WORKSPACE_COLLAPSED_KEY, collapsed);
}

function toggleLogPanel(): void {
  setLogCollapsed(!logCollapsed, true);
}

function toggleWorkspacePanel(): void {
  if (isWideWorkspace()) {
    setWorkspaceCollapsed(!workspaceCollapsed, true);
  } else {
    wsDrawerOpen = !wsDrawerOpen;
    applyWorkspaceVisibility();
  }
}

function closeDrawers(): void {
  let changed = false;
  if (!logCollapsed && !isWideLog()) {
    setLogCollapsed(true, true);
    changed = true;
  }
  if (wsDrawerOpen) {
    wsDrawerOpen = false;
    applyWorkspaceVisibility();
    changed = true;
  }
  if (changed) updateDrawerBackdrop();
}

// ── Header “更多”菜单：窄窗口把次要图标移入浮层 ──
let headerMoreInitialized = false;
const headerMoreAnchors = new Map<HTMLElement, { parent: HTMLElement; next: ChildNode | null }>();

function setHeaderMoreMenuOpen(open: boolean): void {
  const menu = document.querySelector<HTMLElement>('#headerMoreMenu');
  const btn = document.querySelector<HTMLElement>('#btnHeaderMore');
  if (!menu || !btn) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
}

function syncHeaderMoreMenu(): void {
  const wrap = document.querySelector('#headerMoreWrap');
  const menu = document.querySelector('#headerMoreMenu');
  const headerRight = document.querySelector('.header-right');
  if (!wrap || !menu || !headerRight) return;

  const compact = window.innerWidth < 1200;
  wrap.classList.toggle('visible', compact);
  if (!compact) {
    setHeaderMoreMenuOpen(false);
    // 按原始顺序恢复，避免图标顺序漂移。
    for (const id of MORE_MENU_IDS) {
      const btn = document.getElementById(id);
      const anchor = btn ? headerMoreAnchors.get(btn) : null;
      if (!btn || !anchor) continue;
      btn.removeAttribute('data-menu-label');
      btn.removeAttribute('role');
      if (anchor.next && anchor.next.parentNode === anchor.parent) {
        anchor.parent.insertBefore(btn, anchor.next);
      } else {
        anchor.parent.appendChild(btn);
      }
    }
    return;
  }

  for (const id of MORE_MENU_IDS) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    if (!headerMoreAnchors.has(btn)) {
      headerMoreAnchors.set(btn, { parent: btn.parentElement as HTMLElement, next: btn.nextSibling });
    }
    const label = btn.getAttribute('aria-label') || btn.getAttribute('title') || id;
    btn.setAttribute('data-menu-label', label);
    btn.setAttribute('role', 'menuitem');
    menu.appendChild(btn);
  }
}

function initHeaderA11y(): void {
  document.querySelectorAll<HTMLElement>('.app-header .icon-btn').forEach((btn) => {
    if (!btn.hasAttribute('aria-label')) {
      const label = btn.getAttribute('title') || btn.textContent?.trim();
      if (label) btn.setAttribute('aria-label', label);
    }
    if (!btn.hasAttribute('title') && btn.getAttribute('aria-label')) {
      btn.setAttribute('title', btn.getAttribute('aria-label') as string);
    }
  });
  document.querySelectorAll('.app-header svg').forEach((svg) => {
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
  });
}

function initHelpModalAccessibility(): void {
  // 帮助模态框在 main.ts 中创建；这里补上统一的模态行为，不改变其开关逻辑。
  const helpModal = document.querySelector('#helpModal') as HTMLElement | null;
  if (!helpModal || helpModal.dataset.modalBound === '1') return;
  helpModal.dataset.modalBound = '1';

  document.querySelector('#btnHelp')?.addEventListener('click', () => openModal(helpModal));
  document.querySelector('#btnCloseHelp')?.addEventListener('click', () => closeModal(helpModal));
  helpModal.addEventListener('click', (e) => {
    if (e.target === helpModal) closeModal(helpModal);
  });
}

function initLayout(): void {
  const { app, log } = getLayoutEls();
  if (!app || !log) return;

  const storedLog = readStoredBool(LOG_COLLAPSED_KEY);
  const storedWorkspace = readStoredBool(WORKSPACE_COLLAPSED_KEY);
  logCollapsed = storedLog ?? !isWideLog();
  workspaceCollapsed = storedWorkspace ?? false;

  setLogCollapsed(logCollapsed, false);
  setWorkspaceCollapsed(workspaceCollapsed, false);

  document.querySelector('#btnToggleLog')?.addEventListener('click', toggleLogPanel);
  document.querySelector('#btnToggleWorkspace')?.addEventListener('click', toggleWorkspacePanel);
  document.querySelector('#btnCollapseWorkspace')?.addEventListener('click', () => {
    if (isWideWorkspace()) setWorkspaceCollapsed(true, true);
    else {
      wsDrawerOpen = false;
      applyWorkspaceVisibility();
    }
  });
  document.querySelector('#drawerBackdrop')?.addEventListener('click', closeDrawers);

  const moreBtn = document.querySelector('#btnHeaderMore');
  moreBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = document.querySelector<HTMLElement>('#headerMoreMenu');
    setHeaderMoreMenuOpen(!!menu?.hidden);
  });
  document.querySelector('#headerMoreMenu')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) setHeaderMoreMenuOpen(false);
  });
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    if (!target.closest('#headerMoreWrap')) setHeaderMoreMenuOpen(false);
  });

  // keybind-manager 的 Ctrl+Shift+L 直接改 logPanel.style.display；
  // 观察它并同步 grid 列、按钮状态与持久化。
  const observer = new MutationObserver(() => {
    if (syncingLog) return;
    const collapsed = log.style.display === 'none';
    if (collapsed !== logCollapsed) setLogCollapsed(collapsed, true);
  });
  observer.observe(log, { attributes: true, attributeFilter: ['style'] });

  if (!headerMoreInitialized) {
    headerMoreInitialized = true;
    syncHeaderMoreMenu();
    window.addEventListener('resize', () => {
      // 1024–1199 默认收起日志；仅在没有用户选择时应用。
      if (readStoredBool(LOG_COLLAPSED_KEY) === null) setLogCollapsed(!isWideLog(), false);
      applyWorkspaceVisibility();
      syncHeaderMoreMenu();
      updateDrawerBackdrop();
    });
  }

  initHeaderA11y();
  initHelpModalAccessibility();
}

function versionProvider(provider?: LlmProvider): LlmProvider {
  return provider ?? 'ollama';
}

export function initHeader(): void {
  connStatusEl = document.querySelector('#connStatus')!;
  initLayout();
}

export async function checkConnection(): Promise<{ ok: boolean; version?: { version: string }; error?: Error }> {
  const api = state.get<OllamaAPI>(KEYS.API);
  if (!api) {
    connectionCheckSeq++;
    return { ok: false, error: new Error('API 未初始化') };
  }
  const requestId = ++connectionCheckSeq;

  connStatusEl.className = 'conn-status pending';
  connStatusEl.querySelector('.status-label')!.textContent = '连接中...';

  try {
    const version = await api.getVersion();
    if (requestId !== connectionCheckSeq) return { ok: true, version };
    const connection = state.get<{ provider?: LlmProvider } | null>('connection', null);
    const provider = version.provider ?? connection?.provider ?? 'ollama';
    const label = provider === 'ollama' ? `Ollama v${version.version}` : LLM_PROVIDER_LABELS[provider];
    connStatusEl.className = 'conn-status connected';
    connStatusEl.title = `已连接 (${label})`;
    connStatusEl.querySelector('.status-label')!.textContent = '已连接';
    logConnection('connected', label);
    return { ok: true, version };
  } catch (err) {
    if (requestId !== connectionCheckSeq) return { ok: false, error: err as Error };
    connStatusEl.className = 'conn-status disconnected';
    connStatusEl.title = '未连接';
    connStatusEl.querySelector('.status-label')!.textContent = '未连接';
    logConnection('disconnected', (err as Error).message);
    return { ok: false, error: err as Error };
  }
}

export async function updateConnectionInfo(): Promise<void> {
  const badge = document.querySelector('#connBadge')!;
  const verEl = document.querySelector('#serverVersion')!;
  const api = state.get<OllamaAPI>(KEYS.API);
  if (!api) {
    connectionInfoSeq++;
    badge.textContent = '✗ 未连接';
    badge.className = 'status-badge error';
    verEl.textContent = '';
    return;
  }
  const requestId = ++connectionInfoSeq;

  const connection = state.get<{ provider?: LlmProvider; mode?: string; remoteKind?: string } | null>(
    'connection',
    null,
  );
  const provider = versionProvider(connection?.provider);
  const modeLabel =
    provider !== 'ollama'
      ? LLM_PROVIDER_LABELS[provider]
      : connection?.mode === 'remote'
        ? connection.remoteKind === 'cloud'
          ? '云端'
          : '远程'
        : '本地';

  badge.textContent = '检测中...';
  badge.className = 'status-badge warning';
  verEl.textContent = '';

  try {
    const version = await api.getVersion();
    if (requestId !== connectionInfoSeq) return;
    badge.textContent = `✓ 已连接 · ${modeLabel}`;
    badge.className = 'status-badge success';
    verEl.textContent = provider === 'ollama' ? `v${version.version}` : LLM_PROVIDER_LABELS[provider];
    logInfo(`LLM 服务版本: ${version.version}（${modeLabel}）`);
  } catch (err) {
    if (requestId !== connectionInfoSeq) return;
    badge.textContent = '✗ 未连接';
    badge.className = 'status-badge error';
    verEl.textContent = '';
    logError('连接检测失败', (err as Error).message);
  }
}

export async function updateRunningModels(): Promise<void> {
  const container = document.querySelector('#runningModels')!;
  const api = state.get<OllamaAPI>(KEYS.API);
  if (!api) {
    runningModelsSeq++;
    container.innerHTML = '<p class="text-muted">无法获取运行信息</p>';
    return;
  }
  const requestId = ++runningModelsSeq;

  try {
    const data = await api.psModels();
    if (requestId !== runningModelsSeq) return;
    if (!data.models || data.models.length === 0) {
      container.innerHTML = '<p class="text-muted">无运行中的模型</p>';
      logDebug('运行中模型: 0');
      return;
    }
    container.innerHTML = data.models
      .map(
        (m) => `
      <div class="running-model">
        <span class="model-name">${escapeHtml(m.name)}</span>
        <span class="model-vram">${formatSize(m.size_vram || 0)} VRAM${m.context_length ? ` · ${Math.round(m.context_length / 1024)}K ctx` : ''}</span>
      </div>
    `,
      )
      .join('');
    logDebug(`运行中模型: ${data.models.length}`, data.models.map((m) => m.name).join(', '));
  } catch {
    if (requestId !== runningModelsSeq) return;
    container.innerHTML = '<p class="text-muted">无法获取运行信息</p>';
  }
}
