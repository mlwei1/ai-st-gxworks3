/**
 * LLM 客户端 —— 支持 Anthropic Messages 与 OpenAI 兼容接口。
 *
 * 配置由 `src/ai/config.ts` 统一解析：
 *   ai setup 写本地配置 > 项目配置 > 用户配置；环境变量可临时覆盖。
 * 模型调用本身保持零依赖（Node 原生 fetch）。
 */

import { buildSystemPrompt, buildUserPrompt } from './prompt.ts';
import { styleToPromptSection } from '../style/prompt.ts';
import type { StyleProfile } from '../style/index.ts';
import { requireAIConfig, type LLMConfig } from './config.ts';

export type { LLMConfig } from './config.ts';

export interface GenerateOptions {
  /** 控制需求描述。 */
  requirement: string;
  /** IO 分配表。 */
  ioTable?: string;
  /** 已有变量清单。 */
  existingVariables?: string;
  /** 目标 CPU 系列。 */
  target?: 'FX5U' | 'iQ-R';
  /** 编程习惯档案（注入 system prompt，让 AI 遵守用户/公司习惯）。 */
  style?: StyleProfile;
  /** 最大尝试次数（含首次）。 */
  maxAttempts?: number;
}

/** 从统一配置读取；失败时给出 ai setup 指引。 */
export async function loadLLMConfig(): Promise<LLMConfig> {
  return requireAIConfig();
}

function endpoint(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  return /\/v1$/.test(base) ? `${base}${path}` : `${base}/v1${path}`;
}

/** 调用 LLM，返回文本；支持 Anthropic Messages 与 OpenAI Chat Completions。 */
export async function callLLM(
  config: LLMConfig,
  system: string,
  user: string,
  options: { maxTokens?: number } = {},
): Promise<string> {
  const anthropic = config.protocol === 'anthropic';
  const url = anthropic ? endpoint(config.baseUrl, '/messages') : endpoint(config.baseUrl, '/chat/completions');
  const maxTokens = options.maxTokens ?? config.maxTokens ?? 16000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 600000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: anthropic
        ? {
            'x-api-key': config.apiKey,
            'anthropic-version': '2023-06-01',
            'content-type': 'application/json',
          }
        : {
            ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
            'content-type': 'application/json',
          },
      body: JSON.stringify(
        anthropic
          ? {
              model: config.model,
              max_tokens: maxTokens,
              temperature: config.temperature ?? 0.2,
              system,
              messages: [{ role: 'user', content: user }],
            }
          : {
              model: config.model,
              max_tokens: maxTokens,
              temperature: config.temperature ?? 0.2,
              messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
              ],
            },
      ),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      // 5xx 与 429 属于服务端/限流问题，重试有意义；4xx 是请求本身的问题
      const retryable = res.status >= 500 || res.status === 429;
      const err = new Error(
        `LLM 请求失败 HTTP ${res.status}${retryable ? '（可重试）' : ''}: ${body.slice(0, 500)}`,
      );
      (err as Error & { retryable?: boolean }).retryable = retryable;
      throw err;
    }

    const data = (await res.json()) as {
      content?: { type: string; text?: string }[];
      choices?: { message?: { content?: string } }[];
    };
    const text = anthropic
      ? (data.content ?? [])
          .filter((c) => c.type === 'text')
          .map((c) => c.text ?? '')
          .join('')
          .trim()
      : (data.choices?.[0]?.message?.content ?? '').trim();
    if (!text) throw new Error('LLM 返回内容为空');
    return text;
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error('LLM 请求超时');
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 连通性测试：发一条极短请求，返回耗时与回复。 */
export async function pingLLM(config: LLMConfig): Promise<{ latencyMs: number; reply: string }> {
  const start = Date.now();
  const reply = await callLLM(config, 'You are a connectivity test.', 'Reply with exactly: OK', {
    maxTokens: 8,
  });
  return { latencyMs: Date.now() - start, reply };
}

/** 从可能带 markdown 包裹的文本中提取 JSON。 */
export function extractJson(text: string): string {
  let t = text.trim();
  // 去掉 ```json ... ``` 包裹
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1].trim();
  // 找到第一个 { 到最后一个 }
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`LLM 输出中找不到 JSON 对象：${t.slice(0, 300)}`);
  }
  return t.slice(start, end + 1);
}

/**
 * 生成 ST 代码，并返回解析后的结构。
 *
 * 内置重试：若模型输出无法解析为 JSON，会带着错误信息重试，
 * 让模型自我修正（这是结构化生成最有效的重试策略）。
 */
export async function generateST(
  options: GenerateOptions,
  config?: LLMConfig,
): Promise<{ json: unknown; raw: string; attempts: number }> {
  const llmConfig = config ?? (await loadLLMConfig());
  const maxAttempts = options.maxAttempts ?? 3;
  const styleSection = options.style ? styleToPromptSection(options.style) : '';
  const system = buildSystemPrompt(options.target ?? 'FX5U', styleSection || undefined);
  let user = buildUserPrompt(options.requirement, {
    ioTable: options.ioTable,
    existingVariables: options.existingVariables,
    target: options.target ?? 'FX5U',
  });

  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let raw: string;
    try {
      raw = await callLLM(llmConfig, system, user);
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      const retryable =
        (e as Error & { retryable?: boolean })?.retryable === true ||
        lastError.message.includes('超时') ||
        lastError.message.includes('fetch failed');
      if (attempt >= maxAttempts || !retryable) break;
      const backoff = attempt * 2000;
      console.error(`  ▲ 第 ${attempt} 次调用失败（${lastError.message}），${backoff / 1000}s 后重试`);
      await new Promise((r) => setTimeout(r, backoff));
      continue;
    }

    try {
      const json = JSON.parse(extractJson(raw));
      return { json, raw, attempts: attempt };
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      // 把错误反馈给模型，让它修正格式
      user = `${user}\n\n【重要】上一次输出无法被解析为 JSON：${lastError.message}\n请只输出合法 JSON，不要任何其他内容。`;
    }
  }

  throw new Error(
    `AI 生成失败（已尝试 ${maxAttempts} 次）：${lastError?.message ?? '未知错误'}`,
  );
}
