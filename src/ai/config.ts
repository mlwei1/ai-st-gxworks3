/**
 * AI 模型配置：让最终用户不用改代码/记环境变量，也能接上模型。
 *
 * 优先级（高 → 低）：
 *   1. 环境变量（CI/临时覆盖）
 *   2. 项目配置 <cwd>/.ai-st-gxworks3/config.json
 *   3. 项目兼容路径 <cwd>/config/ai.json
 *   4. 用户配置（Windows: %APPDATA%\ai-st-gxworks3\config.json；
 *      macOS/Linux: $XDG_CONFIG_HOME/ai-st-gxworks3/config.json 或 ~/.config/...）
 *
 * 安全：配置文件只在本机；写入后尝试 chmod 600；CLI 只显示掩码，不打印 key。
 */

import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export type LLMProtocol = 'anthropic' | 'openai';

export interface LLMConfig {
  protocol: LLMProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  /** 预设名（deepseek/openai/…），仅用于展示。 */
  provider?: string;
}

export interface AIConfigFile {
  schemaVersion?: number;
  provider?: string;
  protocol?: LLMProtocol;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface ProviderPreset {
  name: string;
  protocol: LLMProtocol;
  baseUrl: string;
  model: string;
  /** 推荐的环境变量名；setup --api-key-env 可引用。 */
  keyEnv?: string;
  /** 本地模型可不需要 key。 */
  allowNoKey?: boolean;
  note?: string;
}

export const PROVIDER_PRESETS: Record<string, ProviderPreset> = {
  anthropic: {
    name: 'anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    keyEnv: 'ANTHROPIC_API_KEY',
    note: 'Anthropic 官方 Messages API',
  },
  openai: {
    name: 'openai',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
    keyEnv: 'OPENAI_API_KEY',
    note: 'OpenAI 官方 / OpenAI 兼容接口',
  },
  deepseek: {
    name: 'deepseek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    keyEnv: 'DEEPSEEK_API_KEY',
    note: 'DeepSeek 官方 OpenAI 兼容接口',
  },
  qwen: {
    name: 'qwen',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    keyEnv: 'DASHSCOPE_API_KEY',
    note: '阿里云百炼 DashScope OpenAI 兼容接口',
  },
  moonshot: {
    name: 'moonshot',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    keyEnv: 'MOONSHOT_API_KEY',
    note: 'Moonshot / Kimi OpenAI 兼容接口',
  },
  ollama: {
    name: 'ollama',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5-coder:7b',
    allowNoKey: true,
    note: '本地 Ollama（不需要 key）',
  },
  custom: {
    name: 'custom',
    protocol: 'openai',
    baseUrl: '',
    model: '',
    note: '自定义 OpenAI 兼容端点',
  },
};

export interface AIConfigResolution {
  config: LLMConfig | null;
  source: 'env' | 'project' | 'project-legacy' | 'user' | 'explicit' | 'none';
  path?: string;
  provider: string;
  /** 缺什么（用于错误提示）。 */
  missing: string[];
  /** 解析错误（配置文件损坏等）。 */
  error?: string;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function isLocalUrl(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(url);
}

export function userConfigPath(): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(appData, 'ai-st-gxworks3', 'config.json');
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(xdg, 'ai-st-gxworks3', 'config.json');
}

export function projectConfigPath(cwd = process.cwd()): string {
  return join(cwd, '.ai-st-gxworks3', 'config.json');
}

export function projectLegacyConfigPath(cwd = process.cwd()): string {
  return join(cwd, 'config', 'ai.json');
}

export interface AIConfigPaths {
  user: string;
  project: string;
  projectLegacy: string;
  explicit?: string;
}

export function aiConfigPaths(cwd = process.cwd()): AIConfigPaths {
  const explicit = process.env.AI_ST_GXWORKS3_CONFIG?.trim();
  return {
    user: userConfigPath(),
    project: projectConfigPath(cwd),
    projectLegacy: projectLegacyConfigPath(cwd),
    ...(explicit ? { explicit: resolve(explicit) } : {}),
  };
}

export function maskApiKey(key: string | undefined): string {
  if (!key) return '（未设置）';
  if (key.length <= 8) return '***';
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

async function readConfigFile(path: string): Promise<AIConfigFile | null> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('配置文件必须是 JSON 对象');
    }
    return parsed as AIConfigFile;
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') return null;
    throw new Error(`读取 AI 配置失败 ${path}: ${err.message}`);
  }
}

