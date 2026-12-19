// @vitest-environment jsdom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const noop = () => {};
const asyncNoop = async () => ({ success: true });
const unsub = () => noop;

const bootCallbacks: {
  menu: ((action: string) => void) | null;
  tray: ((action: string) => void) | null;
  quit: (() => void) | null;
  mainLog: ((data: { level: string; message: string; detail?: string }) => void) | null;
  media: Array<() => void>;
} = { menu: null, tray: null, quit: null, mainLog: null, media: [] };

function makeBridge() {
  return {
    isDesktop: true,
    info: async () => ({
      version: '0.18.0',
      platform: 'linux',
      arch: 'x64',
      electronVersion: '45',
      userDataPath: '/tmp',
    }),
    checkUpdate: async () => ({ hasUpdate: false }),
    readAppResource: async () => ({ success: true, content: '' }),
    sys: {
      homeDir: '/home/test',
      tmpDir: '/tmp',
      shell: 'bash',
      arch: 'x64',
      platform: 'linux',
      hostname: 'test',
      username: 'test',
    },
    dialog: { openFile: async () => null, saveFile: async () => null, openDirectory: async () => null },
    fs: {
      readFile: async () => ({ success: true, content: '' }),
      readFileBase64: async () => ({ success: true, content: '', size: 0 }),
      writeFile: asyncNoop,
    },
    tool: {
      execute: async () => ({ success: true }),
      getConfig: async () => ({ allowedDirs: [], blockedDirs: [] }),
      setAllowedDirs: noop,
      setTimeouts: asyncNoop,
    },
    ollama: {
      getConfig: async () => ({
        mode: 'local',
        localUrl: 'http://127.0.0.1:11434',
        remoteUrl: 'https://ollama.com',
        remoteKind: 'cloud',
        contextLength: 131072,
        remoteAutoUnload: true,
        requestTimeoutMs: 900000,
        hasApiKey: false,
        keyStorageAvailable: true,
      }),
      setConfig: async () => ({
        mode: 'local',
        localUrl: 'http://127.0.0.1:11434',
        remoteUrl: 'https://ollama.com',
        remoteKind: 'cloud',
        contextLength: 131072,
        remoteAutoUnload: true,
        requestTimeoutMs: 900000,
        hasApiKey: false,
        keyStorageAvailable: true,
      }),
      setApiKey: async () => ({ success: true, hasApiKey: true }),
      clearApiKey: async () => ({ success: true, hasApiKey: false }),
      test: async () => ({ ok: true, version: '0.40.16', modelCount: 0, latencyMs: 1 }),
      models: async () => ({ models: [] }),
      show: async () => ({ capabilities: [], model_info: {} }),
      ps: async () => ({ models: [] }),
      chat: async () => ({ message: { content: '' } }),
      chatStream: async () => {},
      embed: async () => ({ embedding: [] }),
      unload: async () => ({ success: true, unloaded: 0 }),
      onStreamChunk: unsub,
      onStreamDone: unsub,
    },
    notify: asyncNoop,
    window: { minimize: asyncNoop, maximize: asyncNoop, close: asyncNoop },
    openExternal: asyncNoop,
    onMenuAction: (cb: (action: string) => void) => {
      bootCallbacks.menu = cb;
      return unsub;
    },
    onTrayAction: (cb: (action: string) => void) => {
      bootCallbacks.tray = cb;
      return unsub;
    },
    onAppQuit: (cb: () => void) => {
      bootCallbacks.quit = cb;
      return unsub;
    },
    removeAllListeners: noop,
    onMainLog: (cb: (data: { level: string; message: string; detail?: string }) => void) => {
      bootCallbacks.mainLog = cb;
      return unsub;
    },
    db: {
      saveSession: async () => ({ success: true, id: 's' }),
      getSession: async () => null,
      getAllSessions: async () => [],
      getSessionSummaries: async () => [],
      searchSessions: async () => [],
      getAllSessionsData: async () => ({ sessions: [], messages: [] }),
      deleteSession: asyncNoop,
      clearAllSessions: asyncNoop,
      saveMessage: asyncNoop,
      saveMessagesBatch: asyncNoop,
      getMessages: async () => [],
      getMessageIds: async () => [],
      deleteMessages: async () => ({ success: true }),
      saveSetting: asyncNoop,
      saveSettingsBatch: asyncNoop,
      getSetting: async (_key: string, fallback: unknown) => fallback,
      saveTrace: asyncNoop,
      saveTracesBatch: asyncNoop,
      getTraces: async () => [],
      exportSessions: async () => null,
      importSessions: async () => ({ imported: 0, skipped: 0 }),
      getAllTokenStats: async () => null,
      saveToolAudit: asyncNoop,
      getToolAudits: async () => ({ success: true, audits: [] }),
      getAllToolAudits: async () => ({ success: true, audits: [] }),
      getMemoryEmbeddings: async () => [],
      saveMemoryEmbedding: asyncNoop,
      deleteMemoryEmbeddings: asyncNoop,
      clearMemoryEmbeddings: asyncNoop,
    },
    workspace: {
      getDir: async () => ({ dir: '/tmp/ws', defaultDir: '/tmp/ws' }),
      setDir: async () => ({ success: true, dir: '/tmp/ws' }),
      listDir: async () => [],
      readFile: async () => ({ success: true, content: '' }),
      exec: noop,
      kill: noop,
      onOutput: unsub,
      onExit: unsub,
      execTool: async () => ({ success: true, stdout: '', stderr: '', exitCode: 0 }),
      onCmdOutput: unsub,
      onCmdDone: unsub,
      cmdKill: async () => ({ killed: true }),
    },
    mcp: {
      startServer: asyncNoop,
      stopServer: asyncNoop,
      stopAll: asyncNoop,
      callTool: async () => ({ success: true }),
      getTools: async () => [],
      getStatuses: async () => [],
      refreshTools: async () => [],
    },
    video: {
      extractFrames: async () => ({ success: true, frames: [] }),
      onProgress: unsub,
      removeProgressListener: noop,
    },
    memoryAccess: {
      read: async () => ({ success: true, content: '' }),
      write: asyncNoop,
      init: async () => ({ success: true }),
    },
  };
}

