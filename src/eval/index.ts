/**
 * 评测与指标（eval）——把「生成成功」与「可信」分开记录。
 *
 * 设计原则（对齐 docs/research/03 的 L0–L4 / FTR / CPR / BPR / MRO）：
 * - 自动化只测它能测的层：L0（本地检查 + 语义完整性 + 产物齐全 + 确定性）；
 * - L1（GX 编译）与 L3（行为仿真）通过 `--results` 注入机器可读结果，不伪造；
 * - L2（安全规则 P0）尚未实现，因此 **FTR 永远标记为 not-measured**，只报首轮 L0；
 * - 指标缺失时明确写 `not-measured`，不用 0% 或 100% 冒充。
 */

import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';

import { generateFromSpec } from '../gen/generate.ts';
import { parseST } from '../dialect/parser.ts';
import { checkSafety, type SafetyIssue } from './safety.ts';

export type LayerStatus = 'pass' | 'fail' | 'not-run';

export interface CompileResult {
  ok: boolean;
  errors?: number;
  warnings?: number;
  evidence?: string;
}

export interface SimResult {
  ok: boolean;
  cases?: number;
  passed?: number;
  evidence?: string;
}

/** `eval --results <json>` 的输入：按 spec.name 或 spec 文件名匹配。 */
export interface EvalResultsInput {
  compiles?: Record<string, CompileResult>;
  sims?: Record<string, SimResult>;
  /** 每个 spec 的人工返工分钟数（用于 MRO 中位数）。 */
  mroMinutes?: Record<string, number>;
}

export interface EvalCase {
  spec: string;
  name: string;
  template: string;
  generator: string;
  attempts: number;
  ok: boolean;
  l0: LayerStatus;
  l1: LayerStatus;
  l2: LayerStatus;
  l3: LayerStatus;
  firstPassL0: boolean;
  errors: number;
  warnings: number;
  semanticIssues: string[];
  safetyIssues: SafetyIssue[];
  deterministic: boolean | null;
  artifacts: { st: boolean; xml: boolean; manifest: boolean };
  compile?: CompileResult;
  sim?: SimResult;
  mroMinutes?: number;
  diagnostics: { severity: string; code: string; message: string }[];
  resultWarnings: string[];
}

export interface Metric {
  status: 'measured' | 'partial' | 'not-measured';
  value?: number;
  numerator?: number;
  denominator?: number;
  reason?: string;
  /** ratio=百分比；minutes=人工分钟数。 */
  unit?: 'ratio' | 'minutes';
}

export interface EvalSummary {
  total: number;
  l0Pass: number;
  l0Fail: number;
  firstPassL0: number;
  l1Measured: number;
  l1Pass: number;
  l2Pass: number;
  l2Fail: number;
  l3Measured: number;
  l3Pass: number;
  cpr: Metric;
  bpr: Metric;
  ftr: Metric;
  mro: Metric;
  retryAvg: number | null;
}

export interface EvalReport {
  generatedAt: string;
  input: string[];
  cases: EvalCase[];
  summary: EvalSummary;
}

export interface EvalOptions {
  outDir?: string;
  /** 外部注入的 L1/L3/MRO 结果。 */
  results?: EvalResultsInput;
  /** 任一 warning 也判 L0 失败。 */
  strict?: boolean;
}

function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9_.\-\u4e00-\u9fff]/g, '_') || 'spec';
}

function layer(value: boolean | undefined): LayerStatus {
  if (value === undefined) return 'not-run';
  return value ? 'pass' : 'fail';
}

