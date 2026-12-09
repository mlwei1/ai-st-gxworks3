/**
 * L2 安全规则（静态 P0 子集）。
 *
 * 只做「高置信、可解释、不会天天误报」的规则：
 *   L2_E_ESTOP_UNUSED        spec 声明了急停/停止输入，但程序正文从未引用
 *   L2_E_OUTPUT_NOT_DRIVEN   spec.io 的输出（Y）在程序里从未被赋值/作为 FB 输出
 *   L2_E_OUTPUT_STUCK_TRUE   输出被无条件赋 TRUE，或所有赋值都是 TRUE（粘死）
 *
 * 这不是完整的安全验证：时序、互锁、故障注入仍需 L3/L4。L2 通过只代表
 * 「没有命中这三类结构性 P0 缺陷」。
 */

import { parseST } from '../dialect/parser.ts';
import type { Expression, Statement } from '../dialect/ast.ts';
import type { RequirementSpec } from '../spec/schema.ts';
import { COMMUNICATION_FUNCTIONS, POSITIONING_FUNCTIONS } from '../dialect/instructions.ts';

export type SafetyRule =
  | 'L2_E_ESTOP_UNUSED'
  | 'L2_E_OUTPUT_NOT_DRIVEN'
  | 'L2_E_OUTPUT_STUCK_TRUE';

