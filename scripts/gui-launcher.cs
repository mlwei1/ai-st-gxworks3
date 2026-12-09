using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class GuiProgram
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainForm());
    }
}

internal sealed class MainForm : Form
{
    private readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    private readonly List<Button> actionButtons = new List<Button>();
    private bool busy;

    private TabControl tabs;
    private ComboBox providerBox;
    private TextBox baseUrlBox;
    private TextBox modelBox;
    private TextBox apiKeyBox;
    private Label aiStatus;

    private RadioButton templateMode;
    private RadioButton aiMode;
    private ComboBox specBox;
    private TextBox outDirBox;
    private TextBox requirementBox;
    private TextBox ioFileBox;
    private TextBox aiOutBox;
    private Label templateHint;
    private Label aiHint;

    private TextBox checkFileBox;
    private TextBox caseFileBox;
    private TextBox baselineBox;
    private TextBox fieldTestsBox;

    private TextBox logBox;
    private Label statusLabel;
    private string lastOutputDir;

    public MainForm()
    {
        Text = "AI-ST-GXWorks3 — 三菱 ST 工程工作台";
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(900, 650);
        Size = new Size(1000, 760);
        Font = new Font("Microsoft YaHei UI", 9F);
        AutoScaleMode = AutoScaleMode.Dpi;

        BuildUi();
        FillProviders();
        LoadSpecs();
    }

    private void BuildUi()
    {
        var split = new SplitContainer();
        split.Size = new Size(1000, 700);
        split.Dock = DockStyle.Fill;
        split.Orientation = Orientation.Horizontal;
        split.Panel1MinSize = 300;
        split.Panel2MinSize = 120;
        split.SplitterDistance = 520;
        Controls.Add(split);

        tabs = new TabControl();
        tabs.Dock = DockStyle.Fill;
        split.Panel1.Controls.Add(tabs);

        tabs.TabPages.Add(BuildAiTab());
        tabs.TabPages.Add(BuildGenerateTab());
        tabs.TabPages.Add(BuildToolsTab());

        var logPanel = new Panel();
        logPanel.Dock = DockStyle.Fill;
        split.Panel2.Controls.Add(logPanel);

        statusLabel = new Label();
        statusLabel.Text = "就绪";
        statusLabel.Dock = DockStyle.Top;
        statusLabel.Height = 24;
        statusLabel.TextAlign = ContentAlignment.MiddleLeft;
        logPanel.Controls.Add(statusLabel);

        var clear = new Button();
        clear.Text = "清空日志";
        clear.Width = 100;
        clear.Height = 28;
        clear.Dock = DockStyle.Bottom;
        clear.Click += delegate { logBox.Clear(); };
        logPanel.Controls.Add(clear);

        logBox = new TextBox();
        logBox.Multiline = true;
        logBox.ReadOnly = true;
        logBox.ScrollBars = ScrollBars.Both;
        logBox.WordWrap = false;
        logBox.Dock = DockStyle.Fill;
        logBox.Font = new Font("Consolas", 9F);
        logBox.BackColor = Color.FromArgb(250, 250, 250);
        logPanel.Controls.Add(logBox);
        logBox.BringToFront();
    }

