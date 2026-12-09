/**
 * IEC 61131-10 XML → ST 源码（用于回收用户在 GX Works3 里的真实程序）。
 *
 * 只解析本工具/GX Works3 常见结构：
 *   <GlobalVars>、<Program>/<FunctionBlock>/<Function>、
 *   <InputVars>/<OutputVars>/<InOutVars>/<Vars>、<BodyContent xsi:type="ST"><ST>…</ST>
 *
 * 不是通用 XML 解析器；遇到不支持的结构会返回 warning，而不是静默丢代码。
 */

export interface XmlVar {
  name: string;
  typeName: string;
  initialValue?: string;
  address?: string;
  comment?: string;
  retain?: boolean;
  constant?: boolean;
}

export interface XmlPou {
  kind: 'program' | 'functionBlock' | 'function';
  name: string;
  returnType?: string;
  sections: { keyword: string; vars: XmlVar[] }[];
  body: string;
}

export interface XmlIngestResult {
  source: string;
  globalVars: XmlVar[];
  pous: XmlPou[];
  warnings: string[];
}

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attr(block: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(block);
  return m ? decodeXml(m[1]!) : undefined;
}

function blocks(xml: string, tag: string): Array<{ open: string; inner: string }> {
  const re = new RegExp(`(<${tag}\\b[^>]*>)([\\s\\S]*?)</${tag}>`, 'gi');
  const out: Array<{ open: string; inner: string }> = [];
  for (const m of xml.matchAll(re)) out.push({ open: m[1] ?? '', inner: m[2] ?? '' });
  return out;
}

function firstTagText(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  return m ? decodeXml(m[1]!).trim() : undefined;
}

function parseVariable(block: string): XmlVar | null {
  const name = attr(block, 'name');
  if (!name) return null;
  const typeName = firstTagText(block, 'TypeName') ?? '';
  const initial = attr(block, 'value');
  const address = attr(block, 'address');
  const comments = [...block.matchAll(/<CommentText>([\s\S]*?)<\/CommentText>/gi)].map((m) =>
    decodeXml(m[1]!).trim(),
  );
  return {
    name,
    typeName,
    ...(initial ? { initialValue: initial } : {}),
    ...(address ? { address } : {}),
    ...(comments.length > 0 ? { comment: comments[comments.length - 1] } : {}),
  };
}

function varsIn(block: string, tag: string): XmlVar[] {
  const container = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(block);
  if (!container) return [];
  const vars: XmlVar[] = [];
  for (const m of (container[1] ?? '').matchAll(/<Variable\b[^>]*>[\s\S]*?<\/Variable>/gi)) {
    const v = parseVariable(m[0] ?? '');
    if (v) vars.push(v);
  }
  return vars;
}

function bodyOf(block: string, warnings: string[], pouName: string): string {
  const bc = /<BodyContent\b[^>]*xsi:type\s*=\s*"ST"[^>]*>([\s\S]*?)<\/BodyContent>/i.exec(block);
  if (!bc) {
    if (/<BodyContent\b/i.test(block)) warnings.push(`${pouName}: BodyContent 不是 ST，已跳过`);
    return '';
  }
  const st = /<ST>([\s\S]*?)<\/ST>/i.exec(bc[1]!);
  return st ? decodeXml(st[1]!).replace(/\r\n?/g, '\n').trim() : '';
}

function renderVar(v: XmlVar, local: boolean): string {
  const type = v.typeName || 'BOOL';
  const init = v.initialValue ? ` := ${v.initialValue}` : '';
  const address = v.address ? ` AT ${v.address}` : '';
  const comment = v.comment ? (local ? ` // ${v.comment}` : ` '${v.comment.replace(/'/g, "''")}'`) : '';
  return `    ${v.name} : ${type}${address}${init};${comment}`;
}

function renderSection(keyword: string, vars: XmlVar[], local: boolean): string[] {
  if (vars.length === 0) return [];
  return [keyword, ...vars.map((v) => renderVar(v, local)), 'END_VAR', ''];
}

function renderPou(pou: XmlPou): string {
  const header =
    pou.kind === 'program'
      ? `PROGRAM ${pou.name}`
      : pou.kind === 'functionBlock'
        ? `FUNCTION_BLOCK ${pou.name}`
        : `FUNCTION ${pou.name}${pou.returnType ? ` : ${pou.returnType}` : ''}`;
  const end =
    pou.kind === 'program'
      ? 'END_PROGRAM'
      : pou.kind === 'functionBlock'
        ? 'END_FUNCTION_BLOCK'
        : 'END_FUNCTION';
  const vars = pou.sections.flatMap((s) => renderSection(s.keyword, s.vars, true));
  return [header, ...vars, pou.body, end, ''].join('\n');
}

/** 解析 XML；返回可分析的完整 ST 源码。 */
export function ingestIecXml(xml: string): XmlIngestResult {
  const warnings: string[] = [];
  const globalVars: XmlVar[] = [];
  for (const { open, inner } of blocks(xml, 'GlobalVars')) {
    for (const m of inner.matchAll(/<Variable\b[^>]*>[\s\S]*?<\/Variable>/gi)) {
      const v = parseVariable(m[0] ?? '');
      if (v) {
        globalVars.push({
          ...v,
          ...(/\bretain\s*=\s*"true"/i.test(open) ? { retain: true } : {}),
          ...(/\bconstant\s*=\s*"true"/i.test(open) ? { constant: true } : {}),
        });
      }
    }
  }

  const pous: XmlPou[] = [];
  const pouSpecs: Array<{ tag: string; kind: XmlPou['kind'] }> = [
    { tag: 'Program', kind: 'program' },
    { tag: 'FunctionBlock', kind: 'functionBlock' },
    { tag: 'Function', kind: 'function' },
  ];
  for (const { tag, kind } of pouSpecs) {
    for (const { open, inner: block } of blocks(xml, tag)) {
      const name = attr(open, 'name') ?? attr(block, 'name') ?? `${tag}_${pous.length + 1}`;
      const sections: XmlPou['sections'] = [];
      for (const [xmlTag, keyword] of [
        ['InputVars', 'VAR_INPUT'],
        ['OutputVars', 'VAR_OUTPUT'],
        ['InOutVars', 'VAR_IN_OUT'],
        ['Vars', 'VAR'],
      ] as const) {
        const vars = varsIn(block, xmlTag);
        if (vars.length > 0) sections.push({ keyword, vars });
      }
      if (sections.length === 0) warnings.push(`${name}: 未找到变量段（可能只有参数/返回值）`);
      pous.push({
        kind,
        name,
        ...(kind === 'function' ? { returnType: firstTagText(block, 'ReturnType') } : {}),
        sections,
        body: bodyOf(block, warnings, name),
      });
    }
  }

  if (pous.length === 0) warnings.push('XML 中未找到 Program/FunctionBlock/Function，可能不是 IEC 61131-10 工程 XML');

  const globalBlock =
    globalVars.length > 0
      ? [
          `VAR_GLOBAL${globalVars.some((v) => v.retain) ? ' RETAIN' : ''}${globalVars.some((v) => v.constant) ? ' CONSTANT' : ''}`,
          ...globalVars.map((v) => renderVar(v, false)),
          'END_VAR',
          '',
        ].join('\n')
      : '';
  const source = [globalBlock, ...pous.map(renderPou)].filter((s) => s.trim()).join('\n');

  return { source, globalVars, pous, warnings };
}
