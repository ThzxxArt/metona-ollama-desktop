import { describe, it, expect } from 'vitest';
import {
  normalizePath,
  isAbsolutePath,
  isPathInside,
  resolveAgainstWorkspace,
  collectToolPathArgs,
  getToolPathArg,
  setToolPathArg,
  validateToolPathArgs,
  isObviousSystemPath,
} from '../src/shared/security/path-policy.js';

describe('path-policy — 路径分段边界', () => {
  it('不会把 /ws-evil 当成 /ws 的子路径', () => {
    expect(isPathInside('/ws', '/ws/file')).toBe(true);
    expect(isPathInside('/ws', '/ws')).toBe(true);
    expect(isPathInside('/ws', '/ws-evil/file')).toBe(false);
    expect(isPathInside('/ws', '/ws2/file')).toBe(false);
  });

  it('Windows 大小写不敏感，POSIX 敏感', () => {
    expect(isPathInside('C:\\Work', 'c:/work/File.txt')).toBe(true);
    expect(isPathInside('/WS', '/ws/file')).toBe(false);
    expect(isPathInside('/WS', '/ws/file', { caseInsensitive: true })).toBe(true);
  });

  it('规范化 . / .. / 混合分隔符', () => {
    expect(normalizePath('/ws/./a/../b')).toBe('/ws/b');
    expect(normalizePath('C:\\ws\\..\\x')).toBe('c:/x');
    expect(normalizePath('//server/share/a/../b')).toBe('//server/share/b');
    expect(normalizePath('/')).toBe('/');
    expect(normalizePath('C:\\')).toBe('c:/');
  });

  it('绝对路径识别', () => {
    expect(isAbsolutePath('/a')).toBe(true);
    expect(isAbsolutePath('C:\\a')).toBe(true);
    expect(isAbsolutePath('\\\\server\\share')).toBe(true);
    expect(isAbsolutePath('a/b')).toBe(false);
  });
});

