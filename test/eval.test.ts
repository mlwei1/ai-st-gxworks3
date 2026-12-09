/**
 * 评测与指标：L0 自动化、L1/L3 注入、FTR 诚实标记。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  evaluateSpecs,
  loadResultsFile,
  renderEvalMarkdown,
  writeEvalReport,
} from '../src/eval/index.ts';

const BENCH = [
  resolve('bench/b_motor_start_stop.json'),
  resolve('bench/b_timer_sequence.json'),
];

test('eval：L0 全通过，L1/L3/FTR/MRO 明确标记未测量', async () => {
  const out = await mkdtemp(join(tmpdir(), 'aist-eval-'));
  try {
    const report = await evaluateSpecs(BENCH, { outDir: out });
    assert.equal(report.summary.total, 2);
    assert.equal(report.summary.l0Pass, 2);
    assert.equal(report.summary.l0Fail, 0);
    assert.equal(report.summary.firstPassL0, 2);
    assert.equal(report.summary.cpr.status, 'not-measured');
    assert.equal(report.summary.bpr.status, 'not-measured');
    assert.equal(report.summary.ftr.status, 'not-measured');
    assert.match(report.summary.ftr.reason ?? '', /L1|L3/);
    assert.equal(report.summary.l2Pass, 2);
    assert.equal(report.summary.mro.status, 'not-measured');
    for (const c of report.cases) {
      assert.equal(c.l0, 'pass', `${c.spec}: ${c.semanticIssues.join('; ')}`);
      assert.equal(c.deterministic, true);
      assert.equal(c.l1, 'not-run');
      assert.equal(c.l3, 'not-run');
    }

    const paths = await writeEvalReport(report, out);
    const md = await readFile(paths.markdown, 'utf8');
    assert.match(md, /FTR/);
    assert.match(md, /未测量/);
    assert.match(md, /不是 FTR/);
    const json = JSON.parse(await readFile(paths.json, 'utf8')) as { summary: { l0Pass: number } };
    assert.equal(json.summary.l0Pass, 2);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('eval：注入编译/仿真/MRO 后计算 CPR/BPR/MRO，但 FTR 仍不可测', async () => {
  const out = await mkdtemp(join(tmpdir(), 'aist-eval-results-'));
  try {
    const report = await evaluateSpecs(BENCH, {
      outDir: out,
      results: {
        compiles: {
          b_motor_start_stop: { ok: true, errors: 0, warnings: 0 },
          b_timer_sequence: { ok: false, errors: 1, warnings: 0 },
        },
        sims: {
          b_motor_start_stop: { ok: true, cases: 4, passed: 4 },
          b_timer_sequence: { ok: false, cases: 4, passed: 3 },
        },
        mroMinutes: {
          b_motor_start_stop: 12,
          b_timer_sequence: 30,
        },
      },
    });

    assert.equal(report.summary.cpr.status, 'measured');
    assert.equal(report.summary.cpr.value, 0.5);
    assert.equal(report.summary.bpr.status, 'measured');
    assert.equal(report.summary.bpr.value, 0.875);
    assert.equal(report.summary.mro.status, 'measured');
    assert.equal(report.summary.mro.value, 21);
    // L0+L1+L2+L3 都有结果时才计算 FTR；1/2 首轮全过
    assert.equal(report.summary.ftr.status, 'measured');
    assert.equal(report.summary.ftr.value, 0.5);
    assert.equal(report.summary.l2Pass, 2);
    assert.equal(report.cases.find((c) => c.name === 'b_motor_start_stop')?.l1, 'pass');
    assert.equal(report.cases.find((c) => c.name === 'b_timer_sequence')?.l3, 'fail');

    const md = renderEvalMarkdown(report);
    assert.match(md, /21 min/);
    assert.match(md, /87\.5%/);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('eval：--results 格式错误给出清晰错误', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-eval-bad-'));
  try {
    const bad = join(dir, 'bad.json');
    await writeFile(bad, JSON.stringify({ compiles: [] }), 'utf8');
    await assert.rejects(() => loadResultsFile(bad), /compiles 必须是对象/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('eval：语义问题（未绑定软元件）会让 L0 失败', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-eval-sem-'));
  try {
    const specPath = join(dir, 'bad.json');
    await writeFile(
      specPath,
      JSON.stringify({
        name: 'bad_semantic',
        cpu: { series: 'FX5U' },
        template: { name: 'alarm_first_out', params: { alarmCount: 3 } },
        io: [
          { device: 'X0', name: 'bAlarm1', type: 'BOOL' },
          { device: 'X1', name: 'bAlarm2', type: 'BOOL' },
          { device: 'Y0', name: 'bAlarmLamp', type: 'BOOL' },
          { device: 'Y1', name: 'bFirstLamp', type: 'BOOL' },
        ],
        requirements: [{ id: 'R1', text: 'X0/X1 报警' }],
      }),
      'utf8',
    );
    const report = await evaluateSpecs([specPath], { outDir: join(dir, 'out') });
    assert.equal(report.summary.l0Pass, 0);
    assert.equal(report.summary.l0Fail, 1);
    const c = report.cases[0]!;
    assert.equal(c.l0, 'fail');
    assert.ok(c.semanticIssues.some((x) => x.includes('未绑定全局标签')), c.semanticIssues.join('; '));
    assert.equal(report.summary.ftr.status, 'not-measured');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
