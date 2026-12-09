# CHANGELOG

## 0.8.7（2026-11-15）——IO 表改成表格 + CSV 模板

### 变更

- GUI「IO 表」页从纯文本框改为 `DataGridView` 表格：
  - 列：地址 / 名称 / 类型 / 说明，可直接逐行编辑、增加、删除；
  - 「下载模板」导出 `io_table_template.csv`，用 Excel/WPS 编辑后再「导入文件」；
  - 「保存 CSV」导出当前表；「加载示例」恢复示例；「清空」清空。
- 新增 `examples/io_table_template.csv`（UTF-8 BOM，Excel 可直接打开）。
- AI 生成时把当前表格转成 CSV，写入 `out/io_table.csv` 后传给模型。
- 文档更新：`docs/IO表输入.md`、安装指南、README。

### 验证

- 测试 333/333 通过；
- GUI 在 release 包中启动正常，IO 表页可显示/编辑示例行；
- CSV 模板可下载并再次导入。

## 0.8.6（2026-11-15）——只交付 XML + 用户 IO 表

### 变更

- `gen` / `generate` 默认**不再写 .st**，只交付 GX Works3 可导入的 IEC 61131-10 XML + 标签 CSV；
  需要调试时显式加 `--keep-st`。
- `generate` 的 `-o` 直接指向 `.xml`（默认 `out/ai_generated.xml`），内部用临时 ST 构建 XML。
- GUI「AI 生成」输出改为 XML；模板生成也默认只给 XML。
- GUI 新增「IO 表」页：
  - 默认加载 `examples/io_table.txt` 示例；
  - 支持编辑、从 TXT/CSV 导入、保存到文件；
  - AI 生成时可勾选“使用 IO 表”，内容写入 `out/io_table.txt` 后传给模型。
- `examples/io_table.txt` 改为用户可直接修改的 IO 示例（X/Y/D/M、类型、说明）。
- 新增 `docs/IO表输入.md`：格式、地址规则、类型、常见错误。

### 验证

- 测试 333/333 通过（新增 `gen` 默认 XML-only / `--keep-st` 回归、IO 示例检查）；
- 用本地假模型实测 `generate`：只产出 `ai_demo.xml` + 标签 CSV，无 `.st`；
- `gen` 默认输出目录无 `.st`，`--keep-st` 才出现 `.st`。

## 0.8.5（2026-11-15）——Windows 一键安装 / 发布包

### 新增

- `install.cmd` + `scripts/install-windows.ps1`：
  - 优先使用系统 Node.js 22.6+；
  - 否则下载便携版 Node 到 `runtime/node`；
  - 支持 `-Offline` / `-NodeZip`，适配内网机器；
  - 创建桌面与开始菜单快捷方式；
  - 安装后自动跑一次 CLI 冒烟测试。
- `AI-ST-GXWorks3.exe` 图形界面（C# WinForms）：AI 配置 / 模板生成 / AI 生成 / 检查 / 案例 / 评测 / 日志；
  - 界面重做：左侧导航 + 卡片式布局 + 深色日志区 + 最大化启动；1280×800 下不裁切。
  `launcher.cmd` 作为命令行入口；
  - GUI 通过 `ai setup --api-key-stdin` 传 key，不出现在命令行参数/日志。
  以及 `ai-setup.cmd` / `ai-test.cmd` / `ai-status.cmd`。
- `scripts/build-release.ps1`：生成不含 key/客户案例/out 的 Windows 发布 zip；
  - 自动用 .NET Framework csc 编译 `AI-ST-GXWorks3.exe`（WinForms 图形界面）；
  - 可选 `-WithPortableNode` 打包便携 Node；
  - 使用 .NET ZipArchive + UTF-8 文件名，避免 PowerShell 5.1 中文文件名乱码。
- `docs/安装与首次使用.md`：在线/离线安装、首次生成、GX 导入、常见问题。
- 发布包排除 `docs/RAG`、`docs/evidence`、`out`、`cases`、`runtime`、本地配置。
- CI 新增 Windows job（安装器冒烟 + 发布包构建）；`v*` tag 自动创建 GitHub Release。

### 验证

- 测试 331/331 通过（新增 `test/package.test.ts` 2 个、`ai setup --api-key-stdin` 1 个用例）；
- Windows 10 + PowerShell 5.1 实测：`install.cmd` 使用系统 Node、CLI 冒烟通过；
- `build-release.ps1` 生成 `release/ai-st-gxworks3-0.8.5-win.zip`（约 1.3 MB，164 个条目）。

## 0.8.4（2026-11-15）——最终用户 AI 模型配置

### 新增

