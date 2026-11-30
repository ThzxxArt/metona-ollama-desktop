import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 三档视口布局回归：1024×768 / 1280×800 / 1440×900。
 * 使用独立 XDG_CONFIG_HOME，避免污染真实 userData。
 */

const SIZES = [
  { width: 1024, height: 768, log: 0, workspace: 300 },
  { width: 1280, height: 800, log: 240, workspace: 340 },
  { width: 1440, height: 900, log: 280, workspace: 400 },
];

let app: ElectronApplication;
let page: Page;
let configHome = '';

test.beforeAll(async () => {
  configHome = mkdtempSync(join(tmpdir(), 'metona-layout-'));
  const env = {
    ...process.env,
    METONA_E2E: '1',
    XDG_CONFIG_HOME: configHome,
    XDG_CACHE_HOME: join(configHome, 'cache'),
  };
  app = await electron.launch({ args: ['.'], env });
  page = await app.firstWindow();
  page.on('pageerror', (err) => console.error('[layout pageerror]', err.message));
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('#chatArea', { state: 'attached' });
});

test.afterAll(async () => {
  await app.close();
  if (configHome) rmSync(configHome, { recursive: true, force: true });
});

async function resize(width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return;
      // setBounds 不受虚拟屏幕工作区大小限制；setContentSize 在部分 Xvfb 环境会被钳制。
      win.setBounds({ x: 0, y: 0, width: size.width, height: size.height });
      win.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  try {
    await page.waitForFunction(
      (size) => Math.abs(window.innerWidth - size.width) <= 2 && Math.abs(window.innerHeight - size.height) <= 2,
      { width, height },
      { timeout: 3000 },
    );
  } catch {
    // 极小虚拟屏幕仍无法放大窗口时，用 Playwright 视口模拟完成 CSS 布局断言。
    await page.setViewportSize({ width, height });
  }
  // 等待 matchMedia / resize 监听完成一次布局。
  await page.waitForTimeout(250);
}

async function readLayout(): Promise<{
  innerWidth: number;
  innerHeight: number;
  headerOverflow: number;
  docOverflow: number;
  headerHeight: number;
  logVisible: boolean;
  workspaceVisible: boolean;
  inputVisible: boolean;
  log: { x: number; y: number; width: number; height: number };
  main: { x: number; y: number; width: number; height: number };
  workspace: { x: number; y: number; width: number; height: number };
}> {
  return page.evaluate(() => {
    const rect = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const visible = (sel: string) => {
      const el = document.querySelector(sel) as HTMLElement;
      if (!el) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const header = document.querySelector('.app-header') as HTMLElement;
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      headerOverflow: header.scrollWidth - header.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      headerHeight: header.getBoundingClientRect().height,
      logVisible: visible('#logPanel'),
      workspaceVisible: visible('#workspacePanel'),
      inputVisible: visible('#inputArea'),
      log: rect('#logPanel'),
      main: rect('#mainWrap'),
      workspace: rect('#workspacePanel'),
    };
  });
}

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1;
}

for (const size of SIZES) {
  test(`${size.width}×${size.height} 面板不重叠、header 不溢出、输入框可见`, async () => {
    await resize(size.width, size.height);
    const layout = await readLayout();

    expect(layout.innerWidth).toBeGreaterThanOrEqual(size.width - 2);
    expect(layout.headerOverflow).toBeLessThanOrEqual(1);
    expect(layout.docOverflow).toBeLessThanOrEqual(1);
    expect(layout.headerHeight).toBeLessThanOrEqual(70);
    expect(layout.inputVisible).toBe(true);

    // 面板宽度：>=1440 280/400；1200–1439 240/340；1024–1199 日志收起/右 300。
    if (size.log === 0) {
      expect(layout.logVisible).toBe(false);
    } else {
      expect(layout.logVisible).toBe(true);
      expect(Math.abs(layout.log.width - size.log)).toBeLessThanOrEqual(2);
    }
    expect(layout.workspaceVisible).toBe(true);
    expect(Math.abs(layout.workspace.width - size.workspace)).toBeLessThanOrEqual(2);

    // 主区域位于日志与工作空间之间，互不重叠。
    if (layout.logVisible) expect(overlaps(layout.log, layout.main)).toBe(false);
    if (layout.workspaceVisible) expect(overlaps(layout.main, layout.workspace)).toBe(false);
    if (layout.logVisible && layout.workspaceVisible) {
      expect(overlaps(layout.log, layout.workspace)).toBe(false);
    }
  });
}
