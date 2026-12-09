/**
 * 用户案例回收：输入选择、field tests、baseline 差异、案例库列表。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { analyzeCase, listCases, loadCaseInput } from '../src/case/index.ts';

const ST = `VAR_GLOBAL
    bStart : BOOL AT X0;
    bStop : BOOL AT X1;
    bMotor : BOOL AT Y0;
END_VAR

PROGRAM Main
VAR
    bRun : BOOL := FALSE;
END_VAR
    IF bStop THEN
        bRun := FALSE;
    ELSIF bStart THEN
        bRun := TRUE;
    END_IF;
    bMotor := bRun;
END_PROGRAM
`;

test('case：ST + 真机记录 + baseline → 完整案例包', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-case-'));
  try {
    const stPath = join(dir, 'actual.st');
    const evidence = join(dir, 'run.mp4');
    const testsPath = join(dir, 'tests.json');
    await writeFile(stPath, ST, 'utf8');
    await writeFile(evidence, 'fake-video', 'utf8');
    await writeFile(
      testsPath,
      JSON.stringify({
        fieldTests: [
          { id: 'T1', name: '启动自锁', result: 'pass', expected: 'Y0 ON', actual: 'Y0 ON', evidence: ['run.mp4'] },
          { id: 'T2', name: '停止优先', result: 'fail', expected: 'Y0 OFF', actual: 'Y0 ON' },
        ],
      }),
      'utf8',
    );

    const r = await analyzeCase({
      input: stPath,
      outDir: join(dir, 'cases'),
      id: 'case-1',
      name: '电机启停-现场版',
      machine: '测试台 A',
      operator: '张三',
      gxVersion: '1.128',
      baseline: resolve('bench/b_motor_start_stop.json'),
      fieldTests: testsPath,
    });

    assert.equal(r.metadata.id, 'case-1');
    assert.equal(r.metadata.fieldTests.length, 2);
    assert.equal(r.metadata.fieldTests[0]!.evidence?.[0], 'evidence/run.mp4');
    assert.equal(r.metadata.evidence.length, 1);
    assert.ok(r.metadata.input[0]!.sha256.length === 64);
    assert.equal(r.analysis.safetySkipped, false);

    const caseJson = JSON.parse(await readFile(join(r.caseDir, 'case.json'), 'utf8'));
    assert.equal(caseJson.name, '电机启停-现场版');
    const md = await readFile(r.analysisMarkdownPath, 'utf8');
    assert.match(md, /真机测试记录/);
    assert.match(md, /启动自锁/);
    assert.match(md, /与 baseline 的差异/);
    assert.ok(r.candidatesJsonPath);
    const actual = await readFile(r.actualStPath, 'utf8');
    assert.match(actual, /PROGRAM Main/);

    const rows = await listCases(join(dir, 'cases'));
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.pass, 1);
    assert.equal(rows[0]!.fail, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('case：目录输入优先 ST，忽略 XML；.gx3 明确拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-case-dir-'));
  try {
    await writeFile(join(dir, 'a.st'), ST, 'utf8');
    await writeFile(join(dir, 'b.xml'), '<Project/>', 'utf8');
    const loaded = await loadCaseInput(dir);
    assert.ok(loaded.source.includes('PROGRAM Main'));
    assert.ok(loaded.warnings.some((w) => w.includes('优先使用 ST')));

    const gx3 = join(dir, 'x.gx3');
    await writeFile(gx3, 'binary', 'utf8');
    await assert.rejects(() => loadCaseInput(gx3), /不能直接解析 \.gx3/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('case：非法 field-tests 格式报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-case-badft-'));
  try {
    const stPath = join(dir, 'actual.st');
    const tests = join(dir, 'tests.json');
    await writeFile(stPath, ST, 'utf8');
    await writeFile(tests, JSON.stringify({ foo: 1 }), 'utf8');
    await assert.rejects(
      () => analyzeCase({ input: stPath, outDir: join(dir, 'cases'), fieldTests: tests }),
      /field-tests/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
