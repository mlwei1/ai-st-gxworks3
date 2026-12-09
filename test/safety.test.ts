/**
 * L2 静态安全规则：急停未引用 / 输出未驱动 / 输出粘死 / 定位指令输出。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { checkSafety } from '../src/eval/safety.ts';
import type { RequirementSpec } from '../src/spec/schema.ts';

function spec(overrides: Partial<RequirementSpec> = {}): RequirementSpec {
  return {
    name: 'safety_demo',
    cpu: { series: 'FX5U' },
    template: { name: 'motor_start_stop' },
    io: [
      { device: 'X1', name: 'bStop', type: 'BOOL' },
      { device: 'Y0', name: 'bMotor', type: 'BOOL' },
    ],
    requirements: [],
    ...overrides,
  };
}

function rules(st: string, s: RequirementSpec = spec()): string[] {
  return checkSafety(s, st).map((i) => i.rule);
}

test('L2：正常驱动输出 + 引用急停 → 无问题', () => {
  const st = `
VAR_GLOBAL
    bStop : BOOL AT X1;
    bMotor : BOOL AT Y0;
END_VAR
PROGRAM Main
VAR
    bRun : BOOL;
END_VAR
    IF NOT bStop THEN
        bRun := TRUE;
    END_IF;
    bMotor := bRun;
END_PROGRAM
`;
  assert.deepEqual(rules(st, spec({ safety: { estop: 'X1' } })), []);
});

test('L2：急停声明但未引用 → L2_E_ESTOP_UNUSED', () => {
  const st = `
VAR_GLOBAL
    bMotor : BOOL AT Y0;
END_VAR
PROGRAM Main
    bMotor := FALSE;
END_PROGRAM
`;
  const r = rules(st, spec({ safety: { estop: 'X9' } }));
  assert.ok(r.includes('L2_E_ESTOP_UNUSED'), r.join(','));
});

test('L2：输出从未驱动 → L2_E_OUTPUT_NOT_DRIVEN', () => {
  const st = `
VAR_GLOBAL
    bMotor : BOOL AT Y0;
END_VAR
PROGRAM Main
VAR
    bRun : BOOL;
END_VAR
    bRun := TRUE;
END_PROGRAM
`;
  const r = rules(st);
  assert.ok(r.includes('L2_E_OUTPUT_NOT_DRIVEN'), r.join(','));
});

test('L2：输出顶层无条件 TRUE / 所有赋值都是 TRUE → L2_E_OUTPUT_STUCK_TRUE', () => {
  const unconditional = `
VAR_GLOBAL
    bMotor : BOOL AT Y0;
END_VAR
PROGRAM Main
    bMotor := TRUE;
END_PROGRAM
`;
  assert.ok(rules(unconditional).includes('L2_E_OUTPUT_STUCK_TRUE'));

  const onlyTrue = `
VAR_GLOBAL
    bMotor : BOOL AT Y0;
END_VAR
PROGRAM Main
VAR
    bStart : BOOL;
END_VAR
    IF bStart THEN
        bMotor := TRUE;
    END_IF;
END_PROGRAM
`;
  assert.ok(rules(onlyTrue).includes('L2_E_OUTPUT_STUCK_TRUE'));
});

test('L2：定位指令的位置参数也算驱动输出', () => {
  const st = `
VAR_GLOBAL
    bPulse : BOOL AT Y0;
    bDir : BOOL AT Y1;
END_VAR
PROGRAM Main
VAR
    bEno : BOOL;
    nTarget : INT;
    nSpeed : INT;
END_VAR
    bEno := DRVA(TRUE, nTarget, nSpeed, bPulse, bDir);
END_PROGRAM
`;
  const s = spec({
    io: [
      { device: 'Y0', name: 'bPulse', type: 'BOOL' },
      { device: 'Y1', name: 'bDir', type: 'BOOL' },
    ],
  });
  assert.deepEqual(rules(st, s), []);
});