/** 按 spec.name → 文件名（去扩展名）→ 文件名 的顺序查结果。 */
function lookup<T>(map: Record<string, T> | undefined, name: string, specPath: string): T | undefined {
  if (!map) return undefined;
  const file = basename(specPath).replace(/\.json$/i, '');
  return map[name] ?? map[file] ?? map[basename(specPath)];
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function semanticIssuesOf(
  stSource: string,
  diagnostics: { severity: string; code: string; message: string }[],
  warnings: string[],
): string[] {
  const issues: string[] = [];
  for (const d of diagnostics) {
    if (d.code === 'W011' || d.code === 'W012') issues.push(`${d.code}: ${d.message}`);
  }
  // 全局/局部同名（第二轮保险，防 analyzer 规则被绕过）
  try {
    const ast = parseST(stSource);
    const globals = new Set(ast.globalVars.map((v) => v.name));
    for (const pou of ast.pous) {
      for (const v of pou.vars) {
        if (globals.has(v.name)) issues.push(`标签作用域冲突：${pou.name}.${v.name} 与全局标签同名`);
      }
    }
  } catch {
    issues.push('ST 无法解析，无法做作用域审计');
  }
  for (const w of warnings) {
    if (w.includes('未绑定全局标签')) issues.push(w);
  }
  return issues;
}

/** 展开输入：支持文件、目录（一层 *.json）。 */
export async function resolveSpecPaths(inputs: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const input of inputs) {
    const abs = resolve(input);
    const info = await stat(abs).catch(() => null);
    if (!info) throw new Error(`找不到 spec：${input}`);
    if (info.isDirectory()) {
      const files = (await readdir(abs))
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => join(abs, f));
      out.push(...files);
    } else {
      out.push(abs);
    }
  }
  return [...new Set(out)];
}

