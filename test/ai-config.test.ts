/**
 * AI 模型配置：文件/环境优先级、密钥掩码、双协议调用、CLI setup。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  configFromProvider,
  materializeAIConfig,
  maskApiKey,
  resolveAIConfig,
  saveAIConfig,
} from '../src/ai/config.ts';
import { callLLM, pingLLM, type LLMConfig } from '../src/ai/client.ts';

const ENV_KEYS = [
  'AI_ST_GXWORKS3_PROVIDER',
  'AI_ST_GXWORKS3_PROTOCOL',
  'AI_ST_GXWORKS3_BASE_URL',
  'AI_ST_GXWORKS3_API_KEY',
  'AI_ST_GXWORKS3_MODEL',
  'AI_ST_GXWORKS3_CONFIG',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'OPENAI_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'DEEPSEEK_API_KEY',
  'APPDATA',
  'XDG_CONFIG_HOME',
];

async function withCleanEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('AI 配置：显式配置文件可加载，key 不打印', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-ai-cfg-'));
  try {
    const path = join(dir, 'config.json');
    await saveAIConfig(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-test-12345678' },
      { path },
    );
    await withCleanEnv(
      { AI_ST_GXWORKS3_CONFIG: path, APPDATA: join(dir, 'appdata'), XDG_CONFIG_HOME: join(dir, 'xdg') },
      async () => {
        const r = await resolveAIConfig(dir);
        assert.equal(r.source, 'explicit');
        assert.equal(r.config?.provider, 'deepseek');
        assert.equal(r.config?.protocol, 'openai');
        assert.equal(r.config?.apiKey, 'sk-test-12345678');
        assert.equal(maskApiKey(r.config?.apiKey), 'sk-t…5678');
        assert.ok(!maskApiKey(r.config?.apiKey).includes('1234'));
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AI 配置：项目配置优先于用户配置；环境变量覆盖文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-ai-prio-'));
  try {
    await saveAIConfig(
      { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'file-key' },
      { scope: 'project', cwd: dir },
    );
    await withCleanEnv(
      { APPDATA: join(dir, 'appdata'), XDG_CONFIG_HOME: join(dir, 'xdg') },
      async () => {
        const r = await resolveAIConfig(dir);
        assert.equal(r.source, 'project');
        assert.equal(r.config?.apiKey, 'file-key');
      },
    );
    await withCleanEnv(
      {
        APPDATA: join(dir, 'appdata'),
        XDG_CONFIG_HOME: join(dir, 'xdg'),
        AI_ST_GXWORKS3_PROVIDER: 'openai',
        AI_ST_GXWORKS3_BASE_URL: 'https://env.example/v1',
        AI_ST_GXWORKS3_MODEL: 'env-model',
        AI_ST_GXWORKS3_API_KEY: 'env-key',
      },
      async () => {
        const r = await resolveAIConfig(dir);
        assert.equal(r.source, 'env');
        assert.equal(r.config?.model, 'env-model');
        assert.equal(r.config?.apiKey, 'env-key');
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AI 配置：没有配置时给出可操作错误', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-ai-missing-'));
  try {
    await withCleanEnv(
      { APPDATA: join(dir, 'appdata'), XDG_CONFIG_HOME: join(dir, 'xdg') },
      async () => {
        const r = await resolveAIConfig(dir);
        assert.equal(r.config, null);
        assert.ok(r.missing.includes('apiKey'));
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AI 配置：provider 预设、本地模型免 key', () => {
  const deepseek = materializeAIConfig(configFromProvider('deepseek', { apiKey: 'k' }));
  assert.equal(deepseek.protocol, 'openai');
  assert.equal(deepseek.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(deepseek.model, 'deepseek-chat');

  const anthropic = materializeAIConfig(configFromProvider('anthropic', { apiKey: 'k' }));
  assert.equal(anthropic.protocol, 'anthropic');
  assert.equal(anthropic.baseUrl, 'https://api.anthropic.com');

  const ollama = materializeAIConfig(configFromProvider('ollama'));
  assert.equal(ollama.apiKey, '');
  assert.match(ollama.baseUrl, /127\.0\.0\.1/);

  assert.throws(() => materializeAIConfig(configFromProvider('custom', { apiKey: 'k' })), /缺少/);
});

test('LLM 双协议：Anthropic 与 OpenAI 请求/响应格式正确', async () => {
  const original = globalThis.fetch;
  try {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const isAnthropic = String(url).includes('/messages');
      return new Response(
        JSON.stringify(
          isAnthropic
            ? { content: [{ type: 'text', text: 'OK' }] }
            : { choices: [{ message: { content: 'OK' } }] },
        ),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const anthropic: LLMConfig = {
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'a-key',
      model: 'claude',
    };
    assert.equal(await callLLM(anthropic, 'sys', 'user'), 'OK');
    assert.equal(calls[0]!.url, 'https://api.anthropic.com/v1/messages');
    assert.equal((calls[0]!.init.headers as Record<string, string>)['x-api-key'], 'a-key');
    const ab = JSON.parse(String(calls[0]!.init.body)) as { system: string; messages: unknown[] };
    assert.equal(ab.system, 'sys');
    assert.equal(ab.messages.length, 1);

    const openai: LLMConfig = {
      protocol: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'o-key',
      model: 'deepseek-chat',
    };
    assert.equal(await callLLM(openai, 'sys', 'user'), 'OK');
    assert.equal(calls[1]!.url, 'https://api.deepseek.com/v1/chat/completions');
    assert.equal((calls[1]!.init.headers as Record<string, string>).authorization, 'Bearer o-key');
    const ob = JSON.parse(String(calls[1]!.init.body)) as { messages: Array<{ role: string }> };
    assert.deepEqual(ob.messages.map((m) => m.role), ['system', 'user']);

    const ping = await pingLLM(openai);
    assert.equal(ping.reply, 'OK');
    assert.ok(ping.latencyMs >= 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('AI CLI：setup 可写配置且不触网（--no-test）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-ai-cli-'));
  try {
    const path = join(dir, 'config.json');
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !ENV_KEYS.includes(k)),
    ) as NodeJS.ProcessEnv;
    env.APPDATA = join(dir, 'appdata');
    env.XDG_CONFIG_HOME = join(dir, 'xdg');
    const r = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', 'src/cli.ts', 'ai', 'setup', '--provider', 'ollama', '--out', path, '--no-test'],
      { cwd: resolve('.'), env, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const saved = JSON.parse(await readFile(path, 'utf8')) as { provider: string; baseUrl: string; model: string };
    assert.equal(saved.provider, 'ollama');
    assert.match(saved.baseUrl, /127\.0\.0\.1/);
    assert.equal(saved.model, 'qwen2.5-coder:7b');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AI CLI：--api-key-stdin 从标准输入接收 key（GUI 用）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aist-ai-stdin-'));
  try {
    const path = join(dir, 'config.json');
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !ENV_KEYS.includes(k)),
    ) as NodeJS.ProcessEnv;
    env.APPDATA = join(dir, 'appdata');
    env.XDG_CONFIG_HOME = join(dir, 'xdg');
    const r = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', 'src/cli.ts', 'ai', 'setup', '--provider', 'deepseek', '--out', path, '--api-key-stdin', '--no-test'],
      { cwd: resolve('.'), env, encoding: 'utf8', input: 'sk-stdin-test\n' },
    );
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const saved = JSON.parse(await readFile(path, 'utf8')) as { apiKey?: string };
    assert.equal(saved.apiKey, 'sk-stdin-test');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
