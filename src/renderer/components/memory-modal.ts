/**
 * MemoryModal — Agent 记忆管理 v2（0.19）
 * 支持搜索、类型筛选、排序、统计、编辑、置顶与删除；存储于工作空间 MEMORY.md。
 */

import {
  loadAllEntries,
  addEntry,
  removeEntryById,
  updateEntryById,
  setEntryPinned,
  DuplicateEntryError,
  type MemoryEntry,
  type MemoryType,
} from '../services/memory-service.js';
import { getEntryCreatedAt, getEntryUpdatedAt } from '../../shared/memory-format.js';
import { showToast } from './toast.js';
import { showPrompt, showConfirm } from './prompt-modal.js';
import { escapeHtml, formatTime } from '../utils/utils.js';
import { openModal, closeModal } from './modal.js';

let modalEl: HTMLElement;
let memoryRenderSeq = 0;
let searchQuery = '';
let typeFilter: 'all' | MemoryType = 'all';
let sortMode: 'group' | 'importance' | 'updated' | 'created' = 'group';

const TYPE_ORDER: MemoryType[] = ['rule', 'preference', 'fact'];
const TYPE_ICONS: Record<string, string> = { rule: '📏', preference: '⚙️', fact: '📌' };
const TYPE_NAMES: Record<string, string> = { rule: '规则', preference: '偏好', fact: '事实' };

function normalizeEntryList(raw: unknown): MemoryEntry[] {
  return Array.isArray(raw) ? (raw as MemoryEntry[]) : [];
}

function estimateListTokens(entries: MemoryEntry[]): number {
  let chars = 0;
  for (const entry of entries) {
    chars += (entry.content || '').length + (entry.tags || []).length * 8 + 32;
  }
  return Math.ceil(chars / 4);
}

