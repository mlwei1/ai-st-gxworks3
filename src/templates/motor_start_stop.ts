/**
 * 模板：motor_start_stop —— 电机启停 / 故障联锁 / 自锁回路。
 *
 * IO 约定（按 spec.io 顺序取）：
 *   X0 启动按钮、X1 停止按钮、X2 故障/过载、X3 复位按钮、Y0 运行输出。
 *
 * 参数：
 *   faultReset = manual | auto
 *     manual：故障消失后，按停止或复位按钮才复位故障
 *     auto  ：故障输入消失后自动复位故障
 *
 * 注意：本模板按「停止按钮常开（按下=ON）」编写；若现场停止按钮为常闭，
 * 需在 IO 分配/外部接线中反相，否则 `NOT bStop` 的自锁条件会失效。
 */

import type { StTemplate, TemplateContext } from './types.ts';
import { headerFor, pickDevice, renderProgram, strParam } from './helpers.ts';

function instantiate(ctx: TemplateContext): string {
  const xStart = pickDevice(ctx, 'X', 0, 'X0');
  const xStop = pickDevice(ctx, 'X', 1, 'X1');
  const xFault = pickDevice(ctx, 'X', 2, 'X2');
  // 复位按钮可选：没有第 4 个 X 输入时不要凭空引用 X3（避免裸软元件）
  const xReset = pickDevice(ctx, 'X', 3, '');
  const yRun = pickDevice(ctx, 'Y', 0, 'Y0');

  const faultReset = strParam(ctx, 'faultReset', 'manual').toLowerCase();
  const autoReset = faultReset === 'auto';
  const resetButtons = xReset ? `${xStop} OR ${xReset}` : xStop;

  const resetBlock = autoReset
    ? [
        `// 2) 故障复位（auto）：故障输入消失后自动复位`,
        `IF bFaultLatch AND NOT ${xFault} THEN`,
        `    bFaultLatch := FALSE;`,
        `END_IF;`,
      ]
    : [
        `// 2) 故障复位（manual）：故障消失后按停止${xReset ? '/复位' : ''}按钮复位`,
        `IF bFaultLatch AND NOT ${xFault} THEN`,
        `    IF ${resetButtons} THEN`,
        `        bFaultLatch := FALSE;`,
        `    END_IF;`,
        `END_IF;`,
      ];

  const body = [
    `// 1) 故障锁存：故障输入为 ON 时置位故障标志`,
    `IF ${xFault} THEN`,
    `    bFaultLatch := TRUE;`,
    `END_IF;`,
    ``,
    ...resetBlock,
    ``,
    `// 3) 启动自锁：启动按钮按下、无停止且无故障时自锁`,
    `IF ${xStart} AND NOT ${xStop} AND NOT bFaultLatch THEN`,
    `    bRun := TRUE;`,
    `END_IF;`,
    ``,
    `// 4) 停止优先：停止按钮或故障立即解除自锁`,
    `IF ${xStop} OR bFaultLatch THEN`,
    `    bRun := FALSE;`,
    `END_IF;`,
    ``,
    `// 5) 输出驱动`,
    `${yRun} := bRun;`,
  ].join('\n');

  return renderProgram({
    header: headerFor('motor_start_stop', '电机启停 / 故障联锁 / 自锁回路', ctx, [`faultReset=${faultReset}`]),
    vars: [
      { line: 'bRun : BOOL := FALSE;', comment: '运行状态（自锁）' },
      { line: 'bFaultLatch : BOOL := FALSE;', comment: '故障锁存（与全局故障输入区分）' },
    ],
    body,
  });
}

export const motorStartStopTemplate: StTemplate = {
  name: 'motor_start_stop',
  description: '电机启停：启动/停止/故障联锁 + 自锁，支持手动或自动故障复位',
  params: [
    {
      name: 'faultReset',
      type: 'string',
      description: '故障复位方式：manual=按停止/复位按钮复位，auto=故障消失自动复位',
      default: 'manual',
      values: ['manual', 'auto'],
    },
  ],
  instantiate,
};
