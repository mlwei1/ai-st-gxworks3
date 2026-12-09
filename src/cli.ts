#!/usr/bin/env node
/**
 * ai-st-gxworks3 —— AI 驱动的三菱 GX Works3 ST 代码生成与校验工具。
 *
 * 子命令：
 *   check     校验 ST 文件（语法 + 三菱方言静态检查）
 *   build-xml ST 文件 → IEC61131-10 XML（可直接导入 GX Works3）
 *   generate  自然语言需求 → ST 代码 + XML
 *   prompt    打印将要使用的系统提示词（调试用）
 */

import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import { analyzeST, type Diagnostic } from './dialect/analyzer.ts';
import { parseWithRecovery } from './dialect/recovery.ts';
import { generateLabelCsvFiles } from './emit/label-csv.ts';
import {
  renderLocalLabelTable,
  renderPOUAsText,
  renderPOUDeclarations,
  renderProjectAsText,
  renderVarSheetTable,
} from './emit/text.ts';
import { astToIecProject } from './emit/iec-project.ts';
import { emitIecXml } from './emit/iecxml.ts';
import { generateFromSpec } from './gen/generate.ts';
import { extractPouBodies } from './pipeline/pou-text.ts';
import { buildXmlFromStFile } from './pipeline/build.ts';
import { deliverFromSpec, formatDeliverySummary } from './deliver/index.ts';
import { analyzeCase, listCases } from './case/index.ts';
import {
  benchSpecPaths,
  evaluateSpecs,
  evalOutDir,
  loadResultsFile,
  resolveSpecPaths,
  writeEvalReport,
} from './eval/index.ts';
import { runMcpServer } from './mcp/server.ts';
import { parseCompilerErrors } from './gen/compiler-feedback.ts';
import { listTemplates } from './templates/index.ts';
import { formatSpecDiagnostics } from './spec/index.ts';
import {
  formatSimDiagnostics,
  formatSimReport,
  runScenarioWithObservations,
  validateScenario,
} from './sim/index.ts';
import { convertAIGenerated, type AIGeneratedProject } from './ai/convert.ts';
import { generateST, loadLLMConfig, pingLLM } from './ai/client.ts';
import {
  aiConfigPaths,
  configFromProvider,
  deleteAIConfig,
  formatMissingConfig,
  maskApiKey,
  materializeAIConfig,
  PROVIDER_PRESETS,
  requireAIConfig,
  resolveAIConfig,
  saveAIConfig,
  type AIConfigFile,
} from './ai/config.ts';
import { buildSystemPrompt } from './ai/prompt.ts';
import { loadStyleFile, resolveStyleDirectory, resolveStyleFiles } from './style/index.ts';
import type { StyleProfile } from './style/index.ts';
import { createStyleTemplate } from './style/index.ts';
import { checkSpecAgainstStyle } from './style/check-spec.ts';
import { loadSpecFile } from './spec/load.ts';
import { extractStyleCandidates, renderCandidateMarkdown, type StyleCandidate } from './style/diff-candidates.ts';
import { adoptCandidates } from './style/adopt.ts';
import { styleErrors, validateStyleProfile } from './style/validate.ts';
import { diffStyleProfiles, renderStyleDiff } from './style/diff.ts';
import { migrateStyleRaw } from './style/migrate.ts';

const SEVERITY_ICON: Record<Diagnostic['severity'], string> = {
  error: '✖',
  warning: '▲',
  info: '·',
};

/* ------------------------------------------------------------------ */
/* 参数解析                                                           */
/* ------------------------------------------------------------------ */

