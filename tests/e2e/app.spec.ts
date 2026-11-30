import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const coverageEnabled = process.env.METONA_E2E_COVERAGE === '1';

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  const env = { ...process.env, METONA_E2E: '1' };
  if (coverageEnabled) env.NODE_V8_COVERAGE = resolve('coverage-e2e/main');
  app = await electron.launch({ args: ['.'], env });
  page = await app.firstWindow();
  page.on('pageerror', (err) => console.error('[pageerror]', err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error('[console.error]', msg.text());
  });
  await page.waitForLoadState('domcontentloaded');
  if (coverageEnabled) {
    await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: true });
  }
});

test.afterAll(async () => {
  if (coverageEnabled) {
    const entries = await page.coverage.stopJSCoverage();
    mkdirSync('coverage-e2e', { recursive: true });
    writeFileSync('coverage-e2e/renderer.json', JSON.stringify(entries));
  }
  await app.close();
});

test('主窗口可启动并显示品牌', async () => {
  await expect(page.locator('.app-title')).toHaveText('Metona Ollama');
});

test('preload 领域桥可用（IPC 发送方校验未误伤正常调用）', async () => {
  const info = await page.evaluate(
    () => (window as unknown as { metonaDesktop?: { sys?: { platform?: string } } }).metonaDesktop?.sys,
  );
  expect(info?.platform).toBeTruthy();
  const config = await page.evaluate(() =>
    (
      window as unknown as {
        metonaDesktop?: { ollama?: { getConfig: () => Promise<{ mode: string; provider: string }> } };
      }
    ).metonaDesktop?.ollama?.getConfig(),
  );
  expect(config?.mode).toMatch(/^(local|remote)$/);
  expect(config?.provider).toMatch(/^(ollama|openai|anthropic)$/);
});

test('设置面板包含提供商、本地/远程与上下文数字输入', async () => {
  await page.click('#btnSettings');
  await expect(page.locator('#selectLlmProvider')).toBeVisible();
  await expect(page.locator('#selectLlmProvider option')).toHaveCount(3);
  await expect(page.locator('#selectOllamaMode')).toBeVisible();
  await expect(page.locator('#inputServerUrl')).toBeVisible();
  await expect(page.locator('#inputContextLength')).toHaveAttribute('type', 'number');
  await expect(page.locator('#inputMaxOutputTokens')).toHaveAttribute('type', 'number');
  await expect(page.locator('#selectThinkLevel option[value="max"]')).toHaveCount(1);
  await expect(page.locator('#inputTemperature')).toHaveCount(0);
  await expect(page.locator('#selectContextLength')).toHaveCount(0);
});

test('工具面板严格显示 18 个工具，且无 Plan Mode', async () => {
  await page.keyboard.press('Escape');
  await page.click('#btnTools');
  const cards = page.locator('#toolsGrid .tool-card');
  await expect(cards).toHaveCount(18);
  await expect(page.locator('#badge_plan_track')).toHaveCount(0);
  await expect(page.locator('#togglePlan')).toHaveCount(0);
});

test('帮助面板不再出现 Plan Mode', async () => {
  await page.keyboard.press('Escape');
  await page.click('#btnHelp', { force: true });
  const helpText = await page.locator('#helpModal').innerText();
  expect(helpText.toLowerCase()).not.toContain('plan mode');
  expect(helpText).toContain('18');
});

test('设置面板包含命令超时与 Anthropic 认证方式', async () => {
  await page.keyboard.press('Escape');
  await page.click('#btnSettings');
  await expect(page.locator('#inputCommandTimeout')).toHaveAttribute('type', 'number');
  await expect(page.locator('#selectAnthropicAuthMode option')).toHaveCount(3);
  await page.keyboard.press('Escape');
});

test('搜索栏可打开、输入与关闭', async () => {
  await page.keyboard.press('Escape');
  await page.click('#btnSearch');
  await expect(page.locator('#searchBar')).toBeVisible();
  await page.fill('#searchInput', 'Metona');
  await expect(page.locator('#searchInput')).toHaveValue('Metona');
  await page.click('#searchClose');
  await expect(page.locator('#searchBar')).toBeHidden();
  await expect(page.locator('#searchInput')).toHaveValue('');
});

test('历史记录模态框可打开并 Esc 关闭', async () => {
  await page.keyboard.press('Escape');
  await page.click('#btnHistory');
  await expect(page.locator('#historyModal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#historyModal')).toBeHidden();
});

test('主窗口最小尺寸保证三栏可用', async () => {
  const size = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return win.getMinimumSize();
  });
  expect(size[0]).toBeGreaterThanOrEqual(1024);
  expect(size[1]).toBeGreaterThanOrEqual(700);
});
