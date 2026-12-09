# AI 模型配置（API Key / 端点 / 模型）

> 模板生成（`gen`）不需要 AI，也不需要 API Key。
> 只有 `generate`、`gen --llm`、MCP 的 LLM 兜底才需要配置模型。
>
> 下文用 `ai` 代指：
> `node --experimental-strip-types --no-warnings src/cli.ts ai`；
> `npm link` 后也可以直接 `ai-st-gxworks3 ai ...`。

## 1. 最快路径

```bash
# DeepSeek（推荐国内用户）
node --experimental-strip-types --no-warnings src/cli.ts ai setup \
  --provider deepseek --api-key sk-你的key

# 测试连通性
node --experimental-strip-types --no-warnings src/cli.ts ai test
```

`ai setup` 默认写入**用户配置**：

- Windows：`%APPDATA%\ai-st-gxworks3\config.json`
- macOS/Linux：`$XDG_CONFIG_HOME/ai-st-gxworks3/config.json` 或 `~/.config/ai-st-gxworks3/config.json`

写入后 `generate` / `gen --llm` 自动读取，无需再设环境变量。

## 2. 支持的 provider

| provider | 协议 | 默认端点 | 默认模型 |
|---|---|---|---|
| `deepseek` | OpenAI 兼容 | `https://api.deepseek.com/v1` | `deepseek-chat` |
| `qwen` | OpenAI 兼容 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| `moonshot` | OpenAI 兼容 | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| `openai` | OpenAI | `https://api.openai.com/v1` | `gpt-4.1` |
| `anthropic` | Anthropic Messages | `https://api.anthropic.com` | `claude-sonnet-4-20250514` |
| `ollama` | OpenAI 兼容 | `http://127.0.0.1:11434/v1` | `qwen2.5-coder:7b` |
| `custom` | OpenAI 兼容 | 必须 `--base-url` | 必须 `--model` |

示例：

```bash
# 阿里云百炼 / Qwen
ai setup --provider qwen --api-key sk-xxx

# OpenAI
ai setup --provider openai --api-key sk-xxx

# Anthropic
ai setup --provider anthropic --api-key sk-ant-xxx

# 本地 Ollama（不需要 key）
ai setup --provider ollama

# 自定义 OpenAI 兼容端点
ai setup --provider custom \
  --base-url http://192.168.1.10:8000/v1 \
  --model qwen2.5-coder-32b
```

## 3. 不把 key 写进配置文件

推荐只保存环境变量名：

```bash
# 只保存 DEEPSEEK_API_KEY 这个变量名，不保存 key 本身
ai setup --provider deepseek --api-key-env DEEPSEEK_API_KEY

# 运行前设置
export DEEPSEEK_API_KEY=sk-xxx
ai test
```

Windows PowerShell：

```powershell
$env:DEEPSEEK_API_KEY = "sk-xxx"
ai test
```

## 4. 配置位置与优先级

优先级（高 → 低）：

1. **环境变量**（只覆盖设置了的字段）
   - `AI_ST_GXWORKS3_PROVIDER`
   - `AI_ST_GXWORKS3_PROTOCOL`（`anthropic` / `openai`）
   - `AI_ST_GXWORKS3_BASE_URL`
   - `AI_ST_GXWORKS3_API_KEY`
   - `AI_ST_GXWORKS3_MODEL`
   - `AI_ST_GXWORKS3_MAX_TOKENS`
   - `AI_ST_GXWORKS3_TEMPERATURE`
   - `AI_ST_GXWORKS3_TIMEOUT_MS`
2. **项目配置** `<项目>/.ai-st-gxworks3/config.json`（`ai setup --project`）
3. **兼容项目配置** `<项目>/config/ai.json`
4. **用户配置**（默认 `ai setup` 写入的位置）

临时覆盖示例：

```bash
# 只换模型，key/baseUrl 仍用配置文件
AI_ST_GXWORKS3_MODEL=deepseek-reasoner ai test
```

## 5. 配置文件格式

```json
{
  "schemaVersion": 1,
  "provider": "deepseek",
  "protocol": "openai",
  "baseUrl": "https://api.deepseek.com/v1",
  "model": "deepseek-chat",
  "apiKey": "sk-...",
  "maxTokens": 16000,
  "temperature": 0.2,
  "timeoutMs": 600000
}
```

也可以不写 `apiKey`，写：

```json
{ "apiKeyEnv": "DEEPSEEK_API_KEY" }
```

## 6. 常用命令

```bash
ai status     # 显示来源、端点、模型、key 掩码
ai test       # 发一条最短请求验证连通
ai path       # 显示所有配置路径
ai clear --yes # 删除用户/项目配置（--project 只删项目配置）
```

## 7. 安全

- 配置文件默认尝试 `chmod 600`；Windows 上权限模型不同，请自行确认目录权限。
- `.gitignore` 已忽略：
  - `.ai-st-gxworks3/`
  - `config/ai.json`
  - `.env`
- `ai status` 只显示掩码（如 `sk-a…cd12`），不会打印完整 key。
- 不建议把 `--api-key` 写在公共脚本/CI 日志里；优先用 `--api-key-env` 或环境变量。
- 代码和 key 都留在本机；本工具不上传项目代码。

## 8. 常见问题

| 现象 | 处理 |
|---|---|
| `401 / invalid api key` | 重新 `ai setup`，确认 key 与 provider 匹配 |
| `404` | 检查 `--base-url` 是否已包含 `/v1`；工具会自动补 |
| `model not found` | 用 `--model` 指定该账号实际可用的模型 |
| 连接超时 | 检查网络/代理；提高 `AI_ST_GXWORKS3_TIMEOUT_MS` |
| 公司网络禁止外网 | 用 `ollama` 或 `custom` 指向内网 OpenAI 兼容服务 |
| 想恢复环境变量方式 | `ai clear --yes`，再设置 `ANTHROPIC_*` / `OPENAI_*` |

## 9. 环境变量兼容

旧配置仍可用：

```bash
ANTHROPIC_BASE_URL=https://api.anthropic.com
ANTHROPIC_AUTH_TOKEN=sk-ant-xxx
ANTHROPIC_MODEL=claude-sonnet-4-20250514
```

也支持：

```bash
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_API_KEY=sk-xxx
OPENAI_MODEL=deepseek-chat
```

环境变量优先级高于配置文件；只设置其中一个字段时，其余字段仍从配置文件读取。