    private TabPage BuildAiTab()
    {
        var page = new TabPage("1. 配置 AI 模型");

        AddLabel(page, "Provider", 20, 22);
        providerBox = new ComboBox();
        providerBox.Left = 130; providerBox.Top = 18; providerBox.Width = 220;
        providerBox.DropDownStyle = ComboBoxStyle.DropDownList;
        providerBox.SelectedIndexChanged += delegate { ApplyPreset(); };
        page.Controls.Add(providerBox);

        AddLabel(page, "Base URL", 20, 64);
        baseUrlBox = AddTextBox(page, 130, 60, 620);

        AddLabel(page, "Model", 20, 106);
        modelBox = AddTextBox(page, 130, 102, 380);

        AddLabel(page, "API Key", 20, 148);
        apiKeyBox = AddTextBox(page, 130, 144, 500);
        apiKeyBox.UseSystemPasswordChar = true;

        var save = AddButton(page, "保存配置", 130, 190, 120, delegate { SaveAiConfig(); });
        var test = AddButton(page, "测试连接", 265, 190, 120, delegate { RunCli("ai test", "", null); });
        var status = AddButton(page, "查看状态", 400, 190, 120, delegate { RunCli("ai status", "", null); });
        actionButtons.Add(save);
        actionButtons.Add(test);
        actionButtons.Add(status);

        aiStatus = new Label();
        aiStatus.Left = 20; aiStatus.Top = 240; aiStatus.Width = 900; aiStatus.Height = 60;
        aiStatus.Text = "提示：key 只保存在本机；保存后点“测试连接”。";
        aiStatus.ForeColor = Color.DimGray;
        page.Controls.Add(aiStatus);

        var help = new Label();
        help.Left = 20; help.Top = 300; help.Width = 920; help.Height = 120;
        help.Text = "支持的 Provider：deepseek / qwen / openai / anthropic / moonshot / ollama / custom。\r\n"
            + "本地 Ollama 不需要 key；custom 需要自己填 Base URL 和 Model。\r\n"
            + "配置文件：%APPDATA%\\ai-st-gxworks3\\config.json（不会提交到 git）。";
        help.ForeColor = Color.DimGray;
        page.Controls.Add(help);

        return page;
    }

    private TabPage BuildGenerateTab()
    {
        var page = new TabPage("2. 生成程序");

        templateMode = new RadioButton();
        templateMode.Text = "模板 / Spec";
        templateMode.Left = 20; templateMode.Top = 18; templateMode.Width = 130;
        templateMode.Checked = true;
        page.Controls.Add(templateMode);

        aiMode = new RadioButton();
        aiMode.Text = "AI 自然语言";
        aiMode.Left = 160; aiMode.Top = 18; aiMode.Width = 130;
        page.Controls.Add(aiMode);

        templateHint = new Label();
        templateHint.Text = "选择 specs/ 下的 spec，生成 ST + IEC XML + 标签 CSV。";
        templateHint.Left = 20; templateHint.Top = 52; templateHint.Width = 920;
        templateHint.ForeColor = Color.DimGray;
        page.Controls.Add(templateHint);

        AddLabel(page, "Spec", 20, 88);
        specBox = new ComboBox();
        specBox.Left = 130; specBox.Top = 84; specBox.Width = 560;
        specBox.DropDownStyle = ComboBoxStyle.DropDownList;
        page.Controls.Add(specBox);

        AddLabel(page, "输出目录", 20, 130);
        outDirBox = AddTextBox(page, 130, 126, 560);
        outDirBox.Text = "out";
        AddButton(page, "浏览…", 700, 124, 80, delegate { BrowseFolder(outDirBox); });
        var genTemplate = AddButton(page, "生成", 130, 168, 120, delegate { GenerateTemplate(); });
        var openOut = AddButton(page, "打开输出目录", 265, 168, 130, delegate { OpenOutput(); });
        actionButtons.Add(genTemplate);
        actionButtons.Add(openOut);

        aiHint = new Label();
        aiHint.Text = "输入控制需求；可选 IO 表文件。生成 ST + IEC XML。";
        aiHint.Left = 20; aiHint.Top = 218; aiHint.Width = 920;
        aiHint.ForeColor = Color.DimGray;
        page.Controls.Add(aiHint);

        AddLabel(page, "控制需求", 20, 252);
        requirementBox = new TextBox();
        requirementBox.Left = 20; requirementBox.Top = 276; requirementBox.Width = 900; requirementBox.Height = 90;
        requirementBox.Multiline = true;
        requirementBox.ScrollBars = ScrollBars.Vertical;
        requirementBox.Text = "电机启停控制：X0 启动，X1 停止，X2 故障，Y0 输出；故障时立即停止，故障消失后需重新启动。";
        page.Controls.Add(requirementBox);

        AddLabel(page, "IO 表", 20, 382);
        ioFileBox = AddTextBox(page, 130, 378, 560);
        AddButton(page, "浏览…", 700, 376, 80, delegate { BrowseFile(ioFileBox, "文本/CSV|*.txt;*.csv|所有文件|*.*"); });

        AddLabel(page, "输出 ST", 20, 424);
        aiOutBox = AddTextBox(page, 130, 420, 560);
        aiOutBox.Text = Path.Combine("out", "ai_generated.st");
        AddButton(page, "浏览…", 700, 418, 80, delegate { BrowseSave(aiOutBox, "ST|*.st"); });
        var genAi = AddButton(page, "AI 生成", 130, 462, 120, delegate { GenerateAi(); });
        actionButtons.Add(genAi);

        ApplyMode();
        templateMode.CheckedChanged += delegate { ApplyMode(); };
        aiMode.CheckedChanged += delegate { ApplyMode(); };
        return page;
    }

