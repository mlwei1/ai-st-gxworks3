/**
 * 模板参数契约校验。
 *
 * spec.template.params 是「需求 → 模板」的唯一输入通道。历史问题：
 * `faultReset: true` 被静默当成字符串 "true"，未知参数 `autoStopSeconds`
 * 被静默忽略，生成结果看起来成功、语义却与 spec 不符。
 *
 * 本模块把参数名/类型/枚举值变成可失败的契约；generate 在实例化前调用。
 */

import type { StTemplate, TemplateParamDef } from './types.ts';

export interface TemplateParamIssue {
  /** 机器可读：UNKNOWN / TYPE / VALUE */
  code: 'TEMPLATE_PARAM_UNKNOWN' | 'TEMPLATE_PARAM_TYPE' | 'TEMPLATE_PARAM_VALUE';
  param: string;
  message: string;
}

function isNumericString(value: string): boolean {
  return value.trim() !== '' && Number.isFinite(Number(value));
}

function matchesType(def: TemplateParamDef, value: string | number | boolean): boolean {
  switch (def.type) {
    case 'number':
      return typeof value === 'number'
        ? Number.isFinite(value)
        : typeof value === 'string' && isNumericString(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      if (typeof value === 'boolean') return true;
      if (typeof value === 'string') {
        return ['true', 'false', '1', '0', 'yes', 'no', 'on', 'off'].includes(value.trim().toLowerCase());
      }
      return false;
    default:
      return false;
  }
}

function describeType(value: string | number | boolean): string {
  if (typeof value === 'string') return `字符串 "${value}"`;
  if (typeof value === 'number') return `数字 ${value}`;
  return `布尔值 ${value}`;
}

/**
 * 校验外部传入的模板参数。
 *
 * - 未声明的参数名 → 报 warning（提示拼写错误/旧字段，但不阻断历史 spec）；
 * - 类型不匹配 → 报 error（如把 boolean 传给 string 参数）；
 * - `values` 非空时校验枚举值（error）。
 */
export function validateTemplateParams(
  template: StTemplate,
  provided: Record<string, string | number | boolean | undefined>,
): TemplateParamIssue[] {
  const defs = new Map(template.params.map((p) => [p.name, p]));
  const issues: TemplateParamIssue[] = [];

  for (const [name, value] of Object.entries(provided)) {
    if (value === undefined) continue;
    const def = defs.get(name);
    if (!def) {
      const available = template.params.map((p) => p.name).join(', ') || '（无）';
      issues.push({
        code: 'TEMPLATE_PARAM_UNKNOWN',
        param: name,
        message: `模板 '${template.name}' 没有参数 '${name}'；可用参数：${available}`,
      });
      continue;
    }
    if (!matchesType(def, value)) {
      issues.push({
        code: 'TEMPLATE_PARAM_TYPE',
        param: name,
        message: `模板参数 '${name}' 应为 ${def.type}，实际是${describeType(value)}`,
      });
      continue;
    }
    if (def.values && def.values.length > 0) {
      const normalized = String(value).trim();
      if (!def.values.includes(normalized)) {
        issues.push({
          code: 'TEMPLATE_PARAM_VALUE',
          param: name,
          message: `模板参数 '${name}' 只能是 ${def.values.join(' / ')}，实际是 '${normalized}'`,
        });
      }
    }
  }

  return issues;
}
