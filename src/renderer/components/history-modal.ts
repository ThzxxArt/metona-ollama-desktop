/**
 * HistoryModal - 历史记录面板组件
 */

import { state, KEYS } from '../state/state.js';
import { debounce, escapeHtml, formatTime } from '../utils/utils.js';
import { exportAsMarkdown, exportAsHtml, exportAsTxt, renderMessages, clearMessages } from './chat-area.js';
import { clearToolCardsExternal, clearTerminalExternal } from './workspace-panel.js';
import { showConfirm } from './prompt-modal.js';
import { showToast } from './toast.js';
import { openModal, closeModal } from './modal.js';
import { ChatDB } from '../db/chat-db.js';
import { logSession, logWarn } from '../services/log-service.js';
import type { ChatSession } from '../types.js';

const HISTORY_PAGE_SIZE = 10;

let historyModalEl: HTMLElement;
let historyListEl: HTMLElement;
let historyPaginationEl: HTMLElement;
let historyPage = 1;
let historySearchQuery = '';
let historyLoadSeq = 0;
let historySessionLoadSeq = 0;

export function initHistoryModal(): void {
  historyModalEl = document.querySelector('#historyModal')!;
  historyListEl = document.querySelector('#historyList')!;
  historyPaginationEl = document.querySelector('#historyPagination')!;

  document.querySelector('#btnHistory')!.addEventListener('click', openHistoryModal);
  document.querySelector('#btnCloseHistory')!.addEventListener('click', closeHistoryModal);
  historyModalEl.addEventListener('click', (e) => {
    if (e.target === historyModalEl) closeHistoryModal();
  });

  document.querySelector('#btnExitHistory')!.addEventListener('click', () => {
    (document.querySelector('#btnNewChat') as HTMLElement).click();
  });

  const historySearchInput = document.querySelector('#historySearchInput') as HTMLInputElement;
  const historySearchClear = document.querySelector('#historySearchClear') as HTMLElement;
  const doHistorySearch = debounce(() => {
    historySearchQuery = historySearchInput.value.trim();
    historySearchClear.style.display = historySearchQuery ? '' : 'none';
    historyPage = 1;
    loadHistory();
  }, 250);
  historySearchInput.addEventListener('input', doHistorySearch);
  historySearchClear.addEventListener('click', () => {
    historySearchInput.value = '';
    historySearchQuery = '';
    historySearchClear.style.display = 'none';
    historyPage = 1;
    loadHistory();
  });

  historyListEl.addEventListener('click', async (e) => {
    const target = (e.target as HTMLElement).closest('[data-id]') as HTMLElement;
    if (!target) return;
    const sessionId = target.dataset.id!;
    const db = state.get<ChatDB | null>(KEYS.DB);
    if (!db) return;

    try {
      if (target.classList.contains('btn-delete-session')) {
        if (await showConfirm('确定删除此会话？', '删除会话')) {
          await db.deleteSession(sessionId);
          logSession('删除', sessionId);
          const currentSession = state.get<ChatSession | null>(KEYS.CURRENT_SESSION);
          if (currentSession && currentSession.id === sessionId) {
            (document.querySelector('#btnNewChat') as HTMLElement).click();
          }
          loadHistory();
        }
      } else if (target.classList.contains('btn-export-md')) {
        const session = await db.getSession(sessionId);
        if (session) exportAsMarkdown(session);
      } else if (target.classList.contains('btn-export-html')) {
        const session = await db.getSession(sessionId);
        if (session) exportAsHtml(session);
      } else if (target.classList.contains('btn-export-txt')) {
        const session = await db.getSession(sessionId);
        if (session) exportAsTxt(session);
      } else if (target.classList.contains('history-info') || target.classList.contains('history-item')) {
        loadHistorySession(sessionId);
      }
    } catch (err) {
      logWarn('历史会话操作失败', (err as Error).message);
      showToast(`操作失败: ${(err as Error).message}`, 'error');
    }
  });

  historyListEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const info = (e.target as HTMLElement).closest('.history-info') as HTMLElement | null;
    if (!info) return;
    e.preventDefault();
    info.click();
  });

  historyPaginationEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('.page-btn') as HTMLElement;
    if (!btn || btn.classList.contains('disabled')) return;
    const page = parseInt(btn.dataset.page!);
    if (page && page !== historyPage) {
      historyPage = page;
      loadHistory();
      historyListEl.scrollTop = 0;
    }
  });
}

/** 历史列表条目（摘要形态，不加载消息正文） */
interface HistorySummary {
  id: string;
  title: string;
  model: string;
  created_at: number;
  updated_at: number;
  message_count: number;
}