    private TabPage BuildToolsTab()
    {
        var page = new TabPage("3. 检查 / 案例 / 评测");

        AddLabel(page, "检查 ST", 20, 22);
        checkFileBox = AddTextBox(page, 130, 18, 600);
        AddButton(page, "浏览…", 740, 16, 80, delegate { BrowseFile(checkFileBox, "ST|*.st;*.txt|所有文件|*.*"); });
        var check = AddButton(page, "检查", 830, 16, 90, delegate { CheckSt(); });
        actionButtons.Add(check);

        AddLabel(page, "用户案例", 20, 70);
        caseFileBox = AddTextBox(page, 130, 66, 600);
        AddButton(page, "浏览…", 740, 64, 80, delegate { BrowseFile(caseFileBox, "ST/XML|*.st;*.xml;*.txt|所有文件|*.*"); });

        AddLabel(page, "Baseline", 20, 112);
        baselineBox = AddTextBox(page, 130, 108, 600);
        AddButton(page, "浏览…", 740, 106, 80, delegate { BrowseFile(baselineBox, "Spec/ST/XML|*.json;*.st;*.xml|所有文件|*.*"); });

        AddLabel(page, "真机测试", 20, 154);
        fieldTestsBox = AddTextBox(page, 130, 150, 600);
        AddButton(page, "浏览…", 740, 148, 80, delegate { BrowseFile(fieldTestsBox, "JSON|*.json|所有文件|*.*"); });
        var analyze = AddButton(page, "分析案例", 130, 192, 120, delegate { AnalyzeCase(); });
        actionButtons.Add(analyze);

        var eval = AddButton(page, "跑基准评测", 20, 250, 140, delegate { RunCli("eval", "--bench -o out/eval", null); });
        actionButtons.Add(eval);

        var docs = AddButton(page, "打开使用文档", 180, 250, 140, delegate { OpenPath(Path.Combine(root, "docs", "安装与首次使用.md")); });
        actionButtons.Add(docs);

        var hint = new Label();
        hint.Left = 20; hint.Top = 300; hint.Width = 920; hint.Height = 120;
        hint.Text = "用户案例：支持 GX Works3 导出的 IEC 61131-10 XML 或 ST 文本；不解析 .gx3。\r\n"
            + "真机测试：field-tests.json，记录 pass/fail、期望/实际、证据路径。\r\n"
            + "评测：L0 + L2 自动；L1/L3 需要 --results 注入。";
        hint.ForeColor = Color.DimGray;
        page.Controls.Add(hint);

        return page;
    }

    private void FillProviders()
    {
        providerBox.Items.Clear();
        providerBox.Items.AddRange(new object[] {
            "deepseek", "qwen", "openai", "anthropic", "moonshot", "ollama", "custom"
        });
        providerBox.SelectedIndex = 0;
    }

    private void ApplyPreset()
    {
        string p = providerBox.Text;
        if (p == "deepseek") { baseUrlBox.Text = "https://api.deepseek.com/v1"; modelBox.Text = "deepseek-chat"; }
        else if (p == "qwen") { baseUrlBox.Text = "https://dashscope.aliyuncs.com/compatible-mode/v1"; modelBox.Text = "qwen-plus"; }
        else if (p == "openai") { baseUrlBox.Text = "https://api.openai.com/v1"; modelBox.Text = "gpt-4.1"; }
        else if (p == "anthropic") { baseUrlBox.Text = "https://api.anthropic.com"; modelBox.Text = "claude-sonnet-4-20250514"; }
        else if (p == "moonshot") { baseUrlBox.Text = "https://api.moonshot.cn/v1"; modelBox.Text = "moonshot-v1-8k"; }
        else if (p == "ollama") { baseUrlBox.Text = "http://127.0.0.1:11434/v1"; modelBox.Text = "qwen2.5-coder:7b"; }
        else { baseUrlBox.Text = ""; modelBox.Text = ""; }
    }

