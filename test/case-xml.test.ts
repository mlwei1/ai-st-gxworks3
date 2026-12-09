/**
 * IEC 61131-10 XML 回收：全局标签/局部变量/ST 正文还原。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { generateFromSpec } from '../src/gen/generate.ts';
import { ingestIecXml } from '../src/case/xml.ts';
import { parseWithRecovery } from '../src/dialect/recovery.ts';
import { analyzeST } from '../src/dialect/analyzer.ts';

test('case XML：从生成的 IEC XML 还原全局标签、局部变量和 ST 正文', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-case-xml-'));
  try {
    const gen = await generateFromSpec(resolve('specs/motor_start_stop.json'), { outDir: dir });
    assert.equal(gen.ok, true);
    const xml = await readFile(gen.xmlPath!, 'utf8');
    const r = ingestIecXml(xml);

    assert.deepEqual(r.warnings, []);
    assert.deepEqual(
      r.globalVars.map((v) => `${v.name}:${v.address}`),
      ['bStart:X0', 'bStop:X1', 'bFault:X2', 'bMotor:Y0'],
    );
    assert.equal(r.pous.length, 1);
    assert.equal(r.pous[0]!.kind, 'program');
    assert.equal(r.pous[0]!.name, 'Main');
    assert.ok(r.source.includes('PROGRAM Main'));
    assert.ok(r.source.includes('bFaultLatch : BOOL'));
    assert.ok(r.source.includes('IF bFaultLatch AND NOT bFault THEN'));

    const parsed = parseWithRecovery(r.source);
    assert.deepEqual(parsed.errors, []);
    const errors = analyzeST(parsed.ast, { target: 'FX5U' }).filter((d) => d.severity === 'error');
    assert.deepEqual(errors, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('case XML：FB 工程的 Program/FunctionBlock 与中文标签都能还原', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-case-xml-fb-'));
  try {
    const gen = await generateFromSpec(resolve('specs/robot_transfer_steps_v2.json'), { outDir: dir });
    assert.equal(gen.ok, true);
    const xml = await readFile(gen.xmlPath!, 'utf8');
    const r = ingestIecXml(xml);
    assert.deepEqual(r.warnings, []);
    assert.ok(r.globalVars.length >= 30);
    assert.deepEqual(
      r.pous.map((p) => `${p.kind}:${p.name}`),
      ['program:Main', 'functionBlock:FB_Cylinder', 'functionBlock:FB_CylinderSV'],
    );
    assert.ok(r.source.includes('FUNCTION_BLOCK FB_Cylinder'));
    assert.ok(r.source.includes('VAR_INPUT'));
    const parsed = parseWithRecovery(r.source);
    assert.deepEqual(parsed.errors, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('case XML：非 IEC XML 给出 warning 而不是静默通过', () => {
  const r = ingestIecXml('<Project><Foo/></Project>');
  assert.ok(r.warnings.some((w) => w.includes('未找到 Program')));
});