/** 对一批 spec 执行评测；不抛异常（单个 spec 失败记为失败用例）。 */
export async function evaluateSpecs(
  specPaths: string[],
  options: EvalOptions = {},
): Promise<EvalReport> {
  const outDir = resolve(options.outDir ?? join('out', 'eval'));
  const genRoot = join(outDir, 'generated');
  await mkdir(genRoot, { recursive: true });

  const cases: EvalCase[] = [];
  for (const specPath of specPaths) {
    const base = safeName(basename(specPath).replace(/\.json$/i, ''));
    const first = await generateFromSpec(specPath, { outDir: join(genRoot, base) });

    // 确定性：同一 spec 再生成一次，比较 ST（XML/manifest 含时间戳，不参与比较）
    const repeatDir = await mkdtemp(join(tmpdir(), 'aist-eval-repeat-'));
    let deterministic: boolean | null = null;
    try {
      const second = await generateFromSpec(specPath, { outDir: repeatDir });
      deterministic = first.stSource === second.stSource;
    } catch {
      deterministic = null;
    } finally {
      await rm(repeatDir, { recursive: true, force: true });
    }

    const artifacts = {
      st: Boolean(first.stPath && existsSync(first.stPath)),
      xml: Boolean(first.xmlPath && existsSync(first.xmlPath)),
      manifest: Boolean(first.manifestPath && existsSync(first.manifestPath)),
    };
    const diagnostics = first.diagnostics.map((d) => ({
      severity: d.severity,
      code: d.code,
      message: d.message,
    }));
    const semanticIssues = first.stSource
      ? semanticIssuesOf(first.stSource, diagnostics, first.warnings)
      : ['未生成 ST 源码'];
    const safetyIssues: SafetyIssue[] = first.spec && first.stSource
      ? checkSafety(first.spec, first.stSource)
      : [{ rule: 'L2_E_OUTPUT_NOT_DRIVEN', message: '未生成 ST 源码，L2 无法判定' }];

    const errors = diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = diagnostics.filter((d) => d.severity === 'warning').length + first.warnings.length;
    const artifactsOk = artifacts.st && artifacts.xml && artifacts.manifest;
    const l0Ok =
      first.ok &&
      errors === 0 &&
      semanticIssues.length === 0 &&
      artifactsOk &&
      deterministic !== false &&
      (!options.strict || warnings === 0);

    const name = first.spec?.name ?? base;
    const compile = lookup(options.results?.compiles, name, specPath);
    const sim = lookup(options.results?.sims, name, specPath);
    const mro = lookup(options.results?.mroMinutes, name, specPath);

    cases.push({
      spec: relative(process.cwd(), specPath).replace(/\\/g, '/'),
      name,
      template: first.templateName ?? first.spec?.template?.name ?? '',
      generator: first.generator ?? '',
      attempts: first.attempts,
      ok: first.ok,
      l0: layer(l0Ok),
      l1: layer(compile?.ok),
      l2: layer(safetyIssues.length === 0),
      l3: layer(sim?.ok),
      firstPassL0: l0Ok && first.attempts <= 1,
      errors,
      warnings,
      semanticIssues,
      safetyIssues,
      deterministic,
      artifacts,
      ...(compile ? { compile } : {}),
      ...(sim ? { sim } : {}),
      ...(typeof mro === 'number' && Number.isFinite(mro) ? { mroMinutes: mro } : {}),
      diagnostics,
      resultWarnings: first.warnings,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    input: specPaths.map((p) => relative(process.cwd(), p).replace(/\\/g, '/')),
    cases,
    summary: summarize(cases),
  };
}

function summarize(cases: EvalCase[]): EvalSummary {
  const total = cases.length;
  const l0Pass = cases.filter((c) => c.l0 === 'pass').length;
  const firstPassL0 = cases.filter((c) => c.firstPassL0).length;

  const l1Cases = cases.filter((c) => c.l1 !== 'not-run');
  const l1Pass = l1Cases.filter((c) => c.l1 === 'pass').length;
  const l2Pass = cases.filter((c) => c.l2 === 'pass').length;
  const l3Cases = cases.filter((c) => c.l3 !== 'not-run');
  const l3Pass = l3Cases.filter((c) => c.l3 === 'pass').length;

  const cpr: Metric =
    l1Cases.length === 0
      ? { status: 'not-measured', reason: '未提供 --results 编译结果（GX Works3 L1 尚未自动化）' }
      : l1Cases.length < total
        ? {
            status: 'partial',
            value: round(l1Pass / l1Cases.length),
            numerator: l1Pass,
            denominator: l1Cases.length,
            reason: `仅 ${l1Cases.length}/${total} 个 spec 提供了编译结果`,
            unit: 'ratio',
          }
        : {
            status: 'measured',
            value: round(l1Pass / l1Cases.length),
            numerator: l1Pass,
            denominator: l1Cases.length,
            unit: 'ratio',
          };

  // BPR 按行为用例统计；没有 cases/passed 的结果不纳入，避免把 1 个 spec 当成 1 个用例。
  const simTotals = l3Cases
    .map((c) => c.sim)
    .filter((s): s is SimResult => Boolean(s && typeof s.cases === 'number' && typeof s.passed === 'number'));
  const simCases = simTotals.reduce((sum, s) => sum + (s.cases ?? 0), 0);
  const simPassed = simTotals.reduce((sum, s) => sum + (s.passed ?? 0), 0);

  const bpr: Metric =
    simCases === 0
      ? { status: 'not-measured', reason: '未提供带 cases/passed 的 --results 仿真结果（L3 当前半自动）' }
      : simTotals.length < total
        ? {
            status: 'partial',
            value: round(simPassed / simCases),
            numerator: simPassed,
            denominator: simCases,
            reason: `仅 ${simTotals.length}/${total} 个 spec 提供了行为用例统计`,
            unit: 'ratio',
          }
        : {
            status: 'measured',
            value: round(simPassed / simCases),
            numerator: simPassed,
            denominator: simCases,
            unit: 'ratio',
          };

  // FTR = 首轮、无修复，通过 L0+L1+L2+L3；缺任一层就不冒充。
  const completeCases = cases.filter((c) => c.l1 !== 'not-run' && c.l3 !== 'not-run');
  const ftrPass = completeCases.filter(
    (c) => c.firstPassL0 && c.l2 === 'pass' && c.l1 === 'pass' && c.l3 === 'pass',
  ).length;
  const ftr: Metric =
    completeCases.length === 0
      ? {
          status: 'not-measured',
          reason: '未提供 L1 编译 + L3 行为结果，FTR 不能只由 L0/L2 推断',
        }
      : completeCases.length < total
        ? {
            status: 'partial',
            value: round(ftrPass / completeCases.length),
            numerator: ftrPass,
            denominator: completeCases.length,
            reason: `仅 ${completeCases.length}/${total} 个 spec 同时有 L1+L3 结果`,
            unit: 'ratio',
          }
        : {
            status: 'measured',
            value: round(ftrPass / completeCases.length),
            numerator: ftrPass,
            denominator: completeCases.length,
            unit: 'ratio',
          };

  const mroValues = cases
    .map((c) => c.mroMinutes)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const mroMedian = median(mroValues);
  const mro: Metric =
    mroMedian === null
      ? { status: 'not-measured', reason: '未提供 mroMinutes（需人工计时填报）' }
      : {
          status: mroValues.length < total ? 'partial' : 'measured',
          value: round(mroMedian),
          numerator: mroValues.length,
          denominator: total,
          reason: mroValues.length < total ? `仅 ${mroValues.length}/${total} 个 spec 提供计时` : undefined,
          unit: 'minutes',
        };

  const attempts = cases.map((c) => c.attempts).filter((n) => Number.isFinite(n));
  const retryAvg = attempts.length > 0 ? round(attempts.reduce((a, b) => a + b, 0) / attempts.length) : null;

  return {
    total,
    l0Pass,
    l0Fail: total - l0Pass,
    firstPassL0,
    l1Measured: l1Cases.length,
    l1Pass,
    l2Pass,
    l2Fail: total - l2Pass,
    l3Measured: l3Cases.length,
    l3Pass,
    cpr,
    bpr,
    ftr,
    mro,
    retryAvg,
  };
}

function metricText(metric: Metric): string {
  if (metric.status === 'not-measured') return '未测量';
  const ratio =
    typeof metric.numerator === 'number' && typeof metric.denominator === 'number'
      ? `（${metric.numerator}/${metric.denominator}）`
      : '';
  const value =
    metric.unit === 'minutes'
      ? `${metric.value ?? 0} min`
      : `${Math.round((metric.value ?? 0) * 1000) / 10}%`;
  return `${metric.status === 'partial' ? '部分：' : ''}${value}${ratio}`;
}

/** 人读报告。 */
export function renderEvalMarkdown(report: EvalReport): string {
  const s = report.summary;
  const lines: string[] = [];
  lines.push('# Eval 评测报告');
  lines.push('');
  lines.push(`生成时间：${report.generatedAt}`);
  lines.push('');
  lines.push('> L0（本地/语义/产物/确定性）与 L2（静态安全 P0 子集）自动执行；');
  lines.push('> L1/L3 需用 `--results` 注入。FTR 只在 L1+L3 齐全时计算，缺层明确写未测量。');
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 指标 | 值 | 说明 |');
  lines.push('|---|---|---|');
  lines.push(`| Spec 数 | ${s.total} | |`);
  lines.push(`| L0 通过 | ${s.l0Pass}/${s.total}（${s.total ? Math.round((s.l0Pass / s.total) * 1000) / 10 : 0}%） | 本地检查 + 语义 + 产物 + 确定性 |`);
  lines.push(`| 首轮 L0 通过 | ${s.firstPassL0}/${s.total} | 仅 L0，**不是 FTR** |`);
  lines.push(`| L2 安全规则 | ${s.l2Pass}/${s.total} | 静态 P0 子集：急停未引用 / 输出未驱动 / 输出粘死 |`);
  lines.push(`| CPR（L1 编译） | ${metricText(s.cpr)} | ${s.cpr.reason ?? 'GX Works3 编译结果'} |`);
  lines.push(`| BPR（L3 行为） | ${metricText(s.bpr)} | ${s.bpr.reason ?? '仿真/行为用例'} |`);
  lines.push(`| FTR | ${metricText(s.ftr)} | ${s.ftr.reason} |`);
  lines.push(`| MRO 中位数 | ${metricText(s.mro)} | ${s.mro.reason ?? '人工返工分钟'} |`);
  lines.push(`| 平均生成轮次 | ${s.retryAvg ?? '—'} | |`);
  lines.push('');
  lines.push('## 明细');
  lines.push('');
  lines.push('| spec | template | L0 | L1 | L2 | L3 | errors | warnings | 确定性 | 语义/安全问题 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const c of report.cases) {
    const icon = (v: LayerStatus) => (v === 'pass' ? '✅' : v === 'fail' ? '✖' : '—');
    lines.push(
      `| ${c.spec} | ${c.template || '—'} | ${icon(c.l0)} | ${icon(c.l1)} | ${icon(c.l2)} | ${icon(c.l3)} | ${c.errors} | ${c.warnings} | ${
        c.deterministic === null ? '—' : c.deterministic ? '✅' : '✖'
      } | ${
        [...c.semanticIssues, ...c.safetyIssues.map((i) => `${i.rule}: ${i.message}`)].join('<br>') || '—'
      } |`,
    );
  }
  lines.push('');
  if (report.cases.some((c) => c.l0 === 'fail')) {
    lines.push('## 失败明细');
    lines.push('');
    for (const c of report.cases.filter((x) => x.l0 === 'fail')) {
      lines.push(`### ${c.name}`);
      lines.push('');
      if (c.semanticIssues.length > 0) {
        lines.push('语义问题：');
        for (const issue of c.semanticIssues) lines.push(`- ${issue}`);
        lines.push('');
      }
      const bad = c.diagnostics.filter((d) => d.severity === 'error' || d.code === 'W011' || d.code === 'W012');
      for (const d of bad) lines.push(`- ${d.severity} ${d.code}: ${d.message}`);
      for (const i of c.safetyIssues) lines.push(`- ${i.rule}: ${i.message}`);
      lines.push('');
    }
  }
  return lines.join('\n') + '\n';
}

/** 写 eval.json + eval.md；返回路径。 */
export async function writeEvalReport(
  report: EvalReport,
  outDir: string,
): Promise<{ json: string; markdown: string }> {
  const abs = resolve(outDir);
  await mkdir(abs, { recursive: true });
  const json = join(abs, 'eval.json');
  const markdown = join(abs, 'eval.md');
  await writeFile(json, JSON.stringify(report, null, 2) + '\n', 'utf8');
  await writeFile(markdown, renderEvalMarkdown(report), 'utf8');
  return { json, markdown };
}

/** 读取 `--results` 输入；格式错误时抛清晰错误。 */
export async function loadResultsFile(path: string): Promise<EvalResultsInput> {
  const raw = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`--results 不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--results 必须是对象：{ compiles, sims, mroMinutes }');
  }
  const obj = parsed as Record<string, unknown>;
  for (const key of ['compiles', 'sims', 'mroMinutes']) {
    const value = obj[key];
    if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))) {
      throw new Error(`--results.${key} 必须是对象`);
    }
  }
  return obj as EvalResultsInput;
}

/** 默认把 `bench/b_*.json` 作为基准集。 */
export async function benchSpecPaths(repoRoot = process.cwd()): Promise<string[]> {
  const dir = join(repoRoot, 'bench');
  const files = (await readdir(dir))
    .filter((f) => f.startsWith('b_') && f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f));
  if (files.length === 0) throw new Error('bench/ 下没有 b_*.json 基准场景');
  return files;
}

/** 供 CLI/测试使用的路径辅助。 */
export function evalOutDir(input?: string): string {
  return resolve(input ?? join('out', 'eval'));
}

/** 报告路径中的目录（便于 CLI 打印）。 */
export function dirOf(path: string): string {
  return dirname(path);
}
