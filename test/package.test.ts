/**
 * Windows 打包/安装入口回归：文件存在、版本参数、launcher 冒烟。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

test('Windows 打包：launcher/install/ai-setup 与安装脚本齐全', async () => {
  for (const f of ['launcher.cmd', 'install.cmd', 'ai-setup.cmd', 'ai-test.cmd', 'ai-status.cmd', 'scripts/gui-launcher.cs']) {
    assert.ok(existsSync(resolve(f)), `缺少 ${f}`);
  }
  const installer = await readFile(resolve('scripts/install-windows.ps1'), 'utf8');
  assert.match(installer, /nodejs\.org\/dist/);
  assert.match(installer, /runtime/);
  assert.match(installer, /Expand-Archive/);

  const release = await readFile(resolve('scripts/build-release.ps1'), 'utf8');
  assert.match(release, /ai-st-gxworks3-/);
  assert.match(release, /ZipArchive/);
  assert.match(release, /AI-ST-GXWorks3\.exe/);
  assert.match(release, /gui-launcher\.cs/);
  assert.match(release, /winexe/);

  const pkg = JSON.parse(await readFile(resolve('package.json'), 'utf8')) as {
    scripts?: Record<string, string>;
  };
  assert.ok(pkg.scripts?.['package:win']?.includes('build-release.ps1'));
});

test('Windows launcher：ai path 可运行', { skip: process.platform !== 'win32' }, () => {
  const r = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/c', 'launcher.cmd', 'ai', 'path'], {
    cwd: resolve('.'),
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /config\.json/);
});

test('IO 表：示例与说明文档存在、可读', async () => {
  const { readFile } = await import('node:fs/promises');
  const io = await readFile(resolve('examples/io_table.txt'), 'utf8');
  assert.match(io, /X0\s+bStart/);
  assert.match(io, /Y0\s+bMotor/);
  assert.match(io, /D100\s+nSpeedSet/);
  const doc = await readFile(resolve('docs/IO表输入.md'), 'utf8');
  assert.match(doc, /IO 表/);
  assert.match(doc, /八进制/);
  const template = await readFile(resolve('examples/io_table_template.csv'), 'utf8');
  assert.match(template, /地址,名称,类型,说明/);
  assert.match(template, /X0,bStart,BOOL/);
});
