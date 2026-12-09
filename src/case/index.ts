/**
 * 用户编程案例回收与静态分析。
 *
 * 输入：用户在 GX Works3 里真实写/改过的程序（ST 文本或 IEC 61131-10 XML）。
 * 不做仿真：真机行为由用户填 `--field-tests` 记录，工具只做静态分析、差异对比、
 * 习惯候选提取和证据归档。
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';

import { analyzeST, type Diagnostic } from '../dialect/analyzer.ts';
import { parseWithRecovery } from '../dialect/recovery.ts';
import { parseST } from '../dialect/parser.ts';
import type { Expression, Statement } from '../dialect/ast.ts';
import { extractStyleCandidates, renderCandidateMarkdown, type CandidateReport } from '../style/diff-candidates.ts';
import { checkSafety, type SafetyIssue } from '../eval/safety.ts';
import { generateFromSpec } from '../gen/generate.ts';
import { loadSpecFile } from '../spec/load.ts';
import type { RequirementSpec } from '../spec/schema.ts';
import { ingestIecXml } from './xml.ts';

export interface CaseInputFile {
  path: string;
  name: string;
  sha256: string;
  bytes: number;
}

export interface FieldTest {
  id?: string;
  name: string;
  result: 'pass' | 'fail' | 'not-run';
  expected?: string;
  actual?: string;
  date?: string;
  operator?: string;
  evidence?: string[];
}

export interface CaseMetadata {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: string;
  machine?: string;
  cpu?: string;
  gxVersion?: string;
  operator?: string;
  notes?: string;
  input: CaseInputFile[];
  baseline?: { path: string; sha256: string; spec?: string };
  fieldTests: FieldTest[];
  evidence: Array<{ path: string; sha256: string; bytes: number }>;
}

export interface CaseStats {
  lines: number;
  codeLines: number;
  commentLines: number;
  pous: number;
  programs: number;
  functionBlocks: number;
  functions: number;
  globalVars: number;
  localVars: number;
  identifiers: number;
  chineseIdentifiers: number;
  devices: string[];
  bareDevices: string[];
  fbTypes: string[];
  timers: string[];
  hasCase: boolean;
  hasStateMachine: boolean;
  hasAlarmTerms: boolean;
  hasStopTerms: boolean;
  hasHmiAddresses: boolean;
  prefixes: Record<string, number>;
}

export interface CaseAnalysis {
  metadata: CaseMetadata;
  stats: CaseStats;
  diagnostics: Diagnostic[];
  safety: SafetyIssue[];
  safetySkipped: boolean;
  ingestWarnings: string[];
  baseline?: {
    path: string;
    styleCandidates: CandidateReport;
    lineDelta: number;
    globalVarDelta: number;
    pouDelta: number;
  };
}

export interface AnalyzeCaseOptions {
  input: string;
  outDir?: string;
  id?: string;
  name?: string;
  machine?: string;
  cpu?: string;
  gxVersion?: string;
  operator?: string;
  notes?: string;
  baseline?: string;
  fieldTests?: string;
}

export interface AnalyzeCaseResult {
  caseDir: string;
  metadata: CaseMetadata;
  analysis: CaseAnalysis;
  analysisJsonPath: string;
  analysisMarkdownPath: string;
  candidatesJsonPath?: string;
  candidatesMarkdownPath?: string;
  actualStPath: string;
}

function sha256(buffer: Buffer | string): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function slug(name: string): string {
  return (
    name
      .trim()
      .replace(/[^\w\u4e00-\u9fff.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'case'
  );
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function isDirectory(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return Boolean(info?.isDirectory());
}

async function copyInputFiles(
  files: string[],
  destDir: string,
): Promise<CaseInputFile[]> {
  await mkdir(destDir, { recursive: true });
  const used = new Set<string>();
  const out: CaseInputFile[] = [];
  for (const file of files) {
    let target = basename(file);
    let i = 2;
    while (used.has(target)) {
      const ext = extname(file);
      target = `${basename(file, ext)}-${i++}${ext}`;
    }
    used.add(target);
    const dest = join(destDir, target);
    await copyFile(file, dest);
    const buf = await readFile(file);
    out.push({ path: `input/${target}`, name: target, sha256: sha256(buf), bytes: buf.length });
  }
  return out;
}

interface LoadedInput {
  source: string;
  files: string[];
  warnings: string[];
}

function looksLikeXml(text: string): boolean {
  return /^\s*<\?xml|<Project\b|<Types\b/i.test(text);
}

/** 读取 ST / IEC XML / 目录；.gx3 二进制明确拒绝并给出导出指引。 */
export async function loadCaseInput(input: string): Promise<LoadedInput> {
  const abs = resolve(input);
  const info = await stat(abs).catch(() => null);
  if (!info) throw new Error(`找不到案例输入：${input}`);

  if (info.isDirectory()) {
    const entries = (await readdir(abs, { withFileTypes: true }))
      .filter((e) => e.isFile())
      .map((e) => join(abs, e.name));
    const stFiles = entries.filter((f) => /\.(st|txt)$/i.test(f));
    const xmlFiles = entries.filter((f) => /\.xml$/i.test(f));
    const warnings: string[] = [];
    let chosen: string[];
    if (stFiles.length > 0) {
      chosen = stFiles;
      if (xmlFiles.length > 0) warnings.push('目录同时含 XML 与 ST/TXT，已优先使用 ST/TXT（避免同一程序重复定义）');
    } else if (xmlFiles.length > 0) {
      chosen = xmlFiles;
    } else {
      throw new Error('目录内没有 .st/.txt/.xml 文件');
    }
    const parts: string[] = [];
    for (const file of chosen) {
      const text = await readFile(file, 'utf8');
      if (/\.xml$/i.test(file)) {
        const r = ingestIecXml(text);
        warnings.push(...r.warnings.map((w) => `${basename(file)}: ${w}`));
        parts.push(`// ===== 来源：${basename(file)} =====\n${r.source}`);
      } else {
        parts.push(`// ===== 来源：${basename(file)} =====\n${text}`);
      }
    }
    return { source: parts.join('\n\n'), files: entries.filter((f) => /\.(st|txt|xml|csv)$/i.test(f)), warnings };
  }

  if (/\.gx3$/i.test(abs)) {
    throw new Error(
      '不能直接解析 .gx3 二进制工程。请在 GX Works3 中导出 IEC 61131-10 XML（或导出 ST 文本）后再分析；' +
        '参考 docs/用户案例回收与分析.md',
    );
  }

  const text = await readFile(abs, 'utf8');
  if (/\.xml$/i.test(abs) || looksLikeXml(text)) {
    const r = ingestIecXml(text);
    return { source: r.source, files: [abs], warnings: r.warnings };
  }
  return { source: text, files: [abs], warnings: [] };
}

