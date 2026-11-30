import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { TOOL_DEFINITIONS } from '../src/renderer/services/tools/catalog.js';

const root = process.cwd();
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf-8');
const pkg = JSON.parse(read('package.json')) as { version: string };

const userDocs = [
  'README.md',
  'README.en.md',
  'docs/ARCHITECTURE.md',
  'docs/DEVELOPMENT.md',
  'docs/SECURITY.md',
  'docs/OLLAMA-CONNECTION.md',
  'docs/OLLAMA-API.md',
  'docs/TESTING.md',
  'src/renderer/index.html',
];

describe('docs consistency — 版本与工具事实源', () => {
  it('package.json 版本已同步到 index 与 README 下载表', () => {
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(read('src/renderer/index.html')).toContain(`v${pkg.version}`);
    expect(read('README.md')).toContain(`v${pkg.version}`);
    expect(read('README.en.md')).toContain(`v${pkg.version}`);
  });

  it('内置工具数量严格为 18', () => {
    expect(TOOL_DEFINITIONS).toHaveLength(18);
    expect(read('src/renderer/index.html')).toContain('18 个内置工具');
  });

  it('Git 子命令数量与 catalog enum 一致（16）', () => {
    const git = TOOL_DEFINITIONS.find((tool) => tool.function.name === 'git');
    const action = git?.function.parameters.properties.action;
    expect(action?.enum).toHaveLength(16);
    expect(read('src/renderer/index.html')).toContain('16 个子命令');
    expect(read('docs/assets/screenshots/tools.svg')).toContain('16 个子命令');
    for (const doc of userDocs) {
      expect(read(doc), doc).not.toMatch(/Git\s*17|17\s*个子命令/);
    }
  });
});

describe('docs consistency — 已淘汰的说法不再出现', () => {
  it('不出现模型名清单式输出参数说明', () => {
    for (const doc of userDocs) {
      const content = read(doc);
      expect(content, doc).not.toMatch(/o1\/o3\/o4\/gpt-5/);
      expect(content, doc).not.toMatch(/推理模型[^\n]{0,40}max_completion_tokens/);
    }
  });

  it('不声称按模型 context_length 钳制用户设置', () => {
    for (const doc of userDocs) {
      expect(read(doc), doc).not.toMatch(/会按模型[^\n]{0,40}context_length[^\n]{0,20}钳制/);
      expect(read(doc), doc).not.toMatch(/min\(用户设置/);
      expect(read(doc), doc).not.toMatch(/min\(设置值/);
    }
  });

  it('测试基线不再写 75 个文件', () => {
    const unitCount = fs.readdirSync(path.join(root, 'tests')).filter((name) => name.endsWith('.test.ts')).length;
    const testing = read('docs/TESTING.md');
    expect(testing).toContain(`测试文件：${unitCount}`);
    expect(testing).not.toContain('测试文件：75');
  });
});