- `ai` CLI：`setup / status / test / path / clear`。
  - provider 预设：anthropic / openai / deepseek / qwen / moonshot / ollama / custom；
  - `--api-key` 写入本地配置；`--api-key-env` 只保存环境变量名；
  - `--project` 写项目配置；默认写用户目录；
  - `ai status` 只显示 key 掩码；`ai test` 发最短请求验证连通；
  - 配置文件尝试 chmod 600，`.ai-st-gxworks3/`、`config/ai.json`、`.env` 已加入 `.gitignore`。
- LLM 客户端支持双协议：Anthropic Messages 与 OpenAI Chat Completions。
  - OpenAI 兼容：OpenAI / DeepSeek / Qwen / Moonshot / Ollama / 自建端点；
  - 环境变量仍兼容 `ANTHROPIC_*` / `OPENAI_*`，且只覆盖设置了的字段。
- `generate` 与 `gen --llm` 自动读取配置；未配置时给出可操作的 `ai setup` 命令。
- `generate` 生成后自动产出 IEC 61131-10 XML（可直接导入 GX Works3），同时保留 ST/标签/粘贴文本。
- `docs/AI模型配置.md`：配置优先级、provider、key 安全、常见问题。

### 验证

- 测试 328/328 通过（新增 `test/ai-config.test.ts` 6 个用例、AI→XML 1 个用例）；
- 覆盖：文件/环境优先级、key 掩码、本地模型免 key、双协议请求格式、CLI setup 不触网。

## 0.8.3（2026-11-15）——用户案例回收与分析

### 新增

- `case analyze <file.st|file.xml|目录>`：回收用户在 GX Works3/真机上的真实程序。
  - IEC 61131-10 XML → ST 还原（GlobalVars、Program/FunctionBlock/Function、Vars、ST 正文）；
  - 静态检查（语法/方言/W011/W012）、代码画像（POU/标签/软元件/FB/定时器/命名前缀）；
  - 有 baseline spec 时执行 L2 急停/输出驱动检查，并提取习惯候选；
  - 真机测试记录 `--field-tests`：pass/fail、expected/actual、evidence 复制与 SHA256；
  - 案例包 `case.json` / `actual.st` / `analysis.json` / `analysis.md` / `style_candidates.*`。
- `case list` / `case show`：本地案例库。
- `docs/用户案例回收与分析.md`：XML/ST 回收通道、field-tests 格式、习惯回注、边界。
- `src/case/xml.ts` + `src/case/index.ts`；测试新增 XML 还原与案例包 6 个用例。

### 明确不做

- 不做仿真：PLC 行为必须在真机上验证；工具只记录测试结果与证据，不生成观测。
- 不解析 `.gx3` 二进制；必须先导出 IEC XML 或 ST 文本。

### 验证

- 测试 321/321 通过；
- 示例：`case analyze <motor.xml> --baseline specs/motor_start_stop.json --field-tests tests.json`
  生成完整案例包，证据路径被复制并改写为 `evidence/...`。

## 0.8.2（2026-11-15）——评测与指标入口（eval）

### 新增

- `eval` 命令：对 spec 批次执行 L0 评测（生成 + 语法/方言 + 语义完整性 + 产物齐全 + 确定性），
  输出 `eval.json` / `eval.md` 和逐 spec 生成产物。
- `--bench`：直接跑 `bench/b_*.json`；`--strict`：任一 warning 也判 L0 失败。
- `--results <json>`：注入 L1 编译、L3 行为用例、MRO 人工计时；按 `spec.name`/文件名匹配。
- L2 静态安全子集：急停未引用、输出未驱动、输出粘死（含定位/通信指令位置参数）自动判定。
- 指标诚实标记：CPR/BPR/MRO 可为 `measured/partial/not-measured`；FTR 只在 L1+L3 齐全时计算，
  缺层写“未测量”，并明确“首轮 L0 不是 FTR”。
- MCP 新增 `spec_eval` 工具（6 个）；Agent 可直接查询 spec 的 L0/L2 与注入后的 L1/L3 指标。
- CI 新增 `eval --bench` 步骤；`npm run eval` 可本地跑基准。
- 文档：`docs/评测与指标.md`（口径、用法、results 格式、当前边界）。

### 验证

- 测试 315/315 通过（新增 `test/eval.test.ts` 4 个、`test/safety.test.ts` 5 个用例）；
- `eval --bench`：8/8 L0、8/8 L2 通过，确定性通过；无 L1/L3 数据时 FTR 显示未测量。

## 0.8.1（2026-11-15）——语义完整性与模板参数契约

### 修复

- `motor_start_stop`：全局故障输入 `bFault`(X2) 与模板局部锁存 `bFault` 撞名，导致生成
  `IF bFault AND NOT bFault` 恒假、X2 从未被读取；局部锁存改名为 `bFaultLatch`。
