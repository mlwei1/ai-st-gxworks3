/**
 * 语义完整性回归：命名作用域、恒真/恒假条件、模板参数契约、裸软元件审计。
 *
 * 背景：v0.8.0 的 motor_start_stop 曾把全局故障输入 bFault(X2) 与模板局部
 * 锁存 bFault 撞名，生成 `IF bFault AND NOT bFault`（恒假），但 298 个测试
 * 和 `check` 都没发现。本文件锁死这些结构性缺口。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { parseST } from '../src/dialect/parser.ts';
import { analyzeST } from '../src/dialect/analyzer.ts';
import { generateFromSpec } from '../src/gen/generate.ts';
import { requireTemplate } from '../src/templates/index.ts';
import { validateTemplateParams } from '../src/templates/validate.ts';

function codes(source: string): string[] {
  return analyzeST(parseST(source), { target: 'FX5U' }).map((d) => d.code);
}

test('作用域：局部变量与全局标签同名 → W011', () => {
  const c = codes(`
VAR_GLOBAL
    bFault : BOOL AT X2;
END_VAR

PROGRAM Main
VAR
    bFault : BOOL := FALSE;
END_VAR
    bFault := TRUE;
END_PROGRAM
`);
  assert.ok(c.includes('W011'), `期望 W011，实际 ${c.join(',')}`);
});

test('恒假条件：A AND NOT A → W012', () => {
  const c = codes(`
PROGRAM Main
VAR
    bRun : BOOL;
END_VAR
    IF bRun AND NOT bRun THEN
        bRun := FALSE;
    END_IF;
END_PROGRAM
`);
  assert.ok(c.includes('W012'), `期望 W012，实际 ${c.join(',')}`);
});

test('恒真条件：A OR NOT A → W012', () => {
  const c = codes(`
PROGRAM Main
VAR
    bRun : BOOL;
END_VAR
    IF bRun OR NOT bRun THEN
        bRun := FALSE;
    END_IF;
END_PROGRAM
`);
  assert.ok(c.includes('W012'), `期望 W012，实际 ${c.join(',')}`);
});

test('恒真/恒假：含函数调用的表达式不误报', () => {
  const c = codes(`
PROGRAM Main
VAR
    bRun : BOOL;
END_VAR
    IF ABS(1) = 1 AND NOT (ABS(1) = 1) THEN
        bRun := FALSE;
    END_IF;
END_PROGRAM
`);
  assert.ok(!c.includes('W012'), `函数调用不应判定为恒真/恒假：${c.join(',')}`);
});

test('state_machine：没有故障输入时不凭空引用 X2', () => {
  const src = requireTemplate('state_machine').instantiate({
    spec: {
      name: 'level',
      cpu: { series: 'FX5U' },
      io: [
        { device: 'X0', name: 'bLow', type: 'BOOL' },
        { device: 'X1', name: 'bHigh', type: 'BOOL' },
        { device: 'Y0', name: 'bPump', type: 'BOOL' },
      ],
    },
    params: {},
  });
  assert.doesNotMatch(src, /\bX2\b/);
  assert.match(src, /IF X0 AND NOT X1 THEN/);
  assert.match(src, /IF X1 THEN/);
});

test('模板参数契约：类型错误与未知参数都被拒绝', () => {
  const t = requireTemplate('motor_start_stop');
  const typeIssue = validateTemplateParams(t, { faultReset: true });
  assert.equal(typeIssue.length, 1);
  assert.equal(typeIssue[0]!.code, 'TEMPLATE_PARAM_TYPE');

  const unknown = validateTemplateParams(t, { autoStopSeconds: 10 });
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0]!.code, 'TEMPLATE_PARAM_UNKNOWN');

  const badValue = validateTemplateParams(t, { faultReset: 'maybe' });
  assert.equal(badValue.length, 1);
  assert.equal(badValue[0]!.code, 'TEMPLATE_PARAM_VALUE');

  assert.deepEqual(validateTemplateParams(t, { faultReset: 'auto' }), []);
});

test('生成：motor_start_stop 的全局/局部变量不再重名，且无恒假条件', async () => {
  const out = await mkdtemp(join(tmpdir(), 'aist-semantic-'));
  try {
    const result = await generateFromSpec(resolve('specs/motor_start_stop.json'), { outDir: out });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(result.diagnostics.filter((d) => d.severity === 'error').length, 0);

    const ast = parseST(result.stSource);
    const globals = new Set(ast.globalVars.map((v) => v.name));
    for (const pou of ast.pous) {
      for (const v of pou.vars) {
        assert.ok(!globals.has(v.name), `局部变量 ${v.name} 不应与全局标签同名`);
      }
    }

    // 故障输入（bFault）与故障锁存（bFaultLatch）必须是两个名字
    assert.match(result.stSource, /IF bFault THEN\s*\n\s*bFaultLatch := TRUE;/);
    assert.match(result.stSource, /IF bFaultLatch AND NOT bFault THEN/);
    assert.doesNotMatch(result.stSource, /bFault\s+AND\s+NOT\s+bFault\b/);

    // 未绑定复位按钮时不应凭空引用 X3
    const body = result.stSource.replace(/VAR_GLOBAL[\s\S]*?END_VAR/, '');
    assert.doesNotMatch(body, /\bX3\b/);
    assert.doesNotMatch(body, /\bX[0-9]+\b|\bY[0-9]+\b/);
    assert.ok(!result.warnings.some((w) => w.includes('未绑定全局标签')), result.warnings.join('; '));
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('生成：模板参数类型错误时失败，且不回退模板/LLM', async () => {
  const out = await mkdtemp(join(tmpdir(), 'aist-param-'));
  try {
    const { writeFile } = await import('node:fs/promises');
    const specPath = join(out, 'bad-param.json');
    await writeFile(
      specPath,
      JSON.stringify({
        name: 'bad_param',
        cpu: { series: 'FX5U' },
        template: { name: 'motor_start_stop', params: { faultReset: true } },
        io: [
          { device: 'X0', name: 'bStart', type: 'BOOL' },
          { device: 'X1', name: 'bStop', type: 'BOOL' },
          { device: 'Y0', name: 'bMotor', type: 'BOOL' },
        ],
        requirements: [{ id: 'R1', text: 'X0 启动 Y0' }],
      }),
      'utf8',
    );
    const result = await generateFromSpec(specPath, { outDir: join(out, 'artifacts') });
    assert.equal(result.ok, false);
    assert.ok(
      result.diagnostics.some((d) => d.code === 'GEN_E_TEMPLATE_PARAM'),
      JSON.stringify(result.diagnostics),
    );
    assert.equal(result.stSource, '');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