interface Args {
  _: string[];
  [key: string]: string | boolean | undefined;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { _: [] };
  // 短选项映射
  const shortMap: Record<string, string> = { o: 'out', n: 'name', t: 'target' };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        args[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        // 值为下一个 token 时，只要它本身不是选项（- 开头）就消费；
        // 避免 --llm -o out 把 -o 当成 --llm 的值。
        if (next && !next.startsWith('-')) {
          args[a.slice(2)] = next;
          i++;
        } else {
          args[a.slice(2)] = true;
        }
      }
    } else if (a.startsWith('-') && a.length > 1) {
      // 短选项：-o value / -o=value
      const key = a.slice(1);
      const eq = key.indexOf('=');
      if (eq !== -1) {
        args[shortMap[key.slice(0, eq)] ?? key.slice(0, eq)] = key.slice(eq + 1);
      } else {
        const next = argv[i + 1];
        const mapped = shortMap[key] ?? key;
        if (next && !next.startsWith('-')) {
          args[mapped] = next;
          i++;
        } else {
          args[mapped] = true;
        }
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

/* ------------------------------------------------------------------ */
/* 输出辅助                                                           */
/* ------------------------------------------------------------------ */

function printDiagnostics(diags: Diagnostic[], sourceName: string): number {
  const errors = diags.filter((d) => d.severity === 'error').length;
  const warnings = diags.filter((d) => d.severity === 'warning').length;

  if (diags.length === 0) {
    console.log(`✓ ${sourceName} 校验通过，未发现问题。`);
    return 0;
  }

  console.log(`\n${sourceName} —— ${errors} 个错误, ${warnings} 个警告\n`);
  for (const d of diags) {
    const loc = `${sourceName}:${d.line}:${d.column}`;
    const pou = d.pou ? ` [${d.pou}]` : '';
    console.log(`${SEVERITY_ICON[d.severity]} ${loc}${pou} ${d.code}: ${d.message}`);
    if (d.hint) console.log(`    ↳ ${d.hint}`);
  }
  console.log('');
  return errors;
}

/* ------------------------------------------------------------------ */
/* 子命令                                                             */
/* ------------------------------------------------------------------ */

async function cmdCheck(args: Args): Promise<number> {
  const files = args._;
  if (files.length === 0) {
    console.error('用法: ai-st-gxworks3 check <file.st> [更多文件...]');
    return 2;
  }
  let totalErrors = 0;
  for (const f of files) {
    const src = await readFile(resolve(f), 'utf8');
    const { ast, errors } = parseWithRecovery(src);

    // 语法错误
    if (errors.length > 0) {
      console.log(`\n${basename(f)} —— ${errors.length} 个语法错误\n`);
      for (const e of errors) {
        console.log(`✖ ${basename(f)}:${e.line}:${e.column} 语法错误: ${e.message}`);
      }
      console.log('');
      totalErrors += errors.length;
    }

    // 语义与方言检查（能解析出的部分）
    const diags = analyzeST(ast, {
      target: (args.target as 'FX5U' | 'iQ-R') ?? 'FX5U',
      includeWarnings: args.noWarnings !== true,
    });
    if (diags.length > 0) {
      totalErrors += printDiagnostics(diags, basename(f));
    } else if (errors.length === 0) {
      console.log(`✓ ${basename(f)} 校验通过，未发现问题。`);
    }
  }
  return totalErrors > 0 ? 1 : 0;
}

/**
 * 生成 GX Works3 粘贴用文本 + 标签 CSV。
 *
 * 这是**推荐的主流程**：GX Works3 强制结构化工程模式，变量声明与 ST 本体分离，
 * 外部文本无法直接写进工程，只能：
 *   1) 标签 CSV → 导入到「全局标签」
 *   2) ST 文本 → 粘贴进「程序本体」/「标签设置」
 */
async function cmdBuildText(args: Args): Promise<number> {
  const input = args._[0];
  if (!input) {
    console.error('用法: ai-st-gxworks3 build-text <file.st> [-o outdir]');
    return 2;
  }
  const src = await readFile(resolve(input), 'utf8');

  const { ast, errors } = parseWithRecovery(src);
  if (errors.length > 0) {
    console.log(`\n${basename(input)} —— ${errors.length} 个语法错误\n`);
    for (const e of errors) {
      console.log(`✖ ${basename(input)}:${e.line}:${e.column} 语法错误: ${e.message}`);
    }
    console.log('');
    console.error('存在语法错误，未生成文本。修复后再试。');
    return 1;
  }

  const diags = analyzeST(ast, { target: (args.target as 'FX5U' | 'iQ-R') ?? 'FX5U' });
  const errorCount = diags.filter((d) => d.severity === 'error').length;
  if (errorCount > 0) {
    printDiagnostics(diags, basename(input));
    console.error('存在错误，未生成文本。修复后再试。');
    return 1;
  }
  printDiagnostics(diags, basename(input));

  const base = (args.out as string) ?? input.replace(/\.st$/i, '');
  const outDir = resolve(base);
  await mkdir(outDir, { recursive: true });

  // 1) 每个 POU 一个「程序本体」文本，直接粘贴进「程序本体」工作表
  for (const pou of ast.pous) {
    const text = renderPOUAsText(pou, { includeComments: args.declare !== false });
    await writeFile(resolve(outDir, `${pou.name}.st`), text, 'utf8');
    console.log(`✓ ${pou.name}.st  → 粘贴进 GX Works3「程序本体」工作表`);
  }

  // 2) 每个 POU 一个「标签设置」录入表
  for (const pou of ast.pous) {
    const table = renderLocalLabelTable(pou);
    if (table) {
      await writeFile(resolve(outDir, `${pou.name}_labels.txt`), table, 'utf8');
    }
  }
  console.log(`✓ *_labels.txt  → 「标签设置」工作表逐行录入用`);

  // 4) 标签 CSV（GX Works3 标签导入的唯一通道）
  {
    const labelFiles = generateLabelCsvFiles(ast, {
      projectName: (args.name as string) ?? undefined,
    });
    for (const f of labelFiles) {
      await writeFile(resolve(outDir, f.name), f.content);
    }
    console.log(`✓ 标签 CSV 已保存: ${outDir}\\*.csv（UTF-16，可直接导入 GX Works3）`);
  }

  // 5) 汇总速查表
  await writeFile(
    resolve(outDir, 'local_labels_table.txt'),
    renderVarSheetTable(ast),
    'utf8',
  );
  console.log(`✓ local_labels_table.txt  → 全部局部标签汇总`);

  console.log('');
  console.log('导入步骤：');
  console.log('  1) 程序/FB 右键 → 局部标签 → 导入文件 → 选 *_local_labels.csv');
  console.log('  2) 全局标签 右键 → 导入文件 → 选 Global.csv');
  console.log('  3) 「程序本体」工作表 → 全选 → 粘贴对应 .st 内容');
  console.log('  4) 转换 → 全部转换，检查编译错误');
  console.log('');
  console.log('  备选（无 CSV 导入时）：按 *_labels.txt 在「标签设置」工作表手工录入');

  return 0;
}

/**
 * 生成 GX Works3 可导入的 IEC 61131-10 XML。
 *
 * 这是「落地通道 A」的核心产物：一次导入即可带上
 * Program + 局部/全局标签 + 结构体 + ST 正文。
 *
 * 注意：本期只导出 Program；FB/Function 会在告警中说明并跳过。
 */
async function cmdBuildXml(args: Args): Promise<number> {
  const input = args._[0];
  if (!input) {
    console.error('用法: ai-st-gxworks3 build-xml <file.st> [-o outdir]');
    return 2;
  }
  const src = await readFile(resolve(input), 'utf8');
  const { ast, errors } = parseWithRecovery(src);
  if (errors.length > 0) {
    console.log(`\n${basename(input)} —— ${errors.length} 个语法错误\n`);
    for (const e of errors) {
      console.log(`✖ ${basename(input)}:${e.line}:${e.column} 语法错误: ${e.message}`);
    }
    console.log('');
    console.error('存在语法错误，未生成 XML。');
    return 1;
  }

  const target = (args.target as 'FX5U' | 'iQ-R') ?? 'FX5U';
  const diags = analyzeST(ast, { target });
  const errorCount = diags.filter((d) => d.severity === 'error').length;
  printDiagnostics(diags, basename(input));
  if (errorCount > 0) {
    console.error('存在错误，未生成 XML。修复后再试。');
    return 1;
  }
  if (target !== 'FX5U') {
    console.log(`▲ 注意：当前 profile 只实现 FX5U；--target ${target} 暂未生效。`);
  }

  const projectName =
    (args.name as string) ?? basename(input).replace(/\.st$/i, '');
  const outDir = resolve((args.out as string) ?? `${projectName}-iecxml`);
  await mkdir(outDir, { recursive: true });

  const mapped = astToIecProject(ast, {
    contentName: projectName,
    createdAt: new Date().toISOString(),
    // 保留原始正文注释（AST 不携带语句级注释）
    bodyTexts: extractPouBodies(src),
  });
  for (const w of mapped.warnings) console.log(`▲ ${w}`);

  const xml = emitIecXml(mapped.project);
  const xmlPath = resolve(outDir, `${projectName}.xml`);
  await writeFile(xmlPath, xml, 'utf8');
  console.log(`\n✓ ${projectName}.xml  → GX Works3：工程 → 导入 → IEC61131-10 XML格式`);

  // 标签 CSV 作为备份通道（IEC XML 导入失败时仍可走「标签 CSV + 粘贴 ST」）
  const labelFiles = generateLabelCsvFiles(ast, { projectName });
  for (const f of labelFiles) {
    await writeFile(resolve(outDir, f.name), f.content);
  }
  console.log(`✓ 标签 CSV 备份: ${outDir}\\*.csv`);

  const manifest = {
    tool: 'ai-st-gxworks3',
    format: 'IEC61131-10',
    target,
    source: basename(input),
    generatedAt: new Date().toISOString(),
    programs: mapped.project.programs.map((p) => p.name),
    structs: (mapped.project.types ?? []).map((t) => t.name),
    globalVars: (mapped.project.globalVars ?? []).map((g) => g.name),
    warnings: mapped.warnings,
  };
  await writeFile(resolve(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`✓ manifest.json（程序/结构体/全局变量/告警清单）`);

  console.log('');
  console.log('导入步骤：');
  console.log('  1) 打开已配置 FX5U CPU 参数/任务的 GX Works3 工程（建议用模板工程）');
  console.log('  2) 工程 → 导入 → IEC61131-10 XML格式 → 选本 XML');
  console.log('  3) 转换 → 全部转换，检查编译结果');
  console.log('  备选：标签 CSV 导入 + 程序本体粘贴 ST（见 build-text）');
  return 0;
}

/**
 * `sim <scenario.json> [--observed obs.json]`：仿真场景 DSL 校验 + 半自动断言。
 *
 * 不带 --observed 时输出执行清单（供在 GX Simulator3 中操作并采集观测值）。
 */
async function cmdSim(args: Args): Promise<number> {
  const scenarioPath = args._[0];
  if (!scenarioPath) {
    console.error('用法: ai-st-gxworks3 sim <scenario.json> [--observed obs.json] [--write-obs-template obs.json] [-o outdir]');
    return 2;
  }
  const scenarioFile = resolve(scenarioPath);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(scenarioFile, 'utf8'));
  } catch (e) {
    console.error(`读取场景失败：${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const validated = validateScenario(raw);
  if (validated.diagnostics.length > 0) console.log(formatSimDiagnostics(validated.diagnostics));
  if (!validated.ok || !validated.scenario) {
    console.error('场景校验失败。');
    return 1;
  }
  const scenario = validated.scenario;
  const outDir = typeof args.out === 'string' ? resolve(args.out) : resolve('out', `${scenario.name}-sim`);

  const observedPath = typeof args.observed === 'string' ? args.observed : undefined;
  const tplPath = typeof args['write-obs-template'] === 'string' ? args['write-obs-template'] : undefined;
  if (tplPath) {
    const template = {
      scenario: scenario.name,
      observedAt: new Date().toISOString(),
      steps: scenario.steps.map((s, i) => ({
        step: i + 1,
        name: s.name,
        values: {},
      })),
    };
    await writeFile(resolve(tplPath), JSON.stringify(template, null, 2), 'utf8');
    console.log(`已写出观测文件模板：${resolve(tplPath)}（填入各步骤实际读到的设备值）`);
  }

  if (!observedPath) {
    console.log(`\n场景 ${scenario.name}（${scenario.steps.length} 步）执行清单：`);
    scenario.steps.forEach((s, i) => {
      const sets = s.set ? Object.entries(s.set).map(([k, v]) => `${k}=${String(v)}`).join(', ') : '';
      const exps = s.expect ? Object.entries(s.expect).map(([k, v]) => `${k}=${String(v)}`).join(', ') : '';
      console.log(`  ${i + 1}. ${s.name}${sets ? ` | 写: ${sets}` : ''}${exps ? ` | 期望: ${exps}` : ''}`);
    });
    console.log('\n操作：GX Works3 打开工程 → 调试 → 仿真 → 开始仿真 → 批监视写/读设备，');
    console.log('      把每步读到的值填入观测文件，再用 --observed <obs.json> 运行断言。');
    return 0;
  }

  let observationsRaw: unknown;
  try {
    observationsRaw = JSON.parse(await readFile(resolve(observedPath), 'utf8'));
  } catch (e) {
    console.error(`读取观测文件失败：${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const result = runScenarioWithObservations(scenario, observationsRaw as never);
  if (result.diagnostics.length > 0) console.log(formatSimDiagnostics(result.diagnostics));
  console.log(formatSimReport(result));

  await mkdir(outDir, { recursive: true });
  const reportPath = resolve(outDir, 'report.json');
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        scenario: scenario.name,
        scenarioFile,
        observedFile: resolve(observedPath),
        ok: result.ok,
        mismatchCount: result.mismatchCount,
        steps: result.steps,
        diagnostics: result.diagnostics,
        generatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`报告：${reportPath}`);
  return result.ok ? 0 : 1;
}

/**
 * `gen <spec.json>`：Spec → 模板实例化 → 解析/方言检查 → IEC XML 工程包。
 *
 * 当前为确定性模板路径；LLM 兜底与编译诊断修复循环在后续迭代接入。
 */
async function cmdGen(args: Args): Promise<number> {
  if (args['list-templates']) {
    const templates = listTemplates();
    console.log(`可用模板（${templates.length}）：\n`);
    for (const t of templates) {
      const params = t.params
        .map((p) => `${p.name}=${p.default ?? ''}`)
        .join(', ');
      console.log(`  ${t.name.padEnd(24)} ${t.description}`);
      if (params) console.log(`     参数: ${params}`);
    }
    console.log('');
    console.log(
      '  step_sequence            （特殊）SFC/STL 风格步进程序：不实例化模板库，由 spec.sequence 生成；见 docs/ST步进程序.md',
    );
    return 0;
  }

  const specPath = args._[0];
  if (!specPath) {
    console.error(
      '用法: ai-st-gxworks3 gen <spec.json> [-o outdir] [--llm] [--compiler-errors errors.json] [--style profile.json] [--hmi-from-style] [--labels en|zh] [--list-templates]',
    );
    return 2;
  }

  const outDir = typeof args.out === 'string' ? args.out : undefined;
  const useLlm = args.llm === true || (typeof args.llm === 'string' && args.llm !== 'false');

  // GX Works3 编译错误回灌（半自动）：--compiler-errors <file>（JSON 或纯文本）
  let compilerErrors;
  const compilerErrorsPath = typeof args['compiler-errors'] === 'string' ? args['compiler-errors'] : undefined;
  if (compilerErrorsPath) {
    if (!useLlm) {
      console.error('--compiler-errors 需要同时指定 --llm（回灌需要 LLM 重新生成）。');
      return 2;
    }
    try {
      const raw = await readFile(resolve(compilerErrorsPath), 'utf8');
      const parsed = parseCompilerErrors(raw);
      compilerErrors = parsed.entries;
      for (const w of parsed.diagnostics) console.warn(`▲ ${w.code}: ${w.message}`);
      if (compilerErrors.length === 0) {
        console.warn('▲ 编译错误文件中没有识别到有效条目，按普通 LLM 兜底流程继续。');
      } else {
        console.log(`已读取 ${compilerErrors.length} 条 GX Works3 编译错误，将作为修复反馈。`);
      }
    } catch (e) {
      console.error(`读取编译错误文件失败：${e instanceof Error ? e.message : String(e)}`);
      return 2;
    }
  }

  // 编程习惯档案（可选，支持逗号多级 / 目录自动合并：--style user.json,company.json,project.json 或 --style profiles/users/alice）
  const stylePath = typeof args.style === 'string' ? args.style : undefined;
  let style;
  if (stylePath) {
    const loadedStyle = await loadStyleArg(stylePath);
    if (!loadedStyle.ok || !loadedStyle.profile) {
      console.error(`✖ 编程习惯档案校验失败：${loadedStyle.diagnostics.map((d) => d.message).join('; ')}`);
      return 2;
    }
    style = loadedStyle.profile;
  }

  const result = await generateFromSpec(resolve(specPath), {
    outDir,
    useLlm,
    compilerErrors,
    labelLanguage:
      args.labels === 'en' || args.labels === 'zh' ? (args.labels as 'en' | 'zh') : undefined,
    style,
    applyHmiFromStyle: args['hmi-from-style'] === true,
  });

  if (result.specDiagnostics.length > 0) {
    console.error(formatSpecDiagnostics(result.specDiagnostics));
  }
  const codeDiags = result.diagnostics;
  if (codeDiags.length > 0) {
    printDiagnostics(
      codeDiags.map((d) => ({
        severity: d.severity,
        code: d.code,
        message: d.message,
        line: d.line ?? 0,
        column: d.column ?? 0,
        pou: d.pou,
        hint: d.hint,
      })) as Diagnostic[],
      result.spec?.name ?? specPath,
    );
  }
  for (const w of result.warnings) console.log(`▲ ${w}`);

  if (!result.ok) {
    console.error(`\n✖ 生成失败（spec 校验或代码检查未通过），产物已写入: ${result.outDir}`);
    return 1;
  }

  console.log(
    `\n✓ 生成成功: ${result.spec?.name}（${
      result.generator === 'llm' ? 'LLM 兜底生成' : `模板 ${result.templateName}`
    }）`,
  );
  if (result.compilerDiagnostics?.length) {
    console.log(`  回灌编译错误: ${result.compilerDiagnostics.length} 条`);
  }
  if (result.attempts > 1) console.log(`  生成尝试: ${result.attempts} 轮`);
  if (result.stPath) console.log(`  ST       : ${result.stPath}`);
  if (result.xmlPath) console.log(`  IEC XML  : ${result.xmlPath}`);
  if (result.labelFiles?.length) console.log(`  标签 CSV : ${result.labelFiles.length} 个`);
  if (result.hmiCsvPath) console.log(`  HMI 表   : ${result.hmiCsvPath}`);
  if (result.alarmCsvPath) console.log(`  报警表   : ${result.alarmCsvPath}`);
  if (result.manifestPath) console.log(`  manifest : ${result.manifestPath}`);
  console.log('');
  console.log('导入步骤：');
  console.log('  1) 复制纯 ST 模板：copy templates\\FX5U_ST_Template.gx3 %TEMP%\\run.gx3');
  console.log('  2) GX Works3 打开副本 → 工程 → 导入 → IEC61131-10 XML格式 → 选上面的 XML');
  console.log('  3) 转换 → 全部转换，检查 Error/Warning');
  return 0;
}

/**
 * `deliver <spec.json> [-o outdir] [--sim report.json] [--native-evidence a.png,b.png]`
 * 生成交付工程包：ST/XML/标签 + report.md + trace.json + delivery.json(SHA256)。
 */
async function cmdDeliver(args: Args): Promise<number> {
  const specPath = args._[0];
  if (!specPath) {
    console.error(
      '用法: ai-st-gxworks3 deliver <spec.json> [-o outdir] [--sim report.json] [--native-evidence 证据1,证据2]',
    );
    return 2;
  }
  const nativeRaw = typeof args['native-evidence'] === 'string' ? args['native-evidence'] : undefined;
  const nativeEvidencePaths = nativeRaw
    ? nativeRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;
  const target = typeof args.target === 'string' ? (args.target as 'FX5U' | 'FX5UJ' | 'iQ-R') : undefined;

  const result = await deliverFromSpec({
    specPath,
    outDir: typeof args.out === 'string' ? args.out : undefined,
    target,
    simReportPath: typeof args.sim === 'string' ? args.sim : undefined,
    nativeEvidencePaths,
  });

  console.log(formatDeliverySummary(result));
  console.log(`文件数：${result.files.length}（SHA256 清单见 delivery.json）`);
  for (const row of result.trace) {
    console.log(`  ${row.id}: 本地=${row.localCheck} 仿真=${row.sim} 原生=${row.nativeCompile}`);
  }
  if (!result.ok) {
    console.error('\n✖ 交付状态 FAIL（详见 report.md 失败诊断）');
    return 1;
  }
  console.log('\n✓ 交付包已生成（人工审查点见 report.md 第 6 节）');
  return 0;
}

/** `mcp`：启动内置 MCP Server（stdio）。 */
async function cmdMcp(): Promise<number> {
  await runMcpServer();
  return 0;
}

/**
 * 解析 --style 参数：支持单文件、逗号多级、目录（目录内按 scope 排序合并）。
 */
async function loadStyleArg(value: string): Promise<{
  ok: boolean;
  profile?: StyleProfile;
  diagnostics: Array<{ message: string }>;
}> {
  const paths = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (paths.length === 0) {
    return { ok: false, diagnostics: [{ message: '--style 不能为空' }] };
  }
  if (paths.length === 1) {
    const abs = resolve(paths[0]);
    try {
      const st = await stat(abs);
      if (st.isDirectory()) {
        const r = await resolveStyleDirectory(abs);
        return { ok: r.ok, profile: r.profile ?? undefined, diagnostics: r.diagnostics };
      }
    } catch {
      // 不存在时交给 loadStyleFile 报错
    }
    const r = await loadStyleFile(abs);
    return { ok: r.ok, profile: r.profile ?? undefined, diagnostics: r.diagnostics };
  }
  const r = await resolveStyleFiles(paths.map((p) => resolve(p)));
  return { ok: r.ok, profile: r.profile ?? undefined, diagnostics: r.diagnostics };
}

/** `style` 子命令：档案列表/查看/校验/合并 + 从生成物 diff 提取候选规则。 */
async function cmdStyle(args: Args): Promise<number> {
  const action = args._[0];
  const rest = args._.slice(1);
  const dir = typeof args.dir === 'string' ? args.dir : 'profiles';

  const walk = async (p: string): Promise<string[]> => {
    const out: string[] = [];
    let entries;
    try {
      entries = await readdir(resolve(p), { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of entries) {
      const fp = join(p, e.name);
      if (e.isDirectory()) out.push(...(await walk(fp)));
      else if (e.name.endsWith('.json')) out.push(fp);
    }
    return out;
  };

  if (!action || action === 'help') {
    console.log(`用法: ai-st-gxworks3 style <list|show|check|merge|candidates> [参数]`);
    console.log(`  style list [--dir profiles]                    列出全部习惯档案`);
    console.log(`  style show <profile.json>                      查看档案内容`);
    console.log(`  style check [<profile.json>...] [--dir profiles] 校验档案`);
    console.log(`  style merge <a.json> <b.json> [-o merged.json] 多级合并（后者覆盖前者）`);
    console.log(`  style diff <a.json> <b.json> [--json]         比较两个档案的字段差异`);
    console.log(`  style candidates --generated gen.st --actual user.st [-o outdir]`);
    console.log(`                                                 对比生成物与用户修改，提取候选规则`);
    console.log(`  style check-spec <spec.json> --style p.json   用档案检查 spec 偏差（HMI/超时/报警码/手动按钮）`);
    console.log(`  style init --out p.json [--name 名称] [--scope user|company|project]`);
    console.log(`                                                 生成空白习惯档案模板`);
    console.log(`  style migrate <profile.json> [-o out.json] [--force]`);
    console.log(`                                                 迁移旧版档案到 schemaVersion=1`);
    console.log(`  style adopt --profile p.json --candidates candidates.json [-o out.json] [--min high|medium] [--force] [--dry-run]`);
    console.log(`                                                 把候选规则采纳进档案（有冲突时默认拒绝写盘）`);
    return 0;
  }

  if (action === 'list') {
    const files = await walk(dir);
    if (files.length === 0) {
      console.log(`（${dir} 下没有 json 档案）`);
      return 0;
    }
    for (const f of files) {
      const r = await loadStyleFile(f);
      if (!r.ok || !r.profile) {
        console.log(`✖ ${f}：${r.diagnostics.map((d) => d.message).join('; ')}`);
        continue;
      }
      const p = r.profile;
      console.log(
        `- ${p.name}${p.title ? ` — ${p.title}` : ''}` +
          `（scope=${p.scope ?? '-'}，语言=${p.labels?.language ?? '-'}，超时=${p.defaults?.cylinderTimeoutMs ?? '-'}ms）`,
      );
      console.log(`    ${f}`);
    }
    return 0;
  }

  if (action === 'show') {
    const file = rest[0];
    if (!file) {
      console.error('用法: ai-st-gxworks3 style show <profile.json>');
      return 2;
    }
    const r = await loadStyleFile(resolve(file));
    if (!r.ok || !r.profile) {
      console.error(`✖ 档案校验失败：${r.diagnostics.map((d) => d.message).join('; ')}`);
      return 1;
    }
    console.log(JSON.stringify(r.profile, null, 2));
    return 0;
  }

  if (action === 'check') {
    const files = rest.length > 0 ? rest : await walk(dir);
    let errors = 0;
    for (const f of files) {
      const r = await loadStyleFile(resolve(f));
      if (!r.ok) {
        errors++;
        console.error(`✖ ${f}：${r.diagnostics.map((d) => d.message).join('; ')}`);
        continue;
      }
      const ruleDiags = validateStyleProfile(r.profile!);
      const errs = styleErrors(ruleDiags);
      errors += errs.length;
      if (ruleDiags.length === 0) {
        console.log(`✓ ${f}`);
      } else {
        console.log(`▲ ${f}`);
        for (const d of ruleDiags) {
          console.log(`  ${d.severity === 'error' ? '✖' : '▲'} ${d.code}: ${d.message}`);
        }
      }
    }
    return errors > 0 ? 1 : 0;
  }

  if (action === 'diff') {
    const [aPath, bPath] = rest;
    if (!aPath || !bPath) {
      console.error('用法: ai-st-gxworks3 style diff <a.json> <b.json> [--json]');
      return 2;
    }
    const ra = await loadStyleFile(resolve(aPath));
    const rb = await loadStyleFile(resolve(bPath));
    if (!ra.ok || !ra.profile || !rb.ok || !rb.profile) {
      console.error(
        `✖ 档案校验失败：${[...ra.diagnostics, ...rb.diagnostics].map((d) => d.message).join('; ')}`,
      );
      return 1;
    }
    const entries = diffStyleProfiles(ra.profile, rb.profile);
    if (args.json === true) {
      console.log(JSON.stringify(entries, null, 2));
    } else {
      console.log(renderStyleDiff(entries, ra.profile.name, rb.profile.name));
    }
    return 0;
  }

  if (action === 'merge') {
    if (rest.length === 0) {
      console.error('用法: ai-st-gxworks3 style merge <a.json> <b.json> ... [-o merged.json]');
      return 2;
    }
    const r = await resolveStyleFiles(rest.map((f) => resolve(f)));
    if (!r.ok || !r.profile) {
      console.error(`✖ 合并失败：${r.diagnostics.map((d) => d.message).join('; ')}`);
      return 1;
    }
    const out = typeof args.out === 'string' ? args.out : undefined;
    const text = JSON.stringify(r.profile, null, 2) + '\n';
    if (out) {
      await writeFile(resolve(out), text, 'utf8');
      console.log(`✓ 已合并 ${rest.length} 个档案 → ${out}`);
    } else {
      console.log(text);
    }
    return 0;
  }

  if (action === 'adopt') {
    const profilePath = typeof args.profile === 'string' ? args.profile : rest[0];
    const candidatesPath = typeof args.candidates === 'string' ? args.candidates : rest[1];
    if (!profilePath || !candidatesPath) {
      console.error(
        '用法: ai-st-gxworks3 style adopt --profile p.json --candidates candidates.json [-o out.json] [--min high|medium|low]',
      );
      return 2;
    }
    const loadedProfile = await loadStyleFile(resolve(profilePath));
    if (!loadedProfile.ok || !loadedProfile.profile) {
      console.error(`✖ 档案校验失败：${loadedProfile.diagnostics.map((d) => d.message).join('; ')}`);
      return 1;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(resolve(candidatesPath), 'utf8'));
    } catch (e) {
      console.error(`✖ 读取候选文件失败：${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    const list = Array.isArray(raw)
      ? (raw as StyleCandidate[])
      : ((raw as { candidates?: StyleCandidate[] }).candidates ?? null);
    if (!Array.isArray(list)) {
      console.error('✖ 候选文件应为数组，或 style_candidates.json（含 candidates 字段）');
      return 1;
    }
    const minConfidence =
      args.min === 'high' || args.min === 'medium' || args.min === 'low'
        ? (args.min as 'high' | 'medium' | 'low')
        : 'medium';
    const adopted = adoptCandidates(loadedProfile.profile, list, { minConfidence });
    console.log(`采纳 ${adopted.adopted.length} 条候选规则（最低置信度 ${minConfidence}）：`);
    for (const a of adopted.adopted) console.log(`  ✓ ${a}`);
    if (adopted.skipped.length > 0) {
      console.log(`跳过 ${adopted.skipped.length} 条：`);
      for (const s of adopted.skipped) console.log(`  - ${s}`);
    }
    if (adopted.diagnostics.length > 0) {
      console.log(`规则校验：${adopted.diagnostics.length} 条提示`);
      for (const d of adopted.diagnostics) {
        console.log(`  ${d.severity === 'error' ? '✖' : '▲'} ${d.code}: ${d.message}`);
      }
    }
    const ruleErrors = styleErrors(adopted.diagnostics);
    if (ruleErrors.length > 0 && args.force !== true) {
      console.error(
        `✖ 采纳后档案存在 ${ruleErrors.length} 个规则冲突，未写盘（确认无误可加 --force）`,
      );
      return 1;
    }
    if (args['dry-run'] === true) {
      console.log('（dry-run：只预览，不写盘）');
      console.log(JSON.stringify(adopted.profile, null, 2));
      return 0;
    }
    const out = typeof args.out === 'string' ? args.out : undefined;
    const text = JSON.stringify(adopted.profile, null, 2) + '\n';
    if (out) {
      await writeFile(resolve(out), text, 'utf8');
      console.log(`✓ 已写入 ${out}`);
    } else {
      console.log(text);
    }
    return 0;
  }

  if (action === 'check-spec') {
    const specArg = typeof args.spec === 'string' ? args.spec : rest[0];
    const styleArg = typeof args.style === 'string' ? args.style : rest[1];
    if (!specArg || !styleArg) {
      console.error('用法: ai-st-gxworks3 style check-spec <spec.json> --style <profile.json|目录>');
      return 2;
    }
    const specRes = await loadSpecFile(resolve(specArg));
    if (!specRes.ok || !specRes.spec) {
      console.error(`✖ spec 校验失败：${specRes.diagnostics.map((d) => d.message).join('; ')}`);
      return 1;
    }
    const styleRes = await loadStyleArg(styleArg);
    if (!styleRes.ok || !styleRes.profile) {
      console.error(`✖ 档案校验失败：${styleRes.diagnostics.map((d) => d.message).join('; ')}`);
      return 1;
    }
    const diags = checkSpecAgainstStyle(specRes.spec, styleRes.profile);
    if (diags.length === 0) {
      console.log('✓ spec 与习惯档案一致');
      return 0;
    }
    console.log(`spec 与习惯档案有 ${diags.length} 处偏差（仅提示，不阻断生成）：`);
    for (const d of diags) console.log(`  ▲ ${d.code}: ${d.message}`);
    return 0;
  }

  if (action === 'init') {
    const out = typeof args.out === 'string' ? args.out : rest[0];
    const name =
      typeof args.name === 'string'
        ? args.name
        : out
          ? basename(out).replace(/\.json$/i, '')
          : undefined;
    const scopeArg = typeof args.scope === 'string' ? args.scope : undefined;
    const scope = scopeArg === 'company' || scopeArg === 'project' ? scopeArg : 'user';
    if (!out || !name) {
      console.error(
        '用法: ai-st-gxworks3 style init --out profiles/users/alice.json [--name alice] [--scope user|company|project] [--force]',
      );
      return 2;
    }
    const target = resolve(out);
    if (args.force !== true) {
      try {
        await stat(target);
        console.error(`✖ 文件已存在：${out}（加 --force 覆盖）`);
        return 1;
      } catch {
        // 不存在则继续
      }
    }
    const profile = createStyleTemplate(name, scope);
    await writeFile(target, JSON.stringify(profile, null, 2) + '\n', 'utf8');
    console.log(`✓ 已生成档案模板 ${out}（name=${name}, scope=${scope}）`);
    console.log('  下一步：按 profiles/questions.md 补充 HMI/报警码/停止序列习惯，再用 style check 校验');
    return 0;
  }

  if (action === 'migrate') {
    const file = typeof args.file === 'string' ? args.file : rest[0];
    if (!file) {
      console.error('用法: ai-st-gxworks3 style migrate <profile.json> [-o out.json] [--force]');
      return 2;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(resolve(file), 'utf8'));
    } catch (e) {
      console.error(`✖ 读取档案失败：${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    const r = migrateStyleRaw(raw);
    for (const d of r.diagnostics) console.log(`  ▲ ${d.code}: ${d.message}`);
    if (!r.ok || !r.profile) {
      console.error('✖ 档案迁移失败');
      return 1;
    }
    if (!r.changed) {
      console.log(`✓ 档案版本已是最新（schemaVersion=1）：${file}`);
      return 0;
    }
    const out =
      typeof args.out === 'string' ? args.out : args.force === true ? file : undefined;
    const text = JSON.stringify(r.profile, null, 2) + '\n';
    if (!out) {
      console.log(text);
      console.error('（预览）确认后加 -o out.json 或 --force 写盘');
      return 0;
    }
    await writeFile(resolve(out), text, 'utf8');
    console.log(`✓ 已迁移并写入 ${out}`);
    return 0;
  }

  if (action === 'candidates') {
    const gen = typeof args.generated === 'string' ? args.generated : undefined;
    const act = typeof args.actual === 'string' ? args.actual : undefined;
    if (!gen || !act) {
      console.error(
        '用法: ai-st-gxworks3 style candidates --generated gen.st --actual user_modified.st [-o outdir]',
      );
      return 2;
    }
    const report = extractStyleCandidates(await readFile(resolve(gen), 'utf8'), await readFile(resolve(act), 'utf8'));
    const md = renderCandidateMarkdown(report);
    console.log(md);
    const out = typeof args.out === 'string' ? args.out : undefined;
    if (out) {
      await mkdir(resolve(out), { recursive: true });
      await writeFile(resolve(out, 'style_candidates.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
      await writeFile(resolve(out, 'style_candidates.md'), md, 'utf8');
      console.log(`✓ 候选报告已写入 ${out}/style_candidates.json 与 .md`);
    }
    return report.ok ? 0 : 1;
  }

  console.error(`未知 style 动作：${action}（可用 list/show/check/merge/candidates）`);
  return 2;
}

async function cmdGenerate(args: Args): Promise<number> {
  const requirement = args._.join(' ') || (args.req as string);
  if (!requirement) {
    console.error('用法: ai-st-gxworks3 generate "控制需求描述" [--io io.txt] [--out out.st] [--style profile.json]');
    console.error('  或: ai-st-gxworks3 generate --req "控制需求描述"');
    return 2;
  }

  let ioTable: string | undefined;
  if (args.io && typeof args.io === 'string') {
    ioTable = await readFile(resolve(args.io), 'utf8');
  }

  // 编程习惯档案（可选）：注入 system prompt / 需求文本；支持文件/目录/多级
  let aiStyle;
  if (typeof args.style === 'string') {
    const styleResult = await loadStyleArg(args.style);
    if (!styleResult.ok || !styleResult.profile) {
      console.error(`✖ 编程习惯档案校验失败：${styleResult.diagnostics.map((d) => d.message).join('; ')}`);
      return 2;
    }
    aiStyle = styleResult.profile;
  }

  console.log('正在调用 AI 生成 GX Works3 ST 代码…');
  let generated;
  try {
    generated = await generateST(
      {
        requirement,
        ioTable,
        existingVariables: typeof args.vars === 'string' ? await readFile(resolve(args.vars), 'utf8') : undefined,
        target: (args.target as 'FX5U' | 'iQ-R') ?? 'FX5U',
        style: aiStyle,
      },
      await loadLLMConfig(),
    );
  } catch (e) {
    console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }

  console.log(`✓ AI 生成完成（尝试 ${generated.attempts} 次）`);

  const project = generated.json as AIGeneratedProject;
  const converted = convertAIGenerated(project);

  if (converted.warnings.length > 0) {
    console.log('\n转换告警:');
    for (const w of converted.warnings) console.log(`  ▲ ${w}`);
  }

  // 静态检查
  const diags = analyzeST(converted.ast, {
    target: (args.target as 'FX5U' | 'iQ-R') ?? 'FX5U',
  });
  const errors = printDiagnostics(diags, 'AI 生成结果');
  if (errors > 0) {
    console.error('\nAI 生成的结果未通过静态检查，建议修正需求后重试。');
  }

  // 输出：ST 源码 + 粘贴用文本 + 标签 CSV
  const stPath = (args.out as string) ?? 'generated.st';
  await mkdir(resolve(stPath, '..'), { recursive: true });
  await writeFile(resolve(stPath), converted.combined, 'utf8');
  console.log(`\n✓ ST 源码已保存: ${stPath}`);

  const outDir = stPath.replace(/\.st$/i, '');
  await mkdir(resolve(outDir), { recursive: true });

  for (const pou of converted.ast.pous) {
    const text = renderPOUAsText(pou, { includeComments: args.declare !== false });
    await writeFile(resolve(outDir, `${pou.name}.st`), text, 'utf8');
    const table = renderLocalLabelTable(pou);
    if (table) await writeFile(resolve(outDir, `${pou.name}_labels.txt`), table, 'utf8');
  }
  console.log(`✓ 粘贴用文本已保存: ${outDir}\\*.st`);
  console.log(`✓ 标签录入表已保存: ${outDir}\\*_labels.txt`);

  await writeFile(
    resolve(outDir, 'local_labels_table.txt'),
    renderVarSheetTable(converted.ast),
    'utf8',
  );
  console.log(`✓ 局部标签速查表已保存: ${outDir}\\local_labels_table.txt`);

  {
    const labelFiles = generateLabelCsvFiles(converted.ast, {
      projectName: (args.name as string) ?? undefined,
    });
    for (const f of labelFiles) {
      await writeFile(resolve(outDir, f.name), f.content);
    }
    console.log(`✓ 标签 CSV 已保存: ${outDir}\\*.csv`);
  }

  // AI 生成结果也直接产出可导入 GX Works3 的 IEC 61131-10 XML
  let xmlPath: string | undefined;
  if (errors === 0) {
    const built = await buildXmlFromStFile(stPath, {
      outDir,
      projectName: (args.name as string) ?? basename(stPath).replace(/\.st$/i, ''),
      target: (args.target as 'FX5U' | 'iQ-R') ?? 'FX5U',
    });
    if (built.ok && built.xmlPath) {
      xmlPath = built.xmlPath;
      console.log(`✓ IEC XML 已保存: ${built.xmlPath}`);
    } else {
      console.log('▲ IEC XML 未生成（不影响 ST 文本）：');
      for (const d of built.diagnostics.filter((x) => x.severity === 'error')) {
        console.log(`  ${d.code}: ${d.message}`);
      }
    }
  }

  console.log('');
  if (xmlPath) {
    console.log('导入步骤（推荐 XML）：');
    console.log('  1) GX Works3 新建 FX5U 工程（程序语言选“不指定”）');
    console.log(`  2) 工程 → 导入文件 → IEC61131-10 XML格式 → ${xmlPath}`);
    console.log('  3) 转换 → 全部转换，检查 Error:0');
    console.log('');
  }
  console.log('备选导入步骤（粘贴）：');
  console.log('  1) 程序/FB 右键 → 局部标签 → 导入文件 → *_local_labels.csv');
  console.log('  2) 全局标签 右键 → 导入文件 → Global.csv');
  console.log('  3) 「程序本体」工作表粘贴对应 .st 内容');
  console.log('  4) 转换 → 全部转换');

  return errors > 0 ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* AI 模型配置                                                         */
/* ------------------------------------------------------------------ */

function aiSourceLabel(source: string): string {
  return (
    {
      env: '环境变量',
      project: '项目配置',
      'project-legacy': '项目配置（config/ai.json）',
      user: '用户配置',
      explicit: 'AI_ST_GXWORKS3_CONFIG',
      none: '未配置',
    } as Record<string, string>
  )[source] ?? source;
}

async function cmdAi(args: Args): Promise<number> {
  const sub = args._[0] ?? 'status';

  if (args.help === true || sub === 'help' || sub === '--help' || sub === '-h') {
    console.log(`ai —— 配置 AI 模型（API Key / 端点 / 模型）

  ai setup [--provider <name>] [--api-key <key> | --api-key-env <ENV> | --api-key-stdin]
           [--base-url <url>] [--model <name>] [--project] [--no-test]
  ai status
  ai test
  ai path
  ai clear [--project] --yes

provider: ${Object.keys(PROVIDER_PRESETS).join(' / ')}
`);
    return 0;
  }

  if (sub === 'path') {
    const paths = aiConfigPaths();
    console.log(`用户配置 : ${paths.user}`);
    console.log(`项目配置 : ${paths.project}`);
    console.log(`兼容配置 : ${paths.projectLegacy}`);
    if (paths.explicit) console.log(`显式配置 : ${paths.explicit}`);
    return 0;
  }

  if (sub === 'status') {
    const r = await resolveAIConfig();
    if (!r.config) {
      console.error(formatMissingConfig(r));
      return 1;
    }
    console.log('AI 模型配置');
    console.log(`  来源     : ${aiSourceLabel(r.source)}${r.path ? `（${r.path}）` : ''}`);
    console.log(`  provider : ${r.config.provider ?? r.provider}`);
    console.log(`  协议     : ${r.config.protocol}`);
    console.log(`  端点     : ${r.config.baseUrl}`);
    console.log(`  模型     : ${r.config.model}`);
    console.log(`  API Key  : ${maskApiKey(r.config.apiKey)}`);
    console.log(`  超时     : ${Math.round((r.config.timeoutMs ?? 600000) / 1000)}s`);
    return 0;
  }

  if (sub === 'test') {
    let config;
    try {
      config = await requireAIConfig();
    } catch (e) {
      console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    console.log(`正在测试 ${config.provider ?? config.protocol} / ${config.model} …`);
    try {
      const r = await pingLLM(config);
      console.log(`✓ 连通正常（${r.latencyMs} ms）：${r.reply}`);
      return 0;
    } catch (e) {
      console.error(`✖ 连通失败：${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }

  if (sub === 'clear') {
    if (args.yes !== true) {
      console.error('用法: ai clear [--project] --yes');
      console.error('  默认删除用户配置；--project 删除项目 .ai-st-gxworks3/config.json');
      return 2;
    }
    const paths = aiConfigPaths();
    const targets = args.project
      ? [paths.project, paths.projectLegacy]
      : [paths.user, paths.project, paths.projectLegacy];
    let removed = 0;
    for (const path of targets) {
      if (await deleteAIConfig(path)) {
        console.log(`✓ 已删除 ${path}`);
        removed++;
      }
    }
    if (removed === 0) console.log('没有找到可删除的配置文件。');
    return 0;
  }

  if (sub !== 'setup') {
    console.error(`未知 ai 子命令：${sub}
用法: ai setup|status|test|path|clear`);
    return 2;
  }

  let provider = typeof args.provider === 'string' ? args.provider.toLowerCase() : '';
  let baseUrl = typeof args['base-url'] === 'string' ? args['base-url'].trim() : '';
  let model = typeof args.model === 'string' ? args.model.trim() : '';
  let apiKey = typeof args['api-key'] === 'string' ? args['api-key'].trim() : '';
  let apiKeyEnv = typeof args['api-key-env'] === 'string' ? args['api-key-env'].trim() : '';
  if (args['api-key-stdin'] === true) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    apiKey = Buffer.concat(chunks).toString('utf8').trim();
  }
  const isTTY = Boolean(process.stdin.isTTY);

  if (!provider) {
    if (!isTTY) {
      console.error('缺少 --provider。可选：' + Object.keys(PROVIDER_PRESETS).join(', '));
      console.error('示例: ai setup --provider deepseek --api-key sk-xxx');
      return 2;
    }
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    provider = ((await rl.question('Provider（anthropic/openai/deepseek/qwen/moonshot/ollama/custom）[deepseek]: ')).trim() || 'deepseek').toLowerCase();
    rl.close();
  }

  const preset = PROVIDER_PRESETS[provider];
  if (!preset) {
    console.error(`未知 provider '${provider}'；可用：${Object.keys(PROVIDER_PRESETS).join(', ')}`);
    return 2;
  }

  if (isTTY && (!baseUrl || !model)) {
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    if (!baseUrl && preset.baseUrl) {
      baseUrl = ((await rl.question(`Base URL [${preset.baseUrl}]: `)).trim() || preset.baseUrl);
    }
    if (!model && preset.model) {
      model = ((await rl.question(`Model [${preset.model}]: `)).trim() || preset.model);
    }
    if (!apiKey && !apiKeyEnv && !preset.allowNoKey) {
      console.log('提示：API Key 输入会显示在终端；也可以稍后用 --api-key-env 只保存环境变量名。');
      apiKey = (await rl.question('API Key: ')).trim();
    }
    rl.close();
  }

  baseUrl = baseUrl || preset.baseUrl;
  model = model || preset.model;
  if (!baseUrl) {
    console.error('缺少 --base-url（custom provider 必须提供端点）');
    return 2;
  }
  if (!model) {
    console.error('缺少 --model（custom provider 必须提供模型名）');
    return 2;
  }
  if (!apiKey && !apiKeyEnv && !preset.allowNoKey) {
    if (preset.keyEnv && process.env[preset.keyEnv]) {
      apiKeyEnv = preset.keyEnv;
    } else {
      console.error(
        `缺少 API Key。请用 --api-key <key> 或 --api-key-env ${preset.keyEnv ?? 'ENV_NAME'}，` +
          `或先设置环境变量 ${preset.keyEnv ?? 'YOUR_API_KEY'}。`,
      );
      return 2;
    }
  }

  let file: AIConfigFile;
  try {
    file = configFromProvider(provider, {
      ...(baseUrl ? { baseUrl } : {}),
      ...(model ? { model } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(typeof args.protocol === 'string' && (args.protocol === 'anthropic' || args.protocol === 'openai')
        ? { protocol: args.protocol }
        : {}),
    });
  } catch (e) {
    console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }

  const path = await saveAIConfig(file, {
    ...(args.project === true ? { scope: 'project' as const } : {}),
    ...(typeof args.out === 'string' ? { path: resolve(args.out) } : {}),
  });
  console.log(`✓ AI 配置已写入：${path}`);
  console.log(`  provider : ${provider}`);
  console.log(`  端点     : ${file.baseUrl}`);
  console.log(`  模型     : ${file.model}`);
  console.log(`  API Key  : ${file.apiKey ? maskApiKey(file.apiKey) : file.apiKeyEnv ? `env:${file.apiKeyEnv}` : '（本地模型，无需 key）'}`);
  console.log('  提示     : 配置文件已尝试设为仅当前用户可读写；不要把 key 提交到 git。');

  const check = await resolveAIConfig();
  if (check.source === 'env') {
    console.log('  ▲ 注意   : 当前环境变量会覆盖配置文件；如需使用刚保存的配置，请先清除 ANTHROPIC_*/OPENAI_*/AI_ST_GXWORKS3_* 相关变量。');
  }

  if (args['no-test'] !== true) {
    try {
      const r = await pingLLM(materializeAIConfig(file));
      console.log(`✓ 连通测试通过（${r.latencyMs} ms）：${r.reply}`);
    } catch (e) {
      console.error(`▲ 配置已保存，但连通测试失败：${e instanceof Error ? e.message : String(e)}`);
      console.error('  请检查端点、模型名与 API Key；修好后运行 ai test。');
      return 1;
    }
  }
  return 0;
}

/**
 * `case analyze|list|show`：回收用户在 GX Works3 里的真实程序并静态分析。
 * 不做仿真；真机行为用 --field-tests 记录。
 */
async function cmdCase(args: Args): Promise<number> {
  const sub = args._[0] ?? 'analyze';
  const outDir = typeof args.out === 'string' ? args.out : 'cases';

  if (sub === 'list') {
    const rows = await listCases(outDir);
    if (rows.length === 0) {
      console.log(`案例库为空：${resolve(outDir)}`);
      return 0;
    }
    console.log(`案例库：${resolve(outDir)}（${rows.length} 个）
`);
    console.log('ID                                  设备           测试(pass/fail)  静态(err/warn)  名称');
    for (const r of rows) {
      console.log(
        `${r.id.padEnd(35)} ${(r.machine ?? '—').padEnd(14)} ${String(`${r.pass}/${r.fail}`).padEnd(16)} ${String(`${r.errors}/${r.warnings}`).padEnd(15)} ${r.name}`,
      );
    }
    return 0;
  }

  if (sub === 'show') {
    const target = args._[1];
    if (!target) {
      console.error('用法: ai-st-gxworks3 case show <id|目录> [--out cases]');
      return 2;
    }
    const dir = existsSync(target) ? resolve(target) : resolve(outDir, target);
    const md = join(dir, 'analysis.md');
    if (!existsSync(md)) {
      console.error(`找不到案例分析：${md}`);
      return 1;
    }
    console.log(await readFile(md, 'utf8'));
    return 0;
  }

  if (sub !== 'analyze') {
    console.error(`未知 case 子命令：${sub}
用法: case analyze|list|show`);
    return 2;
  }

  const input = args._[1];
  if (!input) {
    console.error(
      '用法: ai-st-gxworks3 case analyze <file.st|file.xml|目录> [--baseline spec.json|file.st] [--field-tests tests.json] [-o cases]',
    );
    return 2;
  }

  try {
    const r = await analyzeCase({
      input,
      outDir,
      ...(typeof args.id === 'string' ? { id: args.id } : {}),
      ...(typeof args.name === 'string' ? { name: args.name } : {}),
      ...(typeof args.machine === 'string' ? { machine: args.machine } : {}),
      ...(typeof args.cpu === 'string' ? { cpu: args.cpu } : {}),
      ...(typeof args['gx-version'] === 'string' ? { gxVersion: args['gx-version'] } : {}),
      ...(typeof args.operator === 'string' ? { operator: args.operator } : {}),
      ...(typeof args.notes === 'string' ? { notes: args.notes } : {}),
      ...(typeof args.baseline === 'string' ? { baseline: args.baseline } : {}),
      ...(typeof args['field-tests'] === 'string' ? { fieldTests: args['field-tests'] } : {}),
    });
    const errors = r.analysis.diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = r.analysis.diagnostics.filter((d) => d.severity === 'warning').length;
    console.log(`✓ 案例已归档：${r.caseDir}`);
    console.log(`  静态检查 : ${errors} error / ${warnings} warning`);
    console.log(`  L2 安全  : ${r.analysis.safetySkipped ? '跳过（未提供 baseline spec）' : `${r.analysis.safety.length} 项命中`}`);
    console.log(`  真机测试 : ${r.metadata.fieldTests.length} 条（pass ${r.metadata.fieldTests.filter((t) => t.result === 'pass').length} / fail ${r.metadata.fieldTests.filter((t) => t.result === 'fail').length}）`);
    console.log(`  习惯候选 : ${r.analysis.baseline?.styleCandidates.candidates.length ?? '—'} 条`);
    console.log(`  报告     : ${r.analysisMarkdownPath}`);
    console.log(`  机读     : ${r.analysisJsonPath}`);
    if (r.candidatesMarkdownPath) console.log(`  候选     : ${r.candidatesMarkdownPath}`);
    return 0;
  } catch (e) {
    console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/**
 * `eval [spec...] [--bench] [--out dir] [--results results.json] [--strict]`
 * 只自动化 L0；L1/L3 从 --results 注入；FTR 在 L2 实现前始终为未测量。
 */
async function cmdEval(args: Args): Promise<number> {
  let specs: string[];
  try {
    if (args.bench) {
      specs = await benchSpecPaths();
    } else {
      const inputs = args._.filter((x): x is string => typeof x === 'string');
      if (inputs.length === 0) {
        console.error(
          '用法: ai-st-gxworks3 eval <spec.json|目录>... [--bench] [-o outdir] [--results results.json] [--strict]',
        );
        return 2;
      }
      specs = await resolveSpecPaths(inputs);
    }
  } catch (e) {
    console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }

  const outDir = evalOutDir(typeof args.out === 'string' ? args.out : undefined);
  let results;
  try {
    results =
      typeof args.results === 'string' ? await loadResultsFile(resolve(args.results)) : undefined;
  } catch (e) {
    console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }

  const report = await evaluateSpecs(specs, {
    outDir,
    results,
    strict: args.strict === true,
  });
  const paths = await writeEvalReport(report, outDir);
  const s = report.summary;
  const pct = s.total ? Math.round((s.l0Pass / s.total) * 1000) / 10 : 0;
  console.log(`评测完成：L0 ${s.l0Pass}/${s.total} 通过（${pct}%）`);
  console.log(`  首轮 L0 : ${s.firstPassL0}/${s.total}（不是 FTR）`);
  console.log(`  L2 安全 : ${s.l2Pass}/${s.total} 通过`);
  const metric = (m: {status: string; value?: number}) =>
    m.status === 'not-measured' ? '未测量' : `${Math.round((m.value ?? 0) * 1000) / 10}%`;
  console.log(`  CPR(L1) : ${metric(s.cpr)}`);
  console.log(`  BPR(L3) : ${metric(s.bpr)}`);
  console.log(`  FTR     : ${metric(s.ftr)}`);
  console.log(`  报告    : ${paths.markdown}`);
  console.log(`  机读    : ${paths.json}`);
  if (s.l0Fail > 0 || s.l2Fail > 0) {
    console.error(`✖ L0 失败 ${s.l0Fail} 个，L2 安全失败 ${s.l2Fail} 个`);
    return 1;
  }
  return 0;
}

function cmdPrompt(args: Args): void {
  const target = (args.target as 'FX5U' | 'iQ-R') ?? 'FX5U';
  console.log(buildSystemPrompt(target));
}

/* ------------------------------------------------------------------ */
/* 主入口                                                             */
/* ------------------------------------------------------------------ */

function usage(): void {
  console.log(`ai-st-gxworks3 —— 三菱 GX Works3 ST 代码生成与校验工具

用法:
  ai-st-gxworks3 check <file.st> [...]        校验 ST（语法 + 三菱方言检查）
  ai-st-gxworks3 gen <spec.json>              ★ Spec → 模板生成 ST + IEC XML 工程包
  ai-st-gxworks3 sim <scenario.json>           ★ 仿真场景校验 + 半自动断言（观测文件）
  ai-st-gxworks3 deliver <spec.json>          ★ 交付工程包（报告 + 追溯矩阵 + SHA256）
  ai-st-gxworks3 eval [spec...]               ★ 评测 L0 并输出 eval.json/eval.md（--bench 跑基准）
  ai-st-gxworks3 case analyze <input>         ★ 回收用户 ST/XML 案例：静态检查+差异+习惯候选
  ai-st-gxworks3 case list|show <id>          案例库列表/查看
  ai-st-gxworks3 ai setup|status|test|path     ★ 配置 AI 模型（API Key / 端点 / 模型）
  ai-st-gxworks3 mcp                          启动 MCP Server（stdio，供 AI Agent 调用）
  ai-st-gxworks3 build-xml <file.st>          生成 IEC 61131-10 XML（可直接导入 GX Works3）
  ai-st-gxworks3 build-text <file.st>          生成 ST 文本 + 标签 CSV（备选通道）
  ai-st-gxworks3 generate "<需求>"             AI 生成 ST（LLM，旧流程）
  ai-st-gxworks3 prompt                       打印系统提示词
  ai-st-gxworks3 style list|show|check|merge|candidates
                                              编程习惯档案管理 / 修改 diff 候选规则提取

通用选项:
  --target FX5U|iQ-R     目标 CPU 系列（默认 FX5U）
  --no-declare           不生成顶部声明速查注释
  --no-warnings          只显示错误
  -o, --out <path>       输出文件或目录
  --name <name>          工程名（写入 CSV 第 1 行）
  --io <file>            IO 分配表文件
  --vars <file>          已有变量清单文件
  --bench                eval：跑 bench/b_*.json 基准集
  --results <json>       eval：注入 L1 编译 / L3 行为 / MRO 结果
  --strict               eval：任一 warning 也判 L0 失败
  --baseline <file>      case：对比生成物（spec.json 或 .st/.xml）
  --field-tests <json>   case：真机测试记录（含 evidence 路径）
  --machine <text>       case：设备/机台
  --operator <text>      case：提供人
  --gx-version <text>    case：GX Works3 版本
  --notes <text>         case：备注
  --provider <name>      ai setup：anthropic/openai/deepseek/qwen/moonshot/ollama/custom
  --api-key <key>        ai setup：API Key（会写入本地配置；注意 shell 历史）
  --api-key-env <name>   ai setup：只保存环境变量名，不保存 key 本身
  --base-url <url>       ai setup：覆盖端点
  --model <name>         ai setup：覆盖模型
  --project              ai setup/clear：使用项目配置 .ai-st-gxworks3/config.json

示例:
  ai-st-gxworks3 check program.st
  ai-st-gxworks3 build-text program.st -o ./out
  ai-st-gxworks3 generate "电机启停控制，按下启动按钮运行10秒后自动停止" --io io.txt

导入 GX Works3（标签只能导入 CSV，XML 仅支持导出）：
  1) 程序/FB 右键 → 局部标签 → 导入文件 → *_local_labels.csv
  2) 全局标签   右键 → 导入文件 → Global.csv
  3) 「程序本体」工作表 → 全选 → 粘贴对应 .st
  4) 转换 → 全部转换
`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    usage();
    return;
  }

  // check/build-xml 需要把第一个参数从 _ 中移除
  const rest = args._.slice(1);
  const cmdArgs: Args = { ...args, _: rest };

  let code = 0;
  switch (cmd) {
    case 'check':
      code = await cmdCheck(cmdArgs);
      break;
    case 'build-text':
      code = await cmdBuildText(cmdArgs);
      break;
    case 'build-xml':
      code = await cmdBuildXml(cmdArgs);
      break;
    case 'gen':
      code = await cmdGen(cmdArgs);
      break;
    case 'sim':
      code = await cmdSim(cmdArgs);
      break;
    case 'deliver':
      code = await cmdDeliver(cmdArgs);
      break;
    case 'eval':
      code = await cmdEval(cmdArgs);
      break;
    case 'case':
      code = await cmdCase(cmdArgs);
      break;
    case 'ai':
      code = await cmdAi(cmdArgs);
      break;
    case 'mcp':
      code = await cmdMcp();
      break;
    case 'generate':
      code = await cmdGenerate(cmdArgs);
      break;
    case 'prompt':
      cmdPrompt(cmdArgs);
      break;
    case 'style':
      code = await cmdStyle(cmdArgs);
      break;
    default:
      console.error(`未知子命令: ${cmd}\n`);
      usage();
      code = 2;
  }

  process.exitCode = code;
}

main().catch((e) => {
  console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