export interface SafetyIssue {
  rule: SafetyRule;
  message: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 去掉注释/字符串/VAR_GLOBAL，只留程序正文用于引用检查。 */
function bodyCode(source: string): string {
  return source
    .replace(/\bVAR_GLOBAL\b[\s\S]*?\bEND_VAR\b/g, ' ')
    .replace(/\(\*[\s\S]*?\*\)/g, ' ')
    .replace(/\/\/[^\n\r]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

function tokenPresent(code: string, token: string): boolean {
  const t = token.trim();
  if (!t) return false;
  const re = new RegExp(`(?<![A-Za-z0-9_\\u4e00-\\u9fff])${escapeRegExp(t)}(?![A-Za-z0-9_\\u4e00-\\u9fff])`);
  return re.test(code);
}

function exprName(expr: Expression): string | null {
  if (expr.kind === 'identifier') return expr.name;
  if (expr.kind === 'device') return expr.text;
  return null;
}

function isTrueLiteral(expr: Expression): boolean {
  if (expr.kind !== 'literal') return false;
  if (expr.literalType === 'boolean') return expr.value.trim().toUpperCase() === 'TRUE';
  if (expr.literalType === 'number') return expr.value.trim() === '1';
  return false;
}

interface Writes {
  /** 每个目标名的所有赋值右值；FB `=>` 输出用一个占位表达式表示（非恒 TRUE）。 */
  values: Map<string, Expression[]>;
  /** 顶层（任何 IF/CASE 之外）的无条件 TRUE 赋值目标。 */
  unconditionalTrue: Set<string>;
}

function addWrite(writes: Writes, name: string | null, value: Expression): void {
  if (!name) return;
  const list = writes.values.get(name) ?? [];
  list.push(value);
  writes.values.set(name, list);
}

function recordCallWrites(expr: Expression, writes: Writes): void {
  if (expr.kind !== 'call') return;
  // FB 的 `=>` 输出也是写目标；用自变量占位，避免被判定为“恒 TRUE”
  for (const arg of expr.outputArgs) {
    const name = exprName(arg.value);
    if (name) addWrite(writes, name, arg.value);
  }
  // 定位/通信指令把输出软元件作为位置参数传入（如 DRVA(..., bPulse, bDir)）
  const callee = expr.callee.toUpperCase();
  if (POSITIONING_FUNCTIONS[callee] || COMMUNICATION_FUNCTIONS[callee]) {
    for (const arg of expr.args) {
      const name = exprName(arg.value);
      if (name) addWrite(writes, name, arg.value);
    }
  }
}

function walk(stmts: Statement[], writes: Writes, conditional: boolean): void {
  for (const stmt of stmts) {
    switch (stmt.kind) {
      case 'assignStmt': {
        const name = exprName(stmt.target);
        addWrite(writes, name, stmt.value);
        recordCallWrites(stmt.value, writes);
        if (!conditional && name && isTrueLiteral(stmt.value)) writes.unconditionalTrue.add(name);
        break;
      }
      case 'ifStmt':
        for (const b of stmt.branches) walk(b.body, writes, true);
        walk(stmt.elseBody ?? [], writes, true);
        break;
      case 'caseStmt':
        for (const b of stmt.branches) walk(b.body, writes, true);
        walk(stmt.elseBody ?? [], writes, true);
        break;
      case 'forStmt':
      case 'whileStmt':
      case 'repeatStmt':
        walk(stmt.body, writes, true);
        break;
      case 'callStmt':
        recordCallWrites(stmt.call, writes);
        break;
      default:
        break;
    }
  }
}

function refsFor(device: string, addressToName: Map<string, string>): string[] {
  const refs = new Set<string>([device]);
  const label = addressToName.get(device.toUpperCase());
  if (label) refs.add(label);
  return [...refs];
}

function anyRefMatches(name: string, refs: string[]): boolean {
  const upper = name.toUpperCase();
  return refs.some((r) => r === name || r.toUpperCase() === upper);
}

/** 对已生成的 ST 执行 L2 静态安全规则。 */
export function checkSafety(spec: RequirementSpec, stSource: string): SafetyIssue[] {
  const issues: SafetyIssue[] = [];
  let ast;
  try {
    ast = parseST(stSource);
  } catch (e) {
    return [
      {
        rule: 'L2_E_OUTPUT_NOT_DRIVEN',
        message: `ST 无法解析，L2 无法判定：${e instanceof Error ? e.message : String(e)}`,
      },
    ];
  }

  const addressToName = new Map<string, string>();
  for (const gv of ast.globalVars) {
    if (gv.address) addressToName.set(gv.address.toUpperCase(), gv.name);
  }

  const body = bodyCode(stSource);

  // 1) 急停/安全停止输入必须被程序引用
  const estop = spec.safety?.estop?.trim();
  if (estop) {
    const refs = refsFor(estop, addressToName);
    if (!refs.some((r) => tokenPresent(body, r))) {
      issues.push({
        rule: 'L2_E_ESTOP_UNUSED',
        message: `spec.safety.estop='${estop}'（${refs.join(' / ')}）未在程序正文引用`,
      });
    }
  }

  // 2/3) 输出必须被驱动，且不能粘死为 TRUE
  const writes: Writes = { values: new Map(), unconditionalTrue: new Set() };
  for (const pou of ast.pous) walk(pou.body, writes, false);

  for (const io of spec.io ?? []) {
    if (!/^Y/i.test(io.device.trim())) continue;
    const refs = refsFor(io.device.trim(), addressToName);
    const matched = [...writes.values.entries()].filter(([name]) => anyRefMatches(name, refs));
    if (matched.length === 0) {
      issues.push({
        rule: 'L2_E_OUTPUT_NOT_DRIVEN',
        message: `输出 ${io.device}（${refs.join(' / ')}）在程序里从未被赋值或作为 FB 输出`,
      });
      continue;
    }
    const targets = new Set(matched.map(([name]) => name));
    if ([...targets].some((name) => writes.unconditionalTrue.has(name))) {
      issues.push({
        rule: 'L2_E_OUTPUT_STUCK_TRUE',
        message: `输出 ${io.device}（${[...targets].join(' / ')}）存在顶层无条件赋值 TRUE`,
      });
      continue;
    }
    const allValues = matched.flatMap(([, values]) => values);
    if (allValues.length > 0 && allValues.every(isTrueLiteral)) {
      issues.push({
        rule: 'L2_E_OUTPUT_STUCK_TRUE',
        message: `输出 ${io.device}（${[...targets].join(' / ')}）的所有赋值都是 TRUE，没有关断路径`,
      });
    }
  }

  return issues;
}