    private void LoadSpecs()
    {
        specBox.Items.Clear();
        string dir = Path.Combine(root, "specs");
        if (!Directory.Exists(dir)) return;
        string[] files = Directory.GetFiles(dir, "*.json");
        Array.Sort(files, StringComparer.OrdinalIgnoreCase);
        foreach (string f in files)
        {
            string name = Path.GetFileName(f);
            specBox.Items.Add(new SpecItem(name, f));
        }
        if (specBox.Items.Count > 0) specBox.SelectedIndex = 0;
    }

    private void ApplyMode()
    {
        bool isTemplate = templateMode.Checked;
        specBox.Enabled = isTemplate;
        outDirBox.Enabled = isTemplate;
        requirementBox.Enabled = !isTemplate;
        ioFileBox.Enabled = !isTemplate;
        aiOutBox.Enabled = !isTemplate;
        templateHint.ForeColor = isTemplate ? Color.DimGray : Color.LightGray;
        aiHint.ForeColor = isTemplate ? Color.LightGray : Color.DimGray;
    }

    private void SaveAiConfig()
    {
        string provider = providerBox.Text;
        string key = apiKeyBox.Text.Trim();
        if (provider != "ollama" && key.Length == 0)
        {
            MessageBox.Show(this, "请输入 API Key。", "缺少 API Key", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        string args = "--provider " + Quote(provider)
            + " --base-url " + Quote(baseUrlBox.Text.Trim())
            + " --model " + Quote(modelBox.Text.Trim())
            + " --api-key-stdin --no-test";
        RunCli("ai setup", args, key);
        aiStatus.Text = "配置已提交；点“测试连接”验证。";
    }

    private void GenerateTemplate()
    {
        SpecItem item = specBox.SelectedItem as SpecItem;
        if (item == null) { MessageBox.Show(this, "请选择 spec。"); return; }
        string outDir = outDirBox.Text.Trim();
        if (outDir.Length == 0) outDir = "out";
        lastOutputDir = Absolute(outDir);
        RunCli("gen", Quote(item.Path) + " -o " + Quote(outDir), null);
    }

    private void GenerateAi()
    {
        string req = requirementBox.Text.Trim();
        if (req.Length == 0) { MessageBox.Show(this, "请输入控制需求。"); return; }
        string outSt = aiOutBox.Text.Trim();
        if (outSt.Length == 0) outSt = Path.Combine("out", "ai_generated.st");
        lastOutputDir = Absolute(Path.GetDirectoryName(outSt) ?? "out");
        string args = Quote(req) + " -o " + Quote(outSt);
        if (ioFileBox.Text.Trim().Length > 0) args += " --io " + Quote(ioFileBox.Text.Trim());
        RunCli("generate", args, null);
    }

    private void CheckSt()
    {
        string f = checkFileBox.Text.Trim();
        if (f.Length == 0) { MessageBox.Show(this, "请选择 ST 文件。"); return; }
        RunCli("check", Quote(f), null);
    }

    private void AnalyzeCase()
    {
        string f = caseFileBox.Text.Trim();
        if (f.Length == 0) { MessageBox.Show(this, "请选择 ST/XML 案例。"); return; }
        string args = Quote(f) + " -o cases";
        if (baselineBox.Text.Trim().Length > 0) args += " --baseline " + Quote(baselineBox.Text.Trim());
        if (fieldTestsBox.Text.Trim().Length > 0) args += " --field-tests " + Quote(fieldTestsBox.Text.Trim());
        lastOutputDir = Absolute("cases");
        RunCli("case analyze", args, null);
    }

    private void OpenOutput()
    {
        if (lastOutputDir == null || !Directory.Exists(lastOutputDir))
        {
            lastOutputDir = Absolute("out");
        }
        OpenPath(lastOutputDir);
    }

    private string Absolute(string path)
    {
        return Path.IsPathRooted(path) ? path : Path.Combine(root, path);
    }

    private void OpenPath(string path)
    {
        try
        {
            if (!File.Exists(path) && !Directory.Exists(path))
            {
                MessageBox.Show(this, "路径不存在：" + path);
                return;
            }
            Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            MessageBox.Show(this, ex.Message);
        }
    }

    private void RunCli(string command, string args, string stdinText)
    {
        if (busy) return;
        string node = Path.Combine(root, "runtime", "node", "node.exe");
        if (!File.Exists(node)) node = "node";
        string cli = Path.Combine(root, "src", "cli.ts");
        if (!File.Exists(cli))
        {
            MessageBox.Show(this, "src/cli.ts 不存在，请解压完整发布包。", "缺少文件");
            return;
        }

        var psi = new ProcessStartInfo();
        psi.FileName = node;
        psi.WorkingDirectory = root;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;
        psi.Arguments = "--experimental-strip-types --no-warnings " + Quote(cli) + " " + command
            + (args.Length > 0 ? " " + args : "");

        if (stdinText != null)
        {
            psi.RedirectStandardInput = true;
        }

        busy = true;
        SetButtonsEnabled(false);
        statusLabel.Text = "运行中：" + command;
        AppendLog("\r\n> " + command + " " + args + "\r\n");

        Process p;
        try
        {
            p = new Process();
            p.StartInfo = psi;
            p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) AppendLog(e.Data + "\r\n"); };
            p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) AppendLog(e.Data + "\r\n"); };
            p.EnableRaisingEvents = true;
            p.Exited += delegate(object s, EventArgs e)
            {
                int code = 0;
                try { code = p.ExitCode; } catch { }
                BeginInvoke(new Action(delegate
                {
                    busy = false;
                    SetButtonsEnabled(true);
                    statusLabel.Text = code == 0 ? "完成" : ("失败（退出码 " + code + "）");
                }));
            };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            if (stdinText != null)
            {
                p.StandardInput.Write(stdinText);
                p.StandardInput.Close();
            }
        }
        catch (Exception ex)
        {
            busy = false;
            SetButtonsEnabled(true);
            statusLabel.Text = "启动失败";
            AppendLog("\r\n[ERROR] " + ex.Message + "\r\n");
            MessageBox.Show(this, "无法启动 Node.js：" + ex.Message + "\r\n请先运行 install.cmd 安装便携版 Node。", "启动失败");
        }
    }

    private void SetButtonsEnabled(bool enabled)
    {
        foreach (Button b in actionButtons) b.Enabled = enabled;
        tabs.Enabled = enabled;
    }

    private void AppendLog(string text)
    {
        if (logBox.InvokeRequired)
        {
            logBox.BeginInvoke(new Action(delegate { AppendLog(text); }));
            return;
        }
        logBox.AppendText(text);
    }

    private static void AddLabel(Control parent, string text, int left, int top)
    {
        var label = new Label();
        label.Text = text;
        label.Left = left; label.Top = top; label.Width = 100; label.Height = 22;
        parent.Controls.Add(label);
    }

    private static TextBox AddTextBox(Control parent, int left, int top, int width)
    {
        var box = new TextBox();
        box.Left = left; box.Top = top; box.Width = width;
        parent.Controls.Add(box);
        return box;
    }

    private Button AddButton(Control parent, string text, int left, int top, int width, EventHandler onClick)
    {
        var button = new Button();
        button.Text = text;
        button.Left = left; button.Top = top; button.Width = width; button.Height = 30;
        button.Click += onClick;
        parent.Controls.Add(button);
        return button;
    }

    private void BrowseFile(TextBox target, string filter)
    {
        using (var dialog = new OpenFileDialog())
        {
            dialog.Filter = filter;
            if (dialog.ShowDialog(this) == DialogResult.OK) target.Text = dialog.FileName;
        }
    }

    private void BrowseSave(TextBox target, string filter)
    {
        using (var dialog = new SaveFileDialog())
        {
            dialog.Filter = filter;
            if (dialog.ShowDialog(this) == DialogResult.OK) target.Text = dialog.FileName;
        }
    }

    private void BrowseFolder(TextBox target)
    {
        using (var dialog = new FolderBrowserDialog())
        {
            if (dialog.ShowDialog(this) == DialogResult.OK) target.Text = dialog.SelectedPath;
        }
    }

    private static string Quote(string value)
    {
        if (value == null) return "\"\"";
        return "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
    }

    private sealed class SpecItem
    {
        public readonly string Name;
        public readonly string Path;
        public SpecItem(string name, string path) { Name = name; Path = path; }
        public override string ToString() { return Name; }
    }
}