beforeAll(() => {
  const html = fs.readFileSync(path.resolve(__dirname, '../src/renderer/index.html'), 'utf-8');
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? '';
  document.body.innerHTML = body;
  (window as unknown as { metonaDesktop: unknown }).metonaDesktop = makeBridge();
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: (_event: string, cb: () => void) => {
      bootCallbacks.media.push(cb);
    },
    removeEventListener: noop,
  }) as unknown as typeof window.matchMedia;
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    setTimeout(() => cb(Date.now()), 0)) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = ((id: number) => clearTimeout(id)) as typeof window.cancelAnimationFrame;
  window.scrollTo = noop;
});

describe('渲染进程启动 smoke', () => {
  it('main.ts 初始化全部 UI 组件不抛异常', async () => {
    const errors: string[] = [];
    const onError = (e: ErrorEvent) => errors.push(e.message);
    window.addEventListener('error', onError);
    await import('../src/renderer/main.ts');
    await new Promise((r) => setTimeout(r, 50));
    window.removeEventListener('error', onError);
    expect(errors).toEqual([]);
    expect(document.querySelector('.app-title')?.textContent).toBe('Metona Ollama');
  }, 15_000);

  it('菜单/托盘/主进程日志/退出回调可执行', async () => {
    const dispatch = vi.spyOn(HTMLElement.prototype, 'dispatchEvent');
    bootCallbacks.menu?.('new-chat');
    bootCallbacks.menu?.('import');
    bootCallbacks.menu?.('export');
    bootCallbacks.menu?.('help');
    bootCallbacks.tray?.('new-chat');
    expect(dispatch).toHaveBeenCalled();
    dispatch.mockRestore();

    expect(typeof bootCallbacks.mainLog).toBe('function');
    expect(() => bootCallbacks.mainLog?.({ level: 'info', message: 'from main' })).not.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('#logPanelBody')?.textContent).toContain('from main');
    expect(() => bootCallbacks.quit?.()).not.toThrow();
  });

  it('帮助模态框关闭按钮、遮罩与系统主题监听', async () => {
    document.querySelector<HTMLElement>('#btnHelp')?.click();
    expect(document.querySelector<HTMLElement>('#helpModal')?.style.display).toBe('');
    document.querySelector<HTMLElement>('#btnCloseHelp')?.click();
    expect(document.querySelector<HTMLElement>('#helpModal')?.style.display).toBe('none');

    document.querySelector<HTMLElement>('#btnHelp')?.click();
    document.querySelector<HTMLElement>('#helpModal')?.click();
    expect(document.querySelector<HTMLElement>('#helpModal')?.style.display).toBe('none');

    localStorage.setItem('metona-theme', 'auto');
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: noop,
      removeEventListener: noop,
    }) as unknown as typeof window.matchMedia;
    for (const listener of bootCallbacks.media) listener();
    expect(['light', 'dark']).toContain(document.documentElement.getAttribute('data-theme'));
  });

  it('模型切换更新窗口标题，新建会话重置界面', async () => {
    window.dispatchEvent(new CustomEvent('metona:model-changed', { detail: { model: 'qwen3:8b' } }));
    expect(document.title).toContain('qwen3:8b');
    window.dispatchEvent(new CustomEvent('metona:model-changed', { detail: {} }));
    expect(document.title).toBe('Metona Ollama');

    const { state, KEYS } = await import('../src/renderer/state/state.js');
    const before = state.get<{ id: string }>(KEYS.CURRENT_SESSION)?.id;
    document.querySelector<HTMLElement>('#btnNewChat')?.click();
    await new Promise((r) => setTimeout(r, 30));
    const after = state.get<{ id: string }>(KEYS.CURRENT_SESSION)?.id;
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
    expect(state.get(KEYS.IS_STREAMING)).toBe(false);
  });
});