async function baselineOf(path: string): Promise<{ source: string; spec?: RequirementSpec; label: string }> {
  const abs = resolve(path);
  if (/\.json$/i.test(abs)) {
    const loaded = await loadSpecFile(abs);
    if (!loaded.ok || !loaded.spec) {
      throw new Error(`baseline spec 校验失败：${loaded.diagnostics.map((d) => d.message).join('；')}`);
    }
    const dir = await mkdtemp(join(tmpdir(), 'aist-case-baseline-'));
    try {
      const gen = await generateFromSpec(abs, { outDir: dir });
      if (!gen.ok || !gen.stSource) {
        throw new Error(`baseline spec 生成失败：${gen.diagnostics.map((d) => d.message).join('；')}`);
      }
      return { source: gen.stSource, spec: loaded.spec, label: abs };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const loaded = await loadCaseInput(abs);
  return { source: loaded.source, label: abs };
}

function stripForStats(source: string): string {
  return source
    .replace(/\bVAR_GLOBAL\b[\s\S]*?\bEND_VAR\b/g, ' ')
    .replace(/\(\*[\s\S]*?\*\)/g, ' ')
    .replace(/\/\/[^\n\r]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

function walkExpression(expr: Expression, onDevice: (text: string) => void, onIdentifier: (name: string) => void): void {
  switch (expr.kind) {
    case 'identifier':
      onIdentifier(expr.name);
      break;
    case 'device':
      onDevice(expr.text);
      break;
    case 'binary':
      walkExpression(expr.left, onDevice, onIdentifier);
      walkExpression(expr.right, onDevice, onIdentifier);
      break;
    case 'unary':
      walkExpression(expr.operand, onDevice, onIdentifier);
      break;
    case 'call':
      for (const a of expr.args) walkExpression(a.value, onDevice, onIdentifier);
      for (const a of expr.outputArgs) walkExpression(a.value, onDevice, onIdentifier);
      break;
    case 'member':
      walkExpression(expr.object, onDevice, onIdentifier);
      break;
    case 'index':
      walkExpression(expr.object, onDevice, onIdentifier);
      walkExpression(expr.index, onDevice, onIdentifier);
      break;
    case 'paren':
      walkExpression(expr.inner, onDevice, onIdentifier);
      break;
    default:
      break;
  }
}

function walkStatements(
  stmts: Statement[],
  onDevice: (text: string) => void,
  onIdentifier: (name: string) => void,
  onCall: (name: string) => void,
): void {
  for (const stmt of stmts) {
    switch (stmt.kind) {
      case 'assignStmt':
        walkExpression(stmt.target, onDevice, onIdentifier);
        walkExpression(stmt.value, onDevice, onIdentifier);
        break;
      case 'ifStmt':
        for (const b of stmt.branches) {
          walkExpression(b.condition, onDevice, onIdentifier);
          walkStatements(b.body, onDevice, onIdentifier, onCall);
        }
        walkStatements(stmt.elseBody ?? [], onDevice, onIdentifier, onCall);
        break;
      case 'caseStmt':
        walkExpression(stmt.selector, onDevice, onIdentifier);
        for (const b of stmt.branches) {
          for (const l of b.labels) walkExpression(l, onDevice, onIdentifier);
          walkStatements(b.body, onDevice, onIdentifier, onCall);
        }
        walkStatements(stmt.elseBody ?? [], onDevice, onIdentifier, onCall);
        break;
      case 'forStmt':
        walkExpression(stmt.from, onDevice, onIdentifier);
        walkExpression(stmt.to, onDevice, onIdentifier);
        if (stmt.by) walkExpression(stmt.by, onDevice, onIdentifier);
        walkStatements(stmt.body, onDevice, onIdentifier, onCall);
        break;
      case 'whileStmt':
        walkExpression(stmt.condition, onDevice, onIdentifier);
        walkStatements(stmt.body, onDevice, onIdentifier, onCall);
        break;
      case 'repeatStmt':
        walkStatements(stmt.body, onDevice, onIdentifier, onCall);
        walkExpression(stmt.condition, onDevice, onIdentifier);
        break;
      case 'callStmt':
        onCall(stmt.call.callee);
        for (const a of stmt.call.args) walkExpression(a.value, onDevice, onIdentifier);
        for (const a of stmt.call.outputArgs) walkExpression(a.value, onDevice, onIdentifier);
        break;
      default:
        break;
    }
  }
}

const CJK_RE = /[\u4e00-\u9fff]/;

function statsOf(source: string, ast: ReturnType<typeof parseST>): CaseStats {
  const lines = source.split(/\r?\n/);
  const codeLines = lines.filter((l) => l.trim() && !/^\s*\/\//.test(l)).length;
  const commentLines = lines.filter((l) => /^\s*\/\//.test(l)).length;

  const identifiers = new Set<string>();
  const devices = new Set<string>();
  const calls = new Set<string>();
  for (const pou of ast.pous) {
    for (const v of pou.vars) identifiers.add(v.name);
    walkStatements(
      pou.body,
      (d) => devices.add(d.toUpperCase()),
      (n) => identifiers.add(n),
      (c) => calls.add(c.toUpperCase()),
    );
  }
  for (const g of ast.globalVars) identifiers.add(g.name);

  const addressToLabel = new Map<string, string>();
  for (const g of ast.globalVars) if (g.address) addressToLabel.set(g.address.toUpperCase(), g.name);
  const bareDevices = [...devices].filter((d) => !addressToLabel.has(d)).sort();

  const prefixes: Record<string, number> = {};
  for (const pou of ast.pous) {
    for (const v of pou.vars) {
      const m = /^([a-z]{1,3})[A-Z_\u4e00-\u9fff]/.exec(v.name);
      if (m) prefixes[m[1]!] = (prefixes[m[1]!] ?? 0) + 1;
    }
  }

  const fbTypes = new Set<string>();
  for (const pou of ast.pous) {
    for (const v of pou.vars) if (/^FB_/i.test(v.typeName)) fbTypes.add(v.typeName);
  }
  for (const c of calls) if (/^FB_/i.test(c)) fbTypes.add(c);

  const timerSet = new Set(['TON', 'TOF', 'TP', 'CTU', 'CTD', 'CTUD', 'R_TRIG', 'F_TRIG']);
  const timers = [...calls].filter((c) => timerSet.has(c)).sort();
  const text = source;
  const hmiAddresses = ast.globalVars.some((g) => /^[MD]\d+/i.test(g.address ?? ''));

  return {
    lines: lines.length,
    codeLines,
    commentLines,
    pous: ast.pous.length,
    programs: ast.pous.filter((p) => p.pouType === 'program').length,
    functionBlocks: ast.pous.filter((p) => p.pouType === 'functionBlock').length,
    functions: ast.pous.filter((p) => p.pouType === 'function').length,
    globalVars: ast.globalVars.length,
    localVars: ast.pous.reduce((n, p) => n + p.vars.length, 0),
    identifiers: identifiers.size,
    chineseIdentifiers: [...identifiers].filter((n) => CJK_RE.test(n)).length,
    devices: [...devices].sort(),
    bareDevices,
    fbTypes: [...fbTypes].sort(),
    timers,
    hasCase: /\bCASE\b/i.test(stripForStats(text)),
    hasStateMachine: /\bCASE\b/i.test(stripForStats(text)) && /\b(nStep|step|步号|状态)\b/i.test(text),
    hasAlarmTerms: /报警|alarm|故障|fault/i.test(text),
    hasStopTerms: /停止|stop|急停|estop/i.test(text),
    hasHmiAddresses: hmiAddresses,
    prefixes,
  };
}

function renderAnalysisMarkdown(analysis: CaseAnalysis): string {
  const { metadata: m, stats: s } = analysis;
  const lines: string[] = [];
  lines.push(`# 用户编程案例：${m.name}`);
  lines.push('');
  lines.push(`- 案例 ID：\`${m.id}\``);
  lines.push(`- 创建时间：${m.createdAt}`);
  if (m.machine) lines.push(`- 设备/机台：${m.machine}`);
  if (m.cpu) lines.push(`- CPU：${m.cpu}`);
  if (m.gxVersion) lines.push(`- GX Works3：${m.gxVersion}`);
  if (m.operator) lines.push(`- 提供人：${m.operator}`);
  if (m.notes) lines.push(`- 备注：${m.notes}`);
  lines.push('');
  lines.push('## 输入与证据');
  lines.push('');
  lines.push('| 文件 | 字节 | SHA256 |');
  lines.push('|---|---|---|');
  for (const f of m.input) lines.push(`| ${f.path} | ${f.bytes} | \`${f.sha256.slice(0, 16)}…\` |`);
  lines.push('');
  lines.push('> 本分析是静态分析，不做仿真。真机行为见下方 field tests；未填即视为未验证。');
  lines.push('');
  lines.push('## 静态检查');
  lines.push('');
  const errors = analysis.diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = analysis.diagnostics.filter((d) => d.severity === 'warning').length;
  lines.push(`- 语法/方言：${errors} error / ${warnings} warning`);
  if (analysis.diagnostics.length > 0) {
    lines.push('');
    lines.push('| 级别 | 代码 | 消息 | 行 |');
    lines.push('|---|---|---|---|');
    for (const d of analysis.diagnostics.slice(0, 80)) {
      lines.push(`| ${d.severity} | ${d.code} | ${d.message.replace(/\|/g, '\\|')} | ${d.line} |`);
    }
  }
  lines.push('');
  lines.push('## 代码画像');
  lines.push('');
  lines.push('| 项 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 行数 / 代码行 / 注释行 | ${s.lines} / ${s.codeLines} / ${s.commentLines} |`);
  lines.push(`| POU | ${s.pous}（PROGRAM ${s.programs} / FB ${s.functionBlocks} / FUNCTION ${s.functions}） |`);
  lines.push(`| 全局标签 / 局部变量 | ${s.globalVars} / ${s.localVars} |`);
  lines.push(`| 标识符 / 中文标识符 | ${s.identifiers} / ${s.chineseIdentifiers} |`);
  lines.push(`| 软元件引用 | ${s.devices.length > 0 ? s.devices.join('、') : '—'} |`);
  lines.push(`| 未绑定裸软元件 | ${s.bareDevices.length > 0 ? s.bareDevices.join('、') : '—'} |`);
  lines.push(`| FB 类型 | ${s.fbTypes.length > 0 ? s.fbTypes.join('、') : '—'} |`);
  lines.push(`| 定时器/计数/FB | ${s.timers.length > 0 ? s.timers.join('、') : '—'} |`);
  lines.push(`| 命名前缀 | ${Object.entries(s.prefixes).map(([k, v]) => `${k}×${v}`).join('、') || '—'} |`);
  lines.push(`| CASE / 状态机 | ${s.hasCase ? '有' : '无'} / ${s.hasStateMachine ? '疑似' : '否'} |`);
  lines.push(`| 报警 / 停止相关词 | ${s.hasAlarmTerms ? '有' : '无'} / ${s.hasStopTerms ? '有' : '无'} |`);
  lines.push(`| HMI M/D 地址 | ${s.hasHmiAddresses ? '有' : '无'} |`);
  lines.push('');
  lines.push('## L2 静态安全');
  lines.push('');
  if (analysis.safetySkipped) {
    lines.push('未提供 baseline spec，跳过 spec 相关的 L2 判定（急停/输出驱动）。');
  } else if (analysis.safety.length === 0) {
    lines.push('未命中当前 L2 静态规则。注意：这不等于真机安全验证。');
  } else {
    lines.push('| 规则 | 说明 |');
    lines.push('|---|---|');
    for (const i of analysis.safety) lines.push(`| ${i.rule} | ${i.message.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  lines.push('## 真机测试记录');
  lines.push('');
  if (m.fieldTests.length === 0) {
    lines.push('**未提供**。请在真机验证后补 `field-tests.json`（见 docs/用户案例回收与分析.md），否则只能算静态分析。');
  } else {
    lines.push('| # | 用例 | 结果 | 期望 | 实际 | 日期/人 | 证据 |');
    lines.push('|---|---|---|---|---|---|---|');
    m.fieldTests.forEach((t, i) => {
      lines.push(
        `| ${i + 1} | ${t.name.replace(/\|/g, '\\|')} | ${t.result} | ${(t.expected ?? '').replace(/\|/g, '\\|')} | ${(t.actual ?? '').replace(/\|/g, '\\|')} | ${[t.date, t.operator].filter(Boolean).join(' / ')} | ${(t.evidence ?? []).join('<br>')} |`,
      );
    });
  }
  lines.push('');
  if (analysis.baseline) {
    lines.push('## 与 baseline 的差异');
    lines.push('');
    lines.push(`- baseline：\`${analysis.baseline.path}\``);
    lines.push(`- 行数差：${analysis.baseline.lineDelta >= 0 ? '+' : ''}${analysis.baseline.lineDelta}`);
    lines.push(`- 全局标签差：${analysis.baseline.globalVarDelta >= 0 ? '+' : ''}${analysis.baseline.globalVarDelta}`);
    lines.push(`- POU 差：${analysis.baseline.pouDelta >= 0 ? '+' : ''}${analysis.baseline.pouDelta}`);
    lines.push('');
    for (const line of renderCandidateMarkdown(analysis.baseline.styleCandidates, '习惯候选').split('\n')) {
      lines.push(line);
    }
    lines.push('');
  }
  lines.push('## 建议下一步');
  lines.push('');
  if (errors > 0) lines.push('1. 先修静态错误（error），再谈习惯沉淀。');
  if (analysis.safety.length > 0) lines.push('2. 复核 L2 安全命中项，确认是否存在真实旁路/粘死输出。');
  if (m.fieldTests.length === 0) lines.push('3. 在真机上补测试记录（含失败用例），否则不要标记为已验证。');
  if (analysis.baseline?.styleCandidates.candidates.length) {
    lines.push('4. 逐条确认习惯候选，用 `style adopt` 写入档案；不要自动采纳。');
  }
  if (
    errors === 0 &&
    analysis.safety.length === 0 &&
    m.fieldTests.length > 0 &&
    !analysis.baseline?.styleCandidates.candidates.length
  ) {
    lines.push('静态检查与真机记录齐全；可归档为参考案例。');
  }
  lines.push('');
  return lines.join('\n');
}

async function loadFieldTests(path: string): Promise<{ tests: FieldTest[]; evidenceFiles: string[] }> {
  const abs = resolve(path);
  const raw = JSON.parse(await readFile(abs, 'utf8')) as unknown;
  const list =
    Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { fieldTests?: unknown }).fieldTests)
        ? (raw as { fieldTests: unknown[] }).fieldTests
        : null;
  if (!list) throw new Error('--field-tests 必须是数组，或 { "fieldTests": [...] }');
  const tests: FieldTest[] = [];
  const evidenceFiles: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.name !== 'string' || !o.name.trim()) continue;
    const result = o.result === 'pass' || o.result === 'fail' ? o.result : 'not-run';
    const evidence = Array.isArray(o.evidence) ? o.evidence.map(String) : [];
    for (const e of evidence) {
      const p = resolve(dirname(abs), e);
      if (existsSync(p)) evidenceFiles.push(p);
    }
    tests.push({
      name: o.name,
      result,
      ...(typeof o.id === 'string' ? { id: o.id } : {}),
      ...(typeof o.expected === 'string' ? { expected: o.expected } : {}),
      ...(typeof o.actual === 'string' ? { actual: o.actual } : {}),
      ...(typeof o.date === 'string' ? { date: o.date } : {}),
      ...(typeof o.operator === 'string' ? { operator: o.operator } : {}),
      ...(evidence.length > 0 ? { evidence } : {}),
    });
  }
  return { tests, evidenceFiles };
}

/** 分析并落盘一个用户案例。 */
export async function analyzeCase(options: AnalyzeCaseOptions): Promise<AnalyzeCaseResult> {
  const loaded = await loadCaseInput(options.input);
  const parsed = parseWithRecovery(loaded.source);
  const diagnostics = analyzeST(parsed.ast, { target: 'FX5U' });
  const stats = statsOf(loaded.source, parsed.ast);

  let spec: RequirementSpec | undefined;
  let baseline: CaseAnalysis['baseline'];
  let baselineMeta: CaseMetadata['baseline'];
  if (options.baseline) {
    const b = await baselineOf(options.baseline);
    spec = b.spec;
    const bAst = parseST(b.source);
    const bStats = statsOf(b.source, bAst);
    baseline = {
      path: b.label,
      styleCandidates: extractStyleCandidates(b.source, loaded.source),
      lineDelta: stats.lines - bStats.lines,
      globalVarDelta: stats.globalVars - bStats.globalVars,
      pouDelta: stats.pous - bStats.pous,
    };
    baselineMeta = {
      path: b.label,
      sha256: sha256(b.source),
      ...(b.spec ? { spec: b.label } : {}),
    };
  }

  const safetySkipped = !spec;
  const safety = spec ? checkSafety(spec, loaded.source) : [];

  const name = options.name?.trim() || basename(resolve(options.input)).replace(/\.(st|txt|xml|gx3)$/i, '');
  const id = options.id?.trim() || `${stamp()}-${slug(name)}`;
  const outRoot = resolve(options.outDir ?? 'cases');
  const caseDir = join(outRoot, id);
  await mkdir(caseDir, { recursive: true });

  const inputFiles = await copyInputFiles(loaded.files, join(caseDir, 'input'));
  let fieldTests: FieldTest[] = [];
  let evidence: CaseMetadata['evidence'] = [];
  if (options.fieldTests) {
    const ft = await loadFieldTests(options.fieldTests);
    fieldTests = ft.tests;
    const evDir = join(caseDir, 'evidence');
    await mkdir(evDir, { recursive: true });
    const used = new Set<string>();
    const copyMap = new Map<string, string>();
    for (const file of ft.evidenceFiles) {
      let target = basename(file);
      let i = 2;
      while (used.has(target)) {
        const ext = extname(file);
        target = `${basename(file, ext)}-${i++}${ext}`;
      }
      used.add(target);
      await copyFile(file, join(evDir, target));
      const buf = await readFile(file);
      copyMap.set(basename(file), `evidence/${target}`);
      evidence.push({ path: `evidence/${target}`, sha256: sha256(buf), bytes: buf.length });
    }
    for (const test of fieldTests) {
      if (!test.evidence) continue;
      test.evidence = test.evidence.map((e) => copyMap.get(basename(e)) ?? e);
    }
  }

  const metadata: CaseMetadata = {
    schemaVersion: 1,
    id,
    name,
    createdAt: new Date().toISOString(),
    ...(options.machine ? { machine: options.machine } : {}),
    ...(options.cpu ? { cpu: options.cpu } : {}),
    ...(options.gxVersion ? { gxVersion: options.gxVersion } : {}),
    ...(options.operator ? { operator: options.operator } : {}),
    ...(options.notes ? { notes: options.notes } : {}),
    input: inputFiles,
    ...(baselineMeta ? { baseline: baselineMeta } : {}),
    fieldTests,
    evidence,
  };

  const analysis: CaseAnalysis = {
    metadata,
    stats,
    diagnostics,
    safety,
    safetySkipped,
    ingestWarnings: loaded.warnings,
    ...(baseline ? { baseline } : {}),
  };

  const actualStPath = join(caseDir, 'actual.st');
  const analysisJsonPath = join(caseDir, 'analysis.json');
  const analysisMarkdownPath = join(caseDir, 'analysis.md');
  await writeFile(actualStPath, loaded.source.endsWith('\n') ? loaded.source : `${loaded.source}\n`, 'utf8');
  await writeFile(analysisJsonPath, JSON.stringify(analysis, null, 2) + '\n', 'utf8');
  await writeFile(analysisMarkdownPath, renderAnalysisMarkdown(analysis), 'utf8');
  await writeFile(join(caseDir, 'case.json'), JSON.stringify(metadata, null, 2) + '\n', 'utf8');

  let candidatesJsonPath: string | undefined;
  let candidatesMarkdownPath: string | undefined;
  if (baseline) {
    candidatesJsonPath = join(caseDir, 'style_candidates.json');
    candidatesMarkdownPath = join(caseDir, 'style_candidates.md');
    await writeFile(candidatesJsonPath, JSON.stringify(baseline.styleCandidates, null, 2) + '\n', 'utf8');
    await writeFile(
      candidatesMarkdownPath,
      renderCandidateMarkdown(baseline.styleCandidates, `${name} 习惯候选`) + '\n',
      'utf8',
    );
  }

  return {
    caseDir,
    metadata,
    analysis,
    analysisJsonPath,
    analysisMarkdownPath,
    ...(candidatesJsonPath ? { candidatesJsonPath } : {}),
    ...(candidatesMarkdownPath ? { candidatesMarkdownPath } : {}),
    actualStPath,
  };
}

export interface CaseListRow {
  id: string;
  name: string;
  createdAt: string;
  machine?: string;
  fieldTests: number;
  pass: number;
  fail: number;
  errors: number;
  warnings: number;
  path: string;
}

/** 列出案例目录。 */
export async function listCases(outDir = 'cases'): Promise<CaseListRow[]> {
  const root = resolve(outDir);
  if (!existsSync(root)) return [];
  const rows: CaseListRow[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const caseJson = join(dir, 'case.json');
    const analysisJson = join(dir, 'analysis.json');
    if (!existsSync(caseJson)) continue;
    const meta = JSON.parse(await readFile(caseJson, 'utf8')) as CaseMetadata;
    const analysis = existsSync(analysisJson)
      ? (JSON.parse(await readFile(analysisJson, 'utf8')) as CaseAnalysis)
      : null;
    const pass = meta.fieldTests.filter((t) => t.result === 'pass').length;
    const fail = meta.fieldTests.filter((t) => t.result === 'fail').length;
    rows.push({
      id: meta.id,
      name: meta.name,
      createdAt: meta.createdAt,
      ...(meta.machine ? { machine: meta.machine } : {}),
      fieldTests: meta.fieldTests.length,
      pass,
      fail,
      errors: analysis?.diagnostics.filter((d) => d.severity === 'error').length ?? 0,
      warnings: analysis?.diagnostics.filter((d) => d.severity === 'warning').length ?? 0,
      path: relative(process.cwd(), dir).replace(/\\/g, '/'),
    });
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