async function loadHistory(): Promise<void> {
  const requestId = ++historyLoadSeq;
  const db = state.get<ChatDB>(KEYS.DB);
  if (!db) return;

  // 摘要查询：搜索走 SQL LIKE（标题+消息内容），否则单条聚合 SQL。
  // 不再把所有会话的全部消息拉进渲染进程。
  const query = historySearchQuery;
  let summaries: HistorySummary[];
  try {
    summaries = query ? await db.searchSessions(query) : await db.listSessionSummaries();
  } catch (err) {
    if (requestId !== historyLoadSeq) return;
    logWarn('加载历史记录失败', (err as Error).message);
    historyListEl.innerHTML = '<div class="empty-history"><p class="text-muted">加载历史记录失败</p></div>';
    historyPaginationEl.innerHTML = '';
    return;
  }
  // 搜索/翻页/删除都可能并发触发；只允许最新一次请求更新列表。
  if (requestId !== historyLoadSeq) return;

  summaries = [...summaries].sort((a, b) => b.updated_at - a.updated_at);

  if (summaries.length === 0) {
    historyListEl.innerHTML = `<div class="empty-history"><p class="text-muted">${historySearchQuery ? '未找到匹配的会话' : '暂无历史记录'}</p></div>`;
    historyPaginationEl.innerHTML = '';
    return;
  }

  const totalPages = Math.ceil(summaries.length / HISTORY_PAGE_SIZE);
  if (historyPage > totalPages) historyPage = totalPages;

  const start = (historyPage - 1) * HISTORY_PAGE_SIZE;
  const pageSessions = summaries.slice(start, start + HISTORY_PAGE_SIZE);

  historyListEl.innerHTML = pageSessions.map(s => {
    const id = escapeHtml(s.id);
    return `
    <div class="history-item" data-id="${id}">
      <div class="history-info" data-id="${id}" role="button" tabindex="0" aria-label="打开会话：${escapeHtml(s.title)}">
        <div class="history-title">${escapeHtml(s.title)}</div>
        <div class="history-meta">
          <span>${formatTime(s.updated_at)}</span>
          <span>${Number(s.message_count) || 0} 条消息</span>
          <span>${escapeHtml(s.model || '无模型')}</span>
        </div>
      </div>
      <div class="history-actions">
        <button class="icon-btn sm btn-export-md" data-id="${id}" title="导出为 Markdown">📄</button>
        <button class="icon-btn sm btn-export-html" data-id="${id}" title="导出为 HTML">🌐</button>
        <button class="icon-btn sm btn-export-txt" data-id="${id}" title="导出为 TXT">📝</button>
        <button class="icon-btn sm danger btn-delete-session" data-id="${id}" title="删除">🗑️</button>
      </div>
    </div>
  `;
  }).join('');

  if (totalPages <= 1) {
    historyPaginationEl.innerHTML = `<span class="page-info">共 ${summaries.length} 条</span>`;
    return;
  }

  let html = `<span class="page-info">共 ${summaries.length} 条</span><div class="page-buttons">`;
  html += `<button class="page-btn${historyPage <= 1 ? ' disabled' : ''}" data-page="${historyPage - 1}">‹</button>`;
  const range = 2;
  const pages: number[] = [];
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || (i >= historyPage - range && i <= historyPage + range)) pages.push(i);
  }
  let prev = 0;
  for (const p of pages) {
    if (p - prev > 1) html += '<span class="page-ellipsis">…</span>';
    html += `<button class="page-btn${p === historyPage ? ' active' : ''}" data-page="${p}">${p}</button>`;
    prev = p;
  }
  html += `<button class="page-btn${historyPage >= totalPages ? ' disabled' : ''}" data-page="${historyPage + 1}">›</button></div>`;
  historyPaginationEl.innerHTML = html;
}

async function loadHistorySession(sessionId: string): Promise<void> {
  const requestId = ++historySessionLoadSeq;
  const db = state.get<ChatDB>(KEYS.DB);
  if (!db) return;

  let session: ChatSession | null;
  try {
    session = await db.getSession(sessionId);
  } catch (err) {
    if (requestId === historySessionLoadSeq) {
      logWarn('加载会话失败', (err as Error).message);
    }
    return;
  }
  // 快速连续点击时，只允许最后一次点击加载，避免慢响应覆盖新会话。
  if (requestId !== historySessionLoadSeq) return;
  if (!session) {
    logWarn('会话不存在', sessionId);
    return;
  }

  logSession('加载', `${session.title} (${session.messages.length}条消息)`);
  state.set(KEYS.CURRENT_SESSION, session);
  state.set(KEYS.IS_HISTORY_VIEW, true);
  // P1-P1 修复：切换会话时重置已保存消息追踪
  db.resetSavedMsgTracking();

  (document.querySelector('#historyBar') as HTMLElement).style.display = '';
  (document.querySelector('#inputArea') as HTMLElement).style.display = 'none';

  // 切换会话时清理工作空间状态
  clearToolCardsExternal();
  clearTerminalExternal();

  clearMessages();
  renderMessages();
  closeHistoryModal();
}

export function openHistoryModal(): void {
  historyPage = 1;
  historySearchQuery = '';
  historySessionLoadSeq++;
  (document.querySelector('#historySearchInput') as HTMLInputElement).value = '';
  (document.querySelector('#historySearchClear') as HTMLElement).style.display = 'none';
  loadHistory();
  logSession('打开历史记录');
  openModal(historyModalEl);
}

export function closeHistoryModal(): void {
  historySessionLoadSeq++;
  closeModal(historyModalEl);
}