- 全局标签规划预留程序中已有的局部变量名（`bFault` → `bFault2`），避免设备替换时遮蔽输入。
- 复位按钮 X3 改为可选：spec.io 没有第 4 个 X 时不再凭空引用 X3（消除裸软元件）。
- `specs/motor_start_stop.json`：`faultReset: true` 改为 `"manual"`，移除未实现的自动停止参数/变量；
  停止按钮注释改为常开，并注明常闭接线需外部反相。

### 新增检查

- 方言检查 W011：局部变量与全局标签同名（遮蔽风险）。
- 方言检查 W012：`A AND NOT A` 恒假 / `A OR NOT A` 恒真（含跨括号结构比较，函数调用不误报）。
- 模板参数契约：类型错误/枚举非法为 error，未知参数为 warning；生成前拦截，不再静默按默认值生成。
- 生成后审计：程序正文中未绑定全局标签的软元件（排除 SM/SD 系统继电器）→ warning。
- Bench 回归增加语义断言：8 个基准场景不得出现全局/局部重名、W011/W012、裸软元件。

### 验证

- 测试 306/306 通过（新增 `test/semantic-integrity.test.ts` 8 个用例，Bench 语义断言）。
- 示例 spec 清理：`alarm_interlock`（3 路报警 + 确认/复位）、`tank_level`（去掉未实现的阈值/报警参数）、
  `modbus_read`（补齐 M101/M102 状态标签）；全部 `specs/` 与 `bench/` 生成 0 error / 0 warning。
- `gen specs/motor_start_stop.json` 生成物：X2 正确映射到 `bFault`，锁存变量为 `bFaultLatch`，
  不再出现恒假复位条件与 X3 裸地址。

## 0.8.0（2026-11-15）——编程习惯沉淀闭环

### 新增：风格档案（Style Profile）

- `profiles/*.json`：标签语言、标签名覆盖、命名前缀/精确改名、默认超时、模式名、停止顺序、
  HMI 规划、报警码分配、自检清单；
- 多级合并：个人 → 公司 → 项目；支持逗号列表、目录自动发现（递归 + scope 排序）；
- `style` CLI：`list/show/check/check-spec/merge/diff/init/migrate/candidates/adopt`；
- 从用户修改 ST 提取候选：全局标签改名、局部变量/FB 形参改名、语言推断、命名前缀推断；
- `style adopt` 采纳候选（冲突校验、默认拒绝写盘、`--dry-run` 预览）；
- 档案驱动生成：
  - `labels.names` / `naming.prefixes` / `naming.renames` 实际生效；
  - `defaults.cylinderTimeoutMs` 与 `alarmCodes.mapping` 兜底；
  - `codeStructure.modes` 模式名、`stopSequence.order` 停止顺序；
  - `--hmi-from-style` 显式覆盖 HMI 地址；
- 生成前/后习惯校验 `style check-spec`：HMI/超时/报警码/手动按钮/停止序列安全规则；
- 档案注入 LLM：`generate --style` 与 LLM 兜底的需求/系统提示词；
- 停止序列：`stopSequence: []` 自动生成安全序列（缩回→松夹→全关），支持 `hold-clamp-until-release` /
  `return-home-before-idle` 规则校验；
- HMI 地址表 / 报警表自动导出（`hmi_map.csv` / `alarm_map.csv`，UTF-8 BOM）；
- 演示：`tools/demo-style-loop.ps1`（单用户闭环）、`tools/demo-multi-user-style.ps1`（多级档案）；
- 文档：编程习惯沉淀、风格档案速查表、多用户演示、进度刷新。

### 工业程序（M4）

- 工业步进 v2：六模式、气缸 FB（双/单电控）、5s 卡缸报警冻结、停止序列、手动翻转、急停暂停、HMI 地址；
- 全局标签 + ST 正文标签化（无裸软元件）；中文标签（全局/局部/FB 形参，b/n/t/x 前缀）；
- GX Works3 导入 + 全部转换 Error:0 证据（M4/11～22）；`startButton/stopButton` 修复物理启动/停止未接线，并新增未引用全局标签审计。

### 验证

- 测试 297/297 通过；
- `style` 档案校验、spec 校验、自动停止序列、GX 导入均有测试/证据。

## 0.3.0（历史）——M0–M3

- FX5U ST 方言前端（词法/语法/分析）、Spec→模板→ST+XML、12 个模板、手册 RAG、交付包/MCP/CI；
- 步进程序（`nStep + CASE`）、定位/温控/MODBUS/串口模板、GX 导入 Error:0。

## 0.1.0（历史）

- 项目骨架、XML 导入链路验证。