function inferEnvProvider(): string | undefined {
  if (process.env.AI_ST_GXWORKS3_PROVIDER) return process.env.AI_ST_GXWORKS3_PROVIDER;
  if (process.env.ANTHROPIC_BASE_URL || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_API_KEY) {
    return 'anthropic';
  }
  if (process.env.OPENAI_BASE_URL || process.env.OPENAI_API_KEY) return 'openai';
  return undefined;
}

function envOverrides(): AIConfigFile | null {
  const provider = inferEnvProvider();
  const preset = provider ? PROVIDER_PRESETS[provider.toLowerCase()] : undefined;
  const protocol =
    (process.env.AI_ST_GXWORKS3_PROTOCOL as LLMProtocol | undefined) ?? preset?.protocol;
  const baseUrl = process.env.AI_ST_GXWORKS3_BASE_URL ?? process.env.ANTHROPIC_BASE_URL ?? process.env.OPENAI_BASE_URL;
  const apiKey =
    process.env.AI_ST_GXWORKS3_API_KEY ??
    process.env.ANTHROPIC_AUTH_TOKEN ??
    process.env.ANTHROPIC_API_KEY ??
    process.env.OPENAI_API_KEY;
  const model = process.env.AI_ST_GXWORKS3_MODEL ?? process.env.ANTHROPIC_MODEL ?? process.env.OPENAI_MODEL;
  const maxTokens = asNumber(Number(process.env.AI_ST_GXWORKS3_MAX_TOKENS));
  const temperature = asNumber(Number(process.env.AI_ST_GXWORKS3_TEMPERATURE));
  const timeoutMs = asNumber(Number(process.env.AI_ST_GXWORKS3_TIMEOUT_MS));
  if (!provider && !protocol && !baseUrl && !apiKey && !model && maxTokens === undefined && temperature === undefined && timeoutMs === undefined) {
    return null;
  }
  return {
    ...(provider ? { provider } : {}),
    ...(protocol ? { protocol } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(model ? { model } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

function mergeConfig(file: AIConfigFile): AIConfigResolution {
  const providerName = (file.provider ?? (file.protocol === 'anthropic' ? 'anthropic' : 'openai')).toLowerCase();
  const preset = PROVIDER_PRESETS[providerName] ?? (file.protocol ? undefined : PROVIDER_PRESETS.custom);
  const protocol = (file.protocol ?? preset?.protocol ?? 'openai') as LLMProtocol;
  const baseUrl = stripTrailingSlash(file.baseUrl ?? preset?.baseUrl ?? '');
  const model = file.model ?? preset?.model ?? '';
  const keyEnv = file.apiKeyEnv?.trim();
  const apiKey = (file.apiKey ?? (keyEnv ? process.env[keyEnv] : '') ?? '').trim();
  const missing: string[] = [];
  if (!baseUrl) missing.push('baseUrl');
  if (!model) missing.push('model');
  const allowNoKey = preset?.allowNoKey === true || isLocalUrl(baseUrl);
  if (!apiKey && !allowNoKey) missing.push('apiKey');
  if (missing.length > 0) {
    return { config: null, source: 'none', provider: providerName, missing };
  }
  return {
    config: {
      protocol,
      baseUrl,
      apiKey,
      model,
      maxTokens: file.maxTokens ?? 16000,
      temperature: file.temperature ?? 0.2,
      timeoutMs: file.timeoutMs ?? 600000,
      provider: providerName,
    },
    source: 'none',
    provider: providerName,
    missing: [],
  };
}

/** 把一份配置对象物化为 LLMConfig（不读盘、不读环境，apiKeyEnv 除外）。 */
export function materializeAIConfig(file: AIConfigFile): LLMConfig {
  const merged = mergeConfig(file);
  if (!merged.config) {
    throw new Error(`AI 配置不完整，缺少：${merged.missing.join('、')}`);
  }
  return merged.config;
}

/** 解析当前可用配置；不抛异常，便于 `ai status` 展示缺失项。 */
export async function resolveAIConfig(cwd = process.cwd()): Promise<AIConfigResolution> {
  const paths = aiConfigPaths(cwd);
  const candidates: Array<{ scope: AIConfigResolution['source']; path: string }> = [];
  if (paths.explicit) candidates.push({ scope: 'explicit', path: paths.explicit });
  candidates.push({ scope: 'project', path: paths.project });
  candidates.push({ scope: 'project-legacy', path: paths.projectLegacy });
  candidates.push({ scope: 'user', path: paths.user });

  let file: AIConfigFile | null = null;
  let fileSource: AIConfigResolution['source'] = 'none';
  let filePath: string | undefined;
  for (const candidate of candidates) {
    try {
      const loaded = await readConfigFile(candidate.path);
      if (!loaded) continue;
      file = loaded;
      fileSource = candidate.scope;
      filePath = candidate.path;
      break;
    } catch (e) {
      return {
        config: null,
        source: candidate.scope,
        path: candidate.path,
        provider: 'unknown',
        missing: [],
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  // 环境变量按字段覆盖文件配置；只设一个变量（如只换模型）不会让整个配置失效。
  const env = envOverrides();
  if (file && env) {
    const merged = mergeConfig({ ...file, ...env });
    return { ...merged, source: 'env', ...(filePath ? { path: filePath } : {}) };
  }
  if (env) {
    const merged = mergeConfig(env);
    return { ...merged, source: 'env' };
  }
  if (file) {
    const merged = mergeConfig(file);
    return { ...merged, source: fileSource, ...(filePath ? { path: filePath } : {}) };
  }

  return {
    config: null,
    source: 'none',
    provider: inferEnvProvider() ?? 'anthropic',
    missing: ['apiKey'],
  };
}

/** 给最终用户的可操作错误。 */
export function formatMissingConfig(resolution: AIConfigResolution): string {
  if (resolution.error) return `${resolution.error}\n请修复配置文件，或运行 ai setup 重新生成。`;
  const setup =
    '请运行：\n' +
    '  node --experimental-strip-types --no-warnings src/cli.ts ai setup --provider deepseek --api-key <你的key>\n' +
    '也可以设置 AI_ST_GXWORKS3_API_KEY（以及 AI_ST_GXWORKS3_BASE_URL / AI_ST_GXWORKS3_MODEL）。';
  const missing = resolution.missing.length > 0 ? `缺少：${resolution.missing.join('、')}。\n` : '';
  return `未配置 AI 模型。\n${missing}${setup}`;
}

/** 必须成功，否则抛出带 setup 指引的错误。 */
export async function requireAIConfig(cwd = process.cwd()): Promise<LLMConfig> {
  const resolution = await resolveAIConfig(cwd);
  if (!resolution.config) throw new Error(formatMissingConfig(resolution));
  return resolution.config;
}

/** 写配置。默认写用户目录；project=true 写项目 `.ai-st-gxworks3/config.json`。 */
export async function saveAIConfig(
  file: AIConfigFile,
  options: { scope?: 'user' | 'project'; path?: string; cwd?: string } = {},
): Promise<string> {
  const path =
    options.path ??
    (options.scope === 'project'
      ? projectConfigPath(options.cwd)
      : userConfigPath());
  await mkdir(dirname(path), { recursive: true });
  const payload: AIConfigFile = { schemaVersion: 1, ...file };
  await writeFile(path, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  try {
    await chmod(path, 0o600);
  } catch {
    // Windows 上 chmod 可能无效；不要因此阻断配置
  }
  return path;
}

export async function deleteAIConfig(path: string): Promise<boolean> {
  try {
    await unlink(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

/** 根据 provider 名生成一份可保存的配置（不写盘）。 */
export function configFromProvider(
  providerName: string,
  overrides: Partial<AIConfigFile> & { apiKey?: string } = {},
): AIConfigFile {
  const name = providerName.toLowerCase();
  const preset = PROVIDER_PRESETS[name];
  if (!preset) {
    throw new Error(`未知 provider '${providerName}'；可用：${Object.keys(PROVIDER_PRESETS).join(', ')}`);
  }
  return {
    schemaVersion: 1,
    provider: name,
    protocol: preset.protocol,
    baseUrl: overrides.baseUrl ?? preset.baseUrl,
    model: overrides.model ?? preset.model,
    ...(overrides.apiKey ? { apiKey: overrides.apiKey } : {}),
    ...(overrides.apiKeyEnv ? { apiKeyEnv: overrides.apiKeyEnv } : {}),
    ...(overrides.maxTokens !== undefined ? { maxTokens: overrides.maxTokens } : {}),
    ...(overrides.temperature !== undefined ? { temperature: overrides.temperature } : {}),
    ...(overrides.timeoutMs !== undefined ? { timeoutMs: overrides.timeoutMs } : {}),
  };
}