function parseTagsInput(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

// ── 初始化 ──

export function initMemoryModal(): void {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'memoryModal';
  overlay.style.display = 'none';
  overlay.innerHTML = `
    <div class="modal">
      <div class="modal-header">
        <h3>🧠 Agent 记忆 (MEMORY.md)</h3>
        <div style="display:flex;align-items:center;gap:8px;">
          <button class="btn btn-sm btn-outline" id="btnAddMemoryLg">＋ 添加</button>
          <button class="icon-btn" id="btnCloseMemoryModal">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="modal-body" style="max-height:72vh;overflow-y:auto;">
        <div class="memory-toolbar">
          <input class="setting-input memory-search-input" id="memorySearchInput" type="text" placeholder="搜索记忆内容 / 标签 / ID..." aria-label="搜索记忆">
          <select class="setting-input memory-filter-select" id="memoryTypeFilter" aria-label="按类型筛选记忆">
            <option value="all">全部类型</option>
            <option value="rule">📏 规则</option>
            <option value="preference">⚙️ 偏好</option>
            <option value="fact">📌 事实</option>
          </select>
          <select class="setting-input memory-sort-select" id="memorySort" aria-label="记忆排序">
            <option value="group">默认分组</option>
            <option value="importance">按重要性</option>
            <option value="updated">最近更新</option>
            <option value="created">最近创建</option>
          </select>
        </div>
        <div class="memory-stats" id="memoryStatsBar"></div>
        <div class="memory-list-simple" id="memoryListSimple"></div>
        <div class="memory-footer-simple" id="memoryFooterSimple" style="text-align:center;padding:16px;color:var(--text-muted);font-size:12px;"></div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  modalEl = overlay;

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeMemoryModal();
  });
  overlay.querySelector('#btnCloseMemoryModal')!.addEventListener('click', closeMemoryModal);
  overlay.querySelector('#btnAddMemoryLg')!.addEventListener('click', openAddDialog);

  const searchInput = overlay.querySelector('#memorySearchInput') as HTMLInputElement;
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    void renderList();
  });
  const filterSelect = overlay.querySelector('#memoryTypeFilter') as HTMLSelectElement;
  filterSelect.addEventListener('change', () => {
    const value = filterSelect.value;
    typeFilter = value === 'rule' || value === 'preference' || value === 'fact' ? value : 'all';
    void renderList();
  });
  const sortSelect = overlay.querySelector('#memorySort') as HTMLSelectElement;
  sortSelect.addEventListener('change', () => {
    const value = sortSelect.value;
    sortMode = value === 'importance' || value === 'updated' || value === 'created' ? value : 'group';
    void renderList();
  });

  // 列表点击：编辑 / 置顶 / 删除
  overlay.querySelector('#memoryListSimple')!.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement;
    const button = target.closest('button');
    if (!button) return;
    const id = button.dataset.id!;
    if (!id) return;

    try {
      const entries = normalizeEntryList(await loadAllEntries());
      const entry = entries.find((item) => item.id === id);
      if (!entry) {
        showToast('记忆不存在或已被删除', 'warning');
        return;
      }

      if (button.classList.contains('memory-item-delete')) {
        if (await showConfirm(`确定删除这条记忆？\n\n${entry.content.slice(0, 100)}`, '删除记忆')) {
          // 按 ID 精确删除，避免子串误匹配
          const result = await removeEntryById(id);
          if (!result.success) {
            showToast(`删除记忆失败: ${result.message}`, 'error');
            return;
          }
          await renderList();
          showToast('记忆已删除', 'info', 1500);
        }
        return;
      }

      if (button.classList.contains('memory-item-pin')) {
        const result = await setEntryPinned(id, !entry.pinned);
        if (!result.success) {
          showToast(`更新置顶失败: ${result.message}`, 'error');
          return;
        }
        await renderList();
        showToast(entry.pinned ? '已取消置顶' : '已置顶记忆', 'success', 1500);
        return;
      }

      if (button.classList.contains('memory-item-edit')) {
        await openEditDialog(entry);
      }
    } catch (err) {
      if (button.classList.contains('memory-item-delete')) {
        showToast(`删除记忆失败: ${(err as Error).message}`, 'error');
      } else if (button.classList.contains('memory-item-pin')) {
        showToast(`更新置顶失败: ${(err as Error).message}`, 'error');
      } else {
        showToast(`更新记忆失败: ${(err as Error).message}`, 'error');
      }
    }
  });

  // header 按钮
  document.querySelector('#btnMemory')?.addEventListener('click', openMemoryModal);
}

// ── 打开/关闭 ──

export async function openMemoryModal(): Promise<void> {
  openModal(modalEl);
  await renderList();
}

export function closeMemoryModal(): void {
  closeModal(modalEl);
}

// ── 列表渲染 ──

function filterAndSortEntries(entries: MemoryEntry[]): MemoryEntry[] {
  let filtered = entries.filter((entry) => {
    if (typeFilter !== 'all' && entry.type !== typeFilter) return false;
    if (!searchQuery) return true;
    const haystack = `${entry.content} ${(entry.tags || []).join(' ')} ${entry.id}`.toLowerCase();
    return haystack.includes(searchQuery);
  });

  if (sortMode === 'importance') {
    filtered = [...filtered].sort((a, b) => b.importance - a.importance || a.id.localeCompare(b.id));
  } else if (sortMode === 'updated') {
    filtered = [...filtered].sort((a, b) => getEntryUpdatedAt(b) - getEntryUpdatedAt(a));
  } else if (sortMode === 'created') {
    filtered = [...filtered].sort((a, b) => getEntryCreatedAt(b) - getEntryCreatedAt(a));
  }
  return filtered;
}

function renderEntryHtml(entry: MemoryEntry): string {
  const stars = '★'.repeat(Math.min(Math.max(1, entry.importance), 10));
  const tags = Array.isArray(entry.tags) ? entry.tags : [];
  const created = getEntryCreatedAt(entry);
  const updated = getEntryUpdatedAt(entry);
  const metaParts: string[] = [];
  if (created > 0) metaParts.push(`创建 ${formatTime(created)}`);
  if (updated > 0 && updated !== created) metaParts.push(`更新 ${formatTime(updated)}`);
  if ((entry.accessCount || 0) > 0) metaParts.push(`访问 ${entry.accessCount} 次`);

  return `<div class="memory-entry-simple${entry.pinned ? ' is-pinned' : ''}" style="padding:10px 14px;margin:4px 0;background:var(--bg-card);border-radius:var(--radius-control);border:1px solid var(--border-subtle);">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
      <div style="flex:1;font-size:13px;line-height:1.5;color:var(--text-primary);white-space:pre-wrap;">${entry.pinned ? '<span class="memory-pin-badge">📌 置顶</span> ' : ''}${escapeHtml(entry.content)}</div>
      <div class="memory-item-actions">
        <button class="memory-item-pin${entry.pinned ? ' active' : ''}" data-id="${escapeHtml(entry.id)}" title="${entry.pinned ? '取消置顶' : '置顶'}" aria-label="${entry.pinned ? '取消置顶' : '置顶'}">📌</button>
        <button class="memory-item-edit" data-id="${escapeHtml(entry.id)}" title="编辑" aria-label="编辑">✎</button>
        <button class="memory-item-delete" data-id="${escapeHtml(entry.id)}" title="删除" aria-label="删除">✕</button>
      </div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px;font-size:11px;color:var(--text-tertiary);">
      <span style="color:var(--accent);">${stars}</span>
      <span>${escapeHtml(entry.id)}</span>
      ${tags.length > 0 ? `<span>🏷 ${escapeHtml(tags.join(', '))}</span>` : ''}
      ${metaParts.length > 0 ? `<span class="memory-entry-meta">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
    </div>
  </div>`;
}

async function renderList(): Promise<void> {
  const requestId = ++memoryRenderSeq;
  const listEl = modalEl.querySelector('#memoryListSimple') as HTMLElement;
  const footerEl = modalEl.querySelector('#memoryFooterSimple') as HTMLElement;
  const statsEl = modalEl.querySelector('#memoryStatsBar') as HTMLElement;

  let entries: MemoryEntry[];
  try {
    entries = normalizeEntryList(await loadAllEntries());
  } catch (err) {
    if (requestId !== memoryRenderSeq) return;
    listEl.innerHTML = `<div style="text-align:center;padding:20px;color:var(--text-muted);">加载失败: ${escapeHtml((err as Error).message)}</div>`;
    if (statsEl) statsEl.textContent = '';
    footerEl.textContent = '';
    return;
  }
  // 打开/添加/删除可能并发触发刷新；只允许最新一次结果更新列表。
  if (requestId !== memoryRenderSeq) return;

  if (entries.length === 0) {
    listEl.innerHTML = `<div style="text-align:center;padding:32px 20px;color:var(--text-muted);">
      <div style="font-size:48px;margin-bottom:12px;">🧠</div>
      <div style="font-size:14px;">暂无记忆</div>
      <div style="font-size:12px;margin-top:8px;color:var(--text-tertiary);">AI 在对话中可通过 memory 工具自动管理记忆<br>工作空间 MEMORY.md 文件存储</div>
    </div>`;
    footerEl.textContent = '在对话中让 AI "记住xxx"即可自动添加记忆';
    if (statsEl) statsEl.textContent = '';
    return;
  }

  const byType: Record<MemoryType, number> = { rule: 0, preference: 0, fact: 0 };
  let pinnedCount = 0;
  for (const entry of entries) {
    if (byType[entry.type] !== undefined) byType[entry.type]++;
    if (entry.pinned) pinnedCount++;
  }
  if (statsEl) {
    statsEl.textContent = `共 ${entries.length} 条 · 📏 规则 ${byType.rule} · ⚙️ 偏好 ${byType.preference} · 📌 事实 ${byType.fact} · 置顶 ${pinnedCount} · 约 ${estimateListTokens(entries)} tokens`;
  }

  const filtered = filterAndSortEntries(entries);
  let html = '';

  if (filtered.length === 0) {
    html = `<div style="text-align:center;padding:24px 12px;color:var(--text-muted);font-size:13px;">未找到匹配的记忆</div>`;
  } else if (sortMode === 'group') {
    for (const type of TYPE_ORDER) {
      const typeEntries = filtered.filter((entry) => entry.type === type);
      if (typeEntries.length === 0) continue;
      html += `<div style="font-size:12px;font-weight:700;color:var(--text-secondary);padding:8px 0 4px;margin-top:8px;">${TYPE_ICONS[type]} ${TYPE_NAMES[type]} (${typeEntries.length})</div>`;
      for (const entry of typeEntries) html += renderEntryHtml(entry);
    }
  } else {
    for (const entry of filtered) {
      const typeLabel = `${TYPE_ICONS[entry.type] || '📌'} ${TYPE_NAMES[entry.type] || entry.type}`;
      html += `<div style="font-size:11px;color:var(--text-tertiary);padding:6px 2px 0;">${typeLabel}</div>`;
      html += renderEntryHtml(entry);
    }
  }

  listEl.innerHTML = html;
  footerEl.textContent = `共 ${entries.length} 条记忆 · 存储于工作空间 MEMORY.md`;
}

// ── 添加 / 编辑对话框 ──

async function openAddDialog(): Promise<void> {
  const type = await showPrompt({
    title: '添加记忆',
    message: '选择记忆类型：',
    type: 'select',
    defaultValue: 'fact',
    options: [
      { value: 'fact', label: '📌 事实 — 项目信息、身份背景' },
      { value: 'preference', label: '⚙️ 偏好 — 语言风格、技术栈偏好' },
      { value: 'rule', label: '📏 规则 — 编码规范、输出要求' },
    ],
  });
  if (type === null) return;
  const memoryType = (type as MemoryType) || 'fact';

  const content = await showPrompt({
    title: '添加记忆',
    message: '请输入记忆内容：',
    type: 'textarea',
    placeholder: '例如：用户正在开发一个 Electron 桌面应用',
  });
  if (!content?.trim()) return;

  const importanceStr = await showPrompt({
    title: '添加记忆',
    message: '重要性（1-10，默认 5）：',
    defaultValue: '5',
    placeholder: '5',
  });
  if (importanceStr === null) return;
  const importance = Math.min(10, Math.max(1, parseInt(importanceStr || '5') || 5));

  const tagsStr = await showPrompt({
    title: '添加记忆',
    message: '标签（逗号分隔，留空则自动提取）：',
    defaultValue: '',
    placeholder: '例如：项目, 技术栈',
  });
  if (tagsStr === null) return;
  const tags = parseTagsInput(tagsStr);

  try {
    await addEntry(memoryType, content.trim(), importance, tags);
    await renderList();
    showToast('记忆已添加', 'success', 1500);
  } catch (err) {
    if (err instanceof DuplicateEntryError) {
      showToast('该记忆已存在，无需重复添加', 'info', 2000);
    } else {
      showToast(`添加失败: ${(err as Error).message}`, 'error');
    }
  }
}

async function openEditDialog(entry: MemoryEntry): Promise<void> {
  const type = await showPrompt({
    title: '编辑记忆',
    message: '选择记忆类型：',
    type: 'select',
    defaultValue: entry.type,
    options: [
      { value: 'fact', label: '📌 事实' },
      { value: 'preference', label: '⚙️ 偏好' },
      { value: 'rule', label: '📏 规则' },
    ],
  });
  if (type === null) return;
  const memoryType = (VALID_EDIT_TYPES as readonly string[]).includes(type) ? (type as MemoryType) : entry.type;

  const content = await showPrompt({
    title: '编辑记忆',
    message: '修改记忆内容：',
    type: 'textarea',
    defaultValue: entry.content,
  });
  if (content === null) return;
  if (!content.trim()) {
    showToast('记忆内容不能为空', 'warning');
    return;
  }

  const importanceStr = await showPrompt({
    title: '编辑记忆',
    message: '重要性（1-10）：',
    defaultValue: String(entry.importance),
    placeholder: '5',
  });
  if (importanceStr === null) return;
  const importance = Math.min(10, Math.max(1, parseInt(importanceStr || String(entry.importance)) || entry.importance));

  const tagsStr = await showPrompt({
    title: '编辑记忆',
    message: '标签（逗号分隔，留空则自动提取）：',
    defaultValue: (entry.tags || []).join(', '),
    placeholder: '例如：项目, 技术栈',
  });
  if (tagsStr === null) return;
  const tags = parseTagsInput(tagsStr);

  try {
    const result = await updateEntryById(entry.id, {
      type: memoryType,
      content: content.trim(),
      importance,
      tags,
    });
    if (!result.success) {
      showToast(`编辑失败: ${result.message}`, 'error');
      return;
    }
    await renderList();
    showToast('记忆已更新', 'success', 1500);
  } catch (err) {
    if (err instanceof DuplicateEntryError) {
      showToast('新内容与已有记忆重复', 'info', 2000);
    } else {
      showToast(`编辑失败: ${(err as Error).message}`, 'error');
    }
  }
}

const VALID_EDIT_TYPES = ['fact', 'preference', 'rule'];