describe('path-policy — 工作空间解析与越界', () => {
  it('相对路径按工作空间解析', () => {
    expect(resolveAgainstWorkspace('/ws', 'src/../a.txt')).toBe('/ws/a.txt');
    expect(resolveAgainstWorkspace('/ws', '../etc/passwd')).toBe('/etc/passwd');
    expect(resolveAgainstWorkspace('/ws', '/abs/file')).toBe('/abs/file');
  });

  it('validateToolPathArgs 拒绝越界与系统目录', () => {
    expect(validateToolPathArgs('read_file', { path: 'a.txt' }, '/ws').ok).toBe(true);
    expect(validateToolPathArgs('read_file', { path: '../etc/passwd' }, '/ws').ok).toBe(false);
    expect(validateToolPathArgs('read_file', { path: '/ws-evil/a.txt' }, '/ws').ok).toBe(false);
    expect(validateToolPathArgs('read_file', { path: '/etc/passwd' }, '/ws').ok).toBe(false);
  });

  it('批量路径逐个校验', () => {
    const result = validateToolPathArgs('read_file', { paths: ['/ws/a', '/ws-evil/b'] }, '/ws');
    expect(result.ok).toBe(false);
    const good = validateToolPathArgs('read_file', { paths: ['/ws/a', '/ws/b'] }, '/ws');
    expect(good.ok).toBe(true);
    expect(good.paths.map((p) => p.field)).toEqual(['paths[0]', 'paths[1]']);
  });

  it('覆盖所有路径字段', () => {
    const cases: Array<[string, Record<string, unknown>, string[]]> = [
      ['read_file', { path: '/ws/a', paths: ['/ws/b'] }, ['path', 'paths[0]']],
      ['write_file', { path: '/ws/a' }, ['path']],
      ['edit_file', { path: '/ws/a' }, ['path']],
      ['delete_file', { paths: ['/ws/a', '/ws/b'] }, ['paths[0]', 'paths[1]']],
      ['compress', { path: '/ws/a', destination: '/ws/b.zip' }, ['path', 'destination']],
      ['file_transfer', { source: '/ws/a', destination: '/ws/b' }, ['source', 'destination']],
      ['download_file', { destination: '/ws/a' }, ['destination']],
      ['diff', { path1: '/ws/a', path2: '/ws/b' }, ['path1', 'path2']],
      ['git', { path: '/ws/repo', destination: '/ws/clone' }, ['path', 'destination']],
      ['run_command', { cwd: '/ws/sub' }, ['cwd']],
    ];
    for (const [tool, args, fields] of cases) {
      expect(
        collectToolPathArgs(tool, args).map((entry) => entry.field),
        tool,
      ).toEqual(fields);
    }
  });

  it('可读写 paths[n] 参数', () => {
    const args: Record<string, unknown> = { paths: ['a', 'b'] };
    expect(getToolPathArg(args, 'paths[1]')).toBe('b');
    expect(setToolPathArg(args, 'paths[1]', 'c')).toBe(true);
    expect(args.paths).toEqual(['a', 'c']);
    expect(setToolPathArg(args, 'missing', 'x')).toBe(false);
  });

  it('系统目录预检覆盖 POSIX/Windows', () => {
    expect(isObviousSystemPath('/etc/passwd')).toBe(true);
    expect(isObviousSystemPath('/ws/file.txt')).toBe(false);
    expect(isObviousSystemPath('C:\\Windows\\System32\\x', 'win32')).toBe(true);
    expect(isObviousSystemPath('C:\\Work\\x', 'win32')).toBe(false);
  });

  it('覆盖 UNC、家目录与无工作空间场景', () => {
    expect(isPathInside('//server/share', '//server/share/a')).toBe(true);
    expect(isPathInside('//server/share', '//server/other/a')).toBe(false);
    expect(resolveAgainstWorkspace('', 'a/b')).toBe('a/b');
    expect(resolveAgainstWorkspace('/ws', '~/a', { homeDir: '/home/u' })).toBe('/home/u/a');
    expect(resolveAgainstWorkspace('/ws', '~', { homeDir: '/home/u' })).toBe('/home/u');
    const validation = validateToolPathArgs('read_file', { path: '/etc/passwd' }, '');
    expect(validation.ok).toBe(false);
  });

  it('未知工具/空参数返回空列表', () => {
    expect(collectToolPathArgs('unknown', { path: '/ws/a' })).toEqual([]);
    expect(collectToolPathArgs('read_file', {})).toEqual([]);
  });

  it('get/set 处理非数组与缺失字段', () => {
    const args: Record<string, unknown> = { paths: 'not-array' };
    expect(getToolPathArg(args, 'paths[0]')).toBeUndefined();
    expect(setToolPathArg(args, 'paths[0]', 'x')).toBe(false);
    expect(getToolPathArg({}, 'missing')).toBeUndefined();
    expect(setToolPathArg({}, 'missing', 'x')).toBe(false);
  });

  it('空值、根路径与混合数组参数', () => {
    expect(normalizePath('')).toBe('');
    expect(isAbsolutePath('')).toBe(false);
    expect(resolveAgainstWorkspace('/ws', '~\\a', { homeDir: '/home/u' })).toBe('/home/u/a');
    expect(isPathInside('', '/a')).toBe(false);
    expect(isPathInside('/ws', '')).toBe(false);
    expect(isPathInside('/', '/a/b')).toBe(true);
    expect(collectToolPathArgs('read_file', { paths: ['/ws/a', 123, null, ''] })).toEqual([
      { field: 'paths[0]', value: '/ws/a' },
    ]);
    expect(validateToolPathArgs('read_file', {}, '/ws')).toEqual({ ok: true, paths: [] });
    expect(validateToolPathArgs('read_file', { path: '/ws/a' }, '/ws').paths[0].normalized).toBe('/ws/a');
  });
});
