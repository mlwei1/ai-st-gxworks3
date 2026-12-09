﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Text;
using System.Windows.Forms;

internal static class GuiProgram
{
    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        int page = 0;
        if (args.Length >= 2 && args[0] == "--page")
        {
            int.TryParse(args[1], out page);
        }
        Application.Run(new MainForm(page));
    }
}

internal sealed class MainForm : Form
{
    private static readonly Color Bg = Color.FromArgb(243, 245, 249);
    private static readonly Color CardBg = Color.White;
    private static readonly Color Primary = Color.FromArgb(37, 99, 235);
    private static readonly Color PrimaryDark = Color.FromArgb(29, 78, 216);
    private static readonly Color TextColor = Color.FromArgb(31, 41, 55);
    private static readonly Color Muted = Color.FromArgb(107, 114, 128);
    private static readonly Color Border = Color.FromArgb(229, 231, 235);
    private static readonly Color LogBg = Color.FromArgb(15, 23, 42);

    private readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    private readonly List<Button> actionButtons = new List<Button>();
    private readonly List<Button> navButtons = new List<Button>();
    private readonly List<Panel> pages = new List<Panel>();
    private bool busy;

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
    private TextBox aiOutBox;
    private CheckBox useIoCheck;
    private DataGridView ioGrid;
    private Panel templateCard;
    private Panel aiCard;

    private TextBox checkFileBox;
    private TextBox caseFileBox;
    private TextBox baselineBox;
    private TextBox fieldTestsBox;

    private TextBox logBox;
    private Label statusLabel;
    private string lastOutputDir;

    public MainForm(int initialPage)
    {
        Text = "AI-ST-GXWorks3 — 三菱 ST 工程工作台";
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(900, 600);
        Size = new Size(1040, 680);
        WindowState = FormWindowState.Maximized;
        BackColor = Bg;
        Font = new Font("Microsoft YaHei UI", 9.5F);
        AutoScaleMode = AutoScaleMode.Dpi;

        BuildUi();
        FillProviders();
        LoadSpecs();
        LoadIoExample();
        ShowPage(initialPage);
    }

    private void BuildUi()
    {
        var main = new TableLayoutPanel();
        main.Dock = DockStyle.Fill;
        main.BackColor = Bg;
        main.Padding = new Padding(14, 8, 14, 8);
        main.ColumnCount = 2;
        main.RowCount = 1;
        main.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 150));
        main.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        var sidebar = BuildSidebar();
        var content = new Panel();
        content.Dock = DockStyle.Fill;
        content.BackColor = Bg;
        content.Padding = new Padding(14, 0, 0, 0);

        pages.Add(BuildAiPage());
        pages.Add(BuildGeneratePage());
        pages.Add(BuildIoPage());
        pages.Add(BuildToolsPage());
        foreach (Panel page in pages)
        {
            page.Visible = false;
            content.Controls.Add(page);
        }

        main.Controls.Add(sidebar, 0, 0);
        main.Controls.Add(content, 1, 0);

        var root = new TableLayoutPanel();
        root.Dock = DockStyle.Fill;
        root.ColumnCount = 1;
        root.RowCount = 3;
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 76));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.Absolute, 170));
        root.Controls.Add(BuildHeader(), 0, 0);
        root.Controls.Add(main, 0, 1);
        root.Controls.Add(BuildLogPanel(), 0, 2);
        Controls.Add(root);
    }

    private Panel BuildHeader()
    {
        var header = new Panel();
        header.Dock = DockStyle.Fill;
        header.Margin = new Padding(0);
        header.BackColor = Color.White;
        header.Padding = new Padding(20, 12, 20, 12);
        header.Paint += delegate(object s, PaintEventArgs e)
        {
            using (var pen = new Pen(Border))
            {
                e.Graphics.DrawLine(pen, 0, header.Height - 1, header.Width, header.Height - 1);
            }
        };

        var layout = new TableLayoutPanel();
        layout.Dock = DockStyle.Fill;
        layout.ColumnCount = 3;
        layout.RowCount = 1;
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 48));
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

        var logo = new CardPanel();
        logo.Width = 40;
        logo.Height = 40;
        logo.Radius = 11;
        logo.BackColor = Primary;
        logo.BorderColor = Primary;
        logo.Padding = new Padding(0);
        logo.Anchor = AnchorStyles.Left;
        var logoText = new Label();
        logoText.Text = "AI";
        logoText.Dock = DockStyle.Fill;
        logoText.TextAlign = ContentAlignment.MiddleCenter;
        logoText.ForeColor = Color.White;
        logoText.Font = new Font("Microsoft YaHei UI", 11F, FontStyle.Bold);
        logo.Controls.Add(logoText);

        var titleBlock = new Panel();
        titleBlock.Dock = DockStyle.Fill;
        titleBlock.BackColor = Color.Transparent;
        var title = new Label();
        title.Text = "AI-ST-GXWorks3";
        title.Dock = DockStyle.Top;
        title.Height = 28;
        title.Font = new Font("Microsoft YaHei UI", 14F, FontStyle.Bold);
        title.ForeColor = TextColor;
        var subtitle = new Label();
        subtitle.Text = "三菱 GX Works3 ST 工程工作台 · 生成 / 校验 / 交付 / 习惯沉淀";
        subtitle.Dock = DockStyle.Top;
        subtitle.Height = 20;
        subtitle.Font = new Font("Microsoft YaHei UI", 9F);
        subtitle.ForeColor = Muted;
        titleBlock.Controls.Add(subtitle);
        titleBlock.Controls.Add(title);

        statusLabel = new Label();
        statusLabel.Text = "就绪";
        statusLabel.AutoSize = true;
        statusLabel.Padding = new Padding(12, 7, 12, 7);
        statusLabel.BackColor = Color.FromArgb(236, 253, 243);
        statusLabel.ForeColor = Color.FromArgb(4, 120, 87);
        statusLabel.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold);
        statusLabel.Anchor = AnchorStyles.Right;

        layout.Controls.Add(logo, 0, 0);
        layout.Controls.Add(titleBlock, 1, 0);
        layout.Controls.Add(statusLabel, 2, 0);
        header.Controls.Add(layout);
        return header;
    }

    private Panel BuildSidebar()
    {
        var sidebar = new Panel();
        sidebar.Dock = DockStyle.Fill;
        sidebar.BackColor = Color.Transparent;
        sidebar.Padding = new Padding(0, 4, 8, 0);

        var flow = new FlowLayoutPanel();
        flow.Dock = DockStyle.Top;
        flow.FlowDirection = FlowDirection.TopDown;
        flow.WrapContents = false;
        flow.AutoSize = true;
        flow.BackColor = Color.Transparent;

        var caption = new Label();
        caption.Text = "工作台";
        caption.Width = 170;
        caption.Height = 26;
        caption.ForeColor = Muted;
        caption.Font = new Font("Microsoft YaHei UI", 8.5F, FontStyle.Bold);
        caption.TextAlign = ContentAlignment.MiddleLeft;
        caption.Margin = new Padding(8, 0, 0, 8);
        flow.Controls.Add(caption);

        AddNav(flow, "AI 模型配置", 0);
        AddNav(flow, "生成程序", 1);
        AddNav(flow, "IO 表", 2);
        AddNav(flow, "检查 / 案例", 3);

        var version = new Label();
        version.Dock = DockStyle.Bottom;
        version.Height = 28;
        version.Text = "v0.8.7 · 本地运行";
        version.ForeColor = Color.FromArgb(156, 163, 175);
        version.Font = new Font("Microsoft YaHei UI", 8.5F);
        version.TextAlign = ContentAlignment.MiddleLeft;

        sidebar.Controls.Add(flow);
        sidebar.Controls.Add(version);
        return sidebar;
    }

    private void AddNav(FlowLayoutPanel flow, string text, int index)
    {
        var button = new Button();
        button.Text = text;
        button.Width = 170;
        button.Height = 42;
        button.Margin = new Padding(0, 0, 0, 4);
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderSize = 0;
        button.FlatAppearance.MouseOverBackColor = Color.FromArgb(235, 239, 247);
        button.FlatAppearance.MouseDownBackColor = Color.FromArgb(224, 231, 245);
        button.BackColor = Color.Transparent;
        button.ForeColor = Color.FromArgb(55, 65, 81);
        button.Font = new Font("Microsoft YaHei UI", 9.5F);
        button.TextAlign = ContentAlignment.MiddleLeft;
        button.Padding = new Padding(14, 0, 0, 0);
        button.Cursor = Cursors.Hand;
        button.Click += delegate { ShowPage(index); };
        navButtons.Add(button);
        flow.Controls.Add(button);
    }

    private Panel BuildAiPage()
    {
        var page = NewPage();
        var flow = NewPageFlow();
        var card = NewCard("配置 AI 模型", "选择 provider，填 API Key。Key 只保存在本机，不会提交到 git。");
        var body = (TableLayoutPanel)card.Tag;
        int row = 0;

        providerBox = new ComboBox();
        providerBox.DropDownStyle = ComboBoxStyle.DropDownList;
        providerBox.SelectedIndexChanged += delegate { ApplyPreset(); };
        AddField(body, "Provider", providerBox, ref row);

        baseUrlBox = new TextBox();
        AddField(body, "Base URL", baseUrlBox, ref row);

        modelBox = new TextBox();
        AddField(body, "Model", modelBox, ref row);

        apiKeyBox = new TextBox();
        apiKeyBox.UseSystemPasswordChar = true;
        AddField(body, "API Key", apiKeyBox, ref row);

        var buttons = NewButtonRow();
        var save = PrimaryButton("保存配置", delegate { SaveAiConfig(); });
        var test = SecondaryButton("测试连接", delegate { RunCli("ai test", "", null); });
        var status = SecondaryButton("查看状态", delegate { RunCli("ai status", "", null); });
        actionButtons.Add(save);
        actionButtons.Add(test);
        actionButtons.Add(status);
        buttons.Controls.Add(save);
        buttons.Controls.Add(test);
        buttons.Controls.Add(status);
        AddWide(body, buttons, ref row);

        aiStatus = new Label();
        aiStatus.Text = "提示：保存后点“测试连接”，看到“连通正常”即可开始使用。";
        aiStatus.AutoSize = true;
        aiStatus.ForeColor = Muted;
        aiStatus.Margin = new Padding(0, 6, 0, 6);
        AddWide(body, aiStatus, ref row);

        var help = new Label();
        help.Text = "支持：deepseek / qwen / openai / anthropic / moonshot / ollama / custom。\r\n"
            + "Ollama 本地模型不需要 key；custom 需要自己填 Base URL 和 Model。\r\n"
            + "配置文件：%APPDATA%\\ai-st-gxworks3\\config.json";
        help.AutoSize = true;
        help.ForeColor = Muted;
        AddWide(body, help, ref row);

        flow.Controls.Add(card);
        page.Controls.Add(flow);
        return page;
    }

    private Panel BuildGeneratePage()
    {
        var page = NewPage();
        var flow = NewPageFlow();

        var modeCard = NewCard("生成方式", "模板路径不需要 AI；自然语言路径需要先配置 AI 模型。");
        var modeBody = (TableLayoutPanel)modeCard.Tag;
        int modeRow = 0;
        var modeButtons = new FlowLayoutPanel();
        modeButtons.AutoSize = true;
        modeButtons.Dock = DockStyle.Top;
        modeButtons.Margin = new Padding(0, 2, 0, 2);
        templateMode = new RadioButton();
        templateMode.Text = "模板 / Spec";
        templateMode.AutoSize = true;
        templateMode.Checked = true;
        templateMode.Margin = new Padding(0, 4, 22, 4);
        aiMode = new RadioButton();
        aiMode.Text = "AI 自然语言";
        aiMode.AutoSize = true;
        aiMode.Margin = new Padding(0, 4, 0, 4);
        modeButtons.Controls.Add(templateMode);
        modeButtons.Controls.Add(aiMode);
        AddWide(modeBody, modeButtons, ref modeRow);
        flow.Controls.Add(modeCard);

        templateCard = NewCard("模板生成", "选择 specs/ 下的 spec，生成 ST + IEC XML + 标签 CSV。");
        var templateBody = (TableLayoutPanel)templateCard.Tag;
        int templateRow = 0;
        specBox = new ComboBox();
        specBox.DropDownStyle = ComboBoxStyle.DropDownList;
        AddField(templateBody, "Spec", specBox, ref templateRow);
        outDirBox = new TextBox();
        outDirBox.Text = "out";
        AddField(templateBody, "输出目录", FileRow(outDirBox, delegate { BrowseFolder(outDirBox); }), ref templateRow);
        var templateButtons = NewButtonRow();
        var genTemplate = PrimaryButton("生成", delegate { GenerateTemplate(); });
        var openOut = SecondaryButton("打开输出目录", delegate { OpenOutput(); });
        actionButtons.Add(genTemplate);
        actionButtons.Add(openOut);
        templateButtons.Controls.Add(genTemplate);
        templateButtons.Controls.Add(openOut);
        AddWide(templateBody, templateButtons, ref templateRow);
        flow.Controls.Add(templateCard);

        aiCard = NewCard("AI 自然语言生成", "输入控制需求；IO 表在左侧「IO 表」页编辑。只生成 GX Works3 可导入的 IEC XML。");
        var aiBody = (TableLayoutPanel)aiCard.Tag;
        int aiRow = 0;
        requirementBox = new TextBox();
        requirementBox.Multiline = true;
        requirementBox.Height = 96;
        requirementBox.ScrollBars = ScrollBars.Vertical;
        requirementBox.Text = "电机启停控制：X0 启动，X1 停止，X2 故障，Y0 输出；故障时立即停止，故障消失后需重新启动。";
        AddWide(aiBody, requirementBox, ref aiRow);
        useIoCheck = new CheckBox();
        useIoCheck.Text = "本次生成使用「IO 表」页的内容（推荐先修改示例）";
        useIoCheck.AutoSize = true;
        useIoCheck.Checked = true;
        useIoCheck.ForeColor = Color.FromArgb(55, 65, 81);
        useIoCheck.Margin = new Padding(0, 4, 0, 4);
        AddWide(aiBody, useIoCheck, ref aiRow);
        aiOutBox = new TextBox();
        aiOutBox.Text = Path.Combine("out", "ai_generated.xml");
        AddField(aiBody, "输出 XML", FileRow(aiOutBox, delegate { BrowseSave(aiOutBox, "IEC XML|*.xml"); }), ref aiRow);
        var aiButtons = NewButtonRow();
        var genAi = PrimaryButton("AI 生成", delegate { GenerateAi(); });
        actionButtons.Add(genAi);
        aiButtons.Controls.Add(genAi);
        AddWide(aiBody, aiButtons, ref aiRow);
        flow.Controls.Add(aiCard);

        templateMode.CheckedChanged += delegate { ApplyMode(); };
        aiMode.CheckedChanged += delegate { ApplyMode(); };
        ApplyMode();
        page.Controls.Add(flow);
        return page;
    }

    private Panel BuildToolsPage()
    {
        var page = NewPage();
        var flow = NewPageFlow();

        var checkCard = NewCard("检查 ST", "语法 + 三菱方言 + 语义完整性检查。");
        var checkBody = (TableLayoutPanel)checkCard.Tag;
        int checkRow = 0;
        checkFileBox = new TextBox();
        AddField(checkBody, "ST 文件", FileRow(checkFileBox, delegate { BrowseFile(checkFileBox, "ST|*.st;*.txt|所有文件|*.*"); }), ref checkRow);
        var checkButtons = NewButtonRow();
        var check = PrimaryButton("开始检查", delegate { CheckSt(); });
        actionButtons.Add(check);
        checkButtons.Controls.Add(check);
        AddWide(checkBody, checkButtons, ref checkRow);
        flow.Controls.Add(checkCard);

        var caseCard = NewCard("用户案例回收", "支持 GX Works3 导出的 IEC XML 或 ST 文本；不解析 .gx3。");
        var caseBody = (TableLayoutPanel)caseCard.Tag;
        int caseRow = 0;
        caseFileBox = new TextBox();
        AddField(caseBody, "案例文件", FileRow(caseFileBox, delegate { BrowseFile(caseFileBox, "ST/XML|*.st;*.xml;*.txt|所有文件|*.*"); }), ref caseRow);
        baselineBox = new TextBox();
        AddField(caseBody, "Baseline（可选）", FileRow(baselineBox, delegate { BrowseFile(baselineBox, "Spec/ST/XML|*.json;*.st;*.xml|所有文件|*.*"); }), ref caseRow);
        fieldTestsBox = new TextBox();
        AddField(caseBody, "真机测试（可选）", FileRow(fieldTestsBox, delegate { BrowseFile(fieldTestsBox, "JSON|*.json|所有文件|*.*"); }), ref caseRow);
        var caseButtons = NewButtonRow();
        var analyze = PrimaryButton("分析案例", delegate { AnalyzeCase(); });
        actionButtons.Add(analyze);
        caseButtons.Controls.Add(analyze);
        AddWide(caseBody, caseButtons, ref caseRow);
        flow.Controls.Add(caseCard);

        var evalCard = NewCard("评测与文档", "跑 8 个基准场景；或打开安装/首次使用文档。");
        var evalBody = (TableLayoutPanel)evalCard.Tag;
        int evalRow = 0;
        var evalButtons = NewButtonRow();
        var eval = PrimaryButton("跑基准评测", delegate { RunCli("eval", "--bench -o out/eval", null); });
        var docs = SecondaryButton("打开使用文档", delegate { OpenPath(Path.Combine(root, "docs", "安装与首次使用.md")); });
        actionButtons.Add(eval);
        actionButtons.Add(docs);
        evalButtons.Controls.Add(eval);
        evalButtons.Controls.Add(docs);
        AddWide(evalBody, evalButtons, ref evalRow);
        var evalHint = new Label();
        evalHint.Text = "评测：L0 + L2 自动；L1/L3 需要 --results 注入。报告在 out/eval/eval.md。";
        evalHint.AutoSize = true;
        evalHint.ForeColor = Muted;
        AddWide(evalBody, evalHint, ref evalRow);
        flow.Controls.Add(evalCard);

        page.Controls.Add(flow);
        return page;
    }

    private Panel BuildIoPage()
    {
        var page = NewPage();
        var flow = NewPageFlow();

        var card = NewCard("IO 表", "像 Excel 一样逐行填写；也可下载模板，改完后导入。AI 生成会使用勾选的 IO 表。");
        var body = (TableLayoutPanel)card.Tag;
        int row = 0;

        ioGrid = new DataGridView();
        ioGrid.Height = 300;
        ioGrid.BackgroundColor = Color.White;
        ioGrid.BorderStyle = BorderStyle.FixedSingle;
        ioGrid.GridColor = Border;
        ioGrid.RowHeadersVisible = false;
        ioGrid.AllowUserToAddRows = true;
        ioGrid.AllowUserToDeleteRows = true;
        ioGrid.MultiSelect = false;
        ioGrid.SelectionMode = DataGridViewSelectionMode.CellSelect;
        ioGrid.EditMode = DataGridViewEditMode.EditOnEnter;
        ioGrid.AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill;
        ioGrid.ColumnHeadersHeight = 32;
        ioGrid.RowTemplate.Height = 28;
        ioGrid.EnableHeadersVisualStyles = false;
        ioGrid.ColumnHeadersDefaultCellStyle.BackColor = Color.FromArgb(243, 244, 246);
        ioGrid.ColumnHeadersDefaultCellStyle.ForeColor = Color.FromArgb(55, 65, 81);
        ioGrid.ColumnHeadersDefaultCellStyle.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold);
        ioGrid.DefaultCellStyle.Font = new Font("Microsoft YaHei UI", 9F);
        ioGrid.DefaultCellStyle.SelectionBackColor = Color.FromArgb(232, 238, 255);
        ioGrid.DefaultCellStyle.SelectionForeColor = Color.FromArgb(31, 41, 55);
        ioGrid.AlternatingRowsDefaultCellStyle.BackColor = Color.FromArgb(250, 251, 253);
        AddGridColumn("device", "地址", 12);
        AddGridColumn("name", "名称", 20);
        AddGridColumn("type", "类型", 12);
        AddGridColumn("comment", "说明", 56);
        AddWide(body, ioGrid, ref row);

        var buttons = NewButtonRow();
        var load = SecondaryButton("加载示例", delegate { LoadIoExample(); });
        var import = SecondaryButton("导入文件", delegate { ImportIo(); });
        var template = PrimaryButton("下载模板", delegate { DownloadIoTemplate(); });
        var save = SecondaryButton("保存 CSV", delegate { SaveIo(); });
        var clear = SecondaryButton("清空", delegate { ioGrid.Rows.Clear(); });
        buttons.Controls.Add(load);
        buttons.Controls.Add(import);
        buttons.Controls.Add(template);
        buttons.Controls.Add(save);
        buttons.Controls.Add(clear);
        AddWide(body, buttons, ref row);

        var help = new Label();
        help.Text = "列：地址 / 名称 / 类型 / 说明；X/Y 是八进制（X0~X7、X10…），D/M 是十进制。" + Environment.NewLine
            + "模板可直接用 Excel 打开编辑，保存为 CSV 后点“导入文件”。" + Environment.NewLine
            + "生成 AI 程序时勾选“使用 IO 表”即可。";
        help.AutoSize = true;
        help.ForeColor = Muted;
        AddWide(body, help, ref row);

        flow.Controls.Add(card);
        page.Controls.Add(flow);
        return page;
    }

    private void AddGridColumn(string name, string header, int weight)
    {
        var column = new DataGridViewTextBoxColumn();
        column.Name = name;
        column.HeaderText = header;
        column.FillWeight = weight;
        column.SortMode = DataGridViewColumnSortMode.NotSortable;
        ioGrid.Columns.Add(column);
    }

    private void LoadIoExample()
    {
        string path = Path.Combine(root, "examples", "io_table_template.csv");
        if (!File.Exists(path)) path = Path.Combine(root, "examples", "io_table.txt");
        try
        {
            string text = File.Exists(path) ? File.ReadAllText(path, Encoding.UTF8) : BuiltInIoCsv();
            FillIoGrid(text);
        }
        catch
        {
            FillIoGrid(BuiltInIoCsv());
        }
    }

    private static string BuiltInIoCsv()
    {
        return "地址,名称,类型,说明\r\n"
            + "X0,bStart,BOOL,启动按钮（常开）\r\n"
            + "X1,bStop,BOOL,停止按钮（常开）\r\n"
            + "X2,bFault,BOOL,故障信号\r\n"
            + "Y0,bMotor,BOOL,电机接触器输出\r\n"
            + "D100,nSpeedSet,INT,速度设定值\r\n";
    }

    private void FillIoGrid(string text)
    {
        ioGrid.Rows.Clear();
        string[] lines = text.Replace("\r\n", "\n").Replace("\r", "\n").Split('\n');
        foreach (string raw in lines)
        {
            string line = raw.Trim();
            if (line.Length == 0) continue;
            if (line.StartsWith("#")) continue;
            string[] cells = SplitIoLine(line);
            if (cells.Length < 2) continue;
            string device = Cell(cells, 0);
            string name = Cell(cells, 1);
            if (device == "地址" || device.Equals("device", StringComparison.OrdinalIgnoreCase)) continue;
            if (device.Length == 0 || name.Length == 0) continue;
            string type = Cell(cells, 2);
            if (type.Length == 0) type = "BOOL";
            string comment = Cell(cells, 3);
            if (cells.Length > 4)
            {
                for (int i = 4; i < cells.Length; i++) comment += " " + Cell(cells, i);
            }
            ioGrid.Rows.Add(device, name, type, comment.Trim());
        }
        if (ioGrid.Rows.Count == 0) ioGrid.Rows.Add("X0", "bStart", "BOOL", "启动按钮");
    }

    private static string[] SplitIoLine(string line)
    {
        string[] cells;
        if (line.IndexOf(',') >= 0) cells = line.Split(',');
        else cells = line.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
        for (int i = 0; i < cells.Length; i++) cells[i] = cells[i].Trim().Trim('"');
        return cells;
    }

    private static string Cell(string[] cells, int index)
    {
        return index < cells.Length ? cells[index].Trim() : "";
    }

    private string BuildIoCsv()
    {
        var sb = new StringBuilder();
        sb.AppendLine("地址,名称,类型,说明");
        foreach (DataGridViewRow row in ioGrid.Rows)
        {
            if (row.IsNewRow) continue;
            string device = Value(row, 0);
            string name = Value(row, 1);
            string type = Value(row, 2);
            string comment = Value(row, 3);
            if (device.Length == 0 && name.Length == 0) continue;
            sb.AppendLine(string.Join(",", new string[] {
                CsvEscape(device), CsvEscape(name), CsvEscape(type.Length == 0 ? "BOOL" : type), CsvEscape(comment)
            }));
        }
        return sb.ToString();
    }

    private int IoRowCount()
    {
        int count = 0;
        foreach (DataGridViewRow row in ioGrid.Rows)
        {
            if (row.IsNewRow) continue;
            if (Value(row, 0).Length > 0 || Value(row, 1).Length > 0) count++;
        }
        return count;
    }

    private static string Value(DataGridViewRow row, int index)
    {
        object v = row.Cells[index].Value;
        return v == null ? "" : v.ToString().Trim();
    }

    private static string CsvEscape(string value)
    {
        if (value.IndexOf(',') >= 0 || value.IndexOf('"') >= 0 || value.IndexOf('\n') >= 0)
        {
            return "\"" + value.Replace("\"", "\"\"") + "\"";
        }
        return value;
    }

    private void ImportIo()
    {
        using (var dialog = new OpenFileDialog())
        {
            dialog.Filter = "IO 表|*.csv;*.txt|所有文件|*.*";
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            try
            {
                FillIoGrid(File.ReadAllText(dialog.FileName, Encoding.UTF8));
                statusLabel.Text = "IO 表已导入";
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, ex.Message, "读取失败");
            }
        }
    }

    private void SaveIo()
    {
        using (var dialog = new SaveFileDialog())
        {
            dialog.Filter = "CSV|*.csv|文本|*.txt";
            dialog.FileName = "io_table.csv";
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            try
            {
                File.WriteAllText(dialog.FileName, BuildIoCsv(), new UTF8Encoding(true));
                statusLabel.Text = "IO 表已保存";
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, ex.Message, "保存失败");
            }
        }
    }

    private void DownloadIoTemplate()
    {
        using (var dialog = new SaveFileDialog())
        {
            dialog.Filter = "CSV|*.csv";
            dialog.FileName = "io_table_template.csv";
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            try
            {
                string path = Path.Combine(root, "examples", "io_table_template.csv");
                string text = File.Exists(path) ? File.ReadAllText(path, Encoding.UTF8) : BuiltInIoCsv();
                File.WriteAllText(dialog.FileName, text, new UTF8Encoding(true));
                statusLabel.Text = "IO 模板已下载";
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, ex.Message, "下载失败");
            }
        }
    }

    private Panel BuildLogPanel()
    {
        var panel = new Panel();
        panel.Dock = DockStyle.Fill;
        panel.Margin = new Padding(0);
        panel.BackColor = LogBg;
        panel.Padding = new Padding(16, 10, 16, 12);

        logBox = new TextBox();
        logBox.Multiline = true;
        logBox.ReadOnly = true;
        logBox.ScrollBars = ScrollBars.Vertical;
        logBox.WordWrap = true;
        logBox.Dock = DockStyle.Fill;
        logBox.BorderStyle = BorderStyle.None;
        logBox.BackColor = LogBg;
        logBox.ForeColor = Color.FromArgb(209, 213, 219);
        logBox.Font = new Font("Consolas", 9.5F);

        var header = new Panel();
        header.Dock = DockStyle.Top;
        header.Height = 28;
        header.BackColor = LogBg;

        var title = new Label();
        title.Text = "运行日志";
        title.AutoSize = true;
        title.ForeColor = Color.FromArgb(156, 163, 175);
        title.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold);
        title.Dock = DockStyle.Left;
        title.TextAlign = ContentAlignment.MiddleLeft;

        var clear = new Button();
        clear.Text = "清空";
        clear.Width = 64;
        clear.Height = 24;
        clear.Dock = DockStyle.Right;
        clear.FlatStyle = FlatStyle.Flat;
        clear.FlatAppearance.BorderSize = 0;
        clear.BackColor = Color.FromArgb(30, 41, 59);
        clear.ForeColor = Color.FromArgb(209, 213, 219);
        clear.Cursor = Cursors.Hand;
        clear.Click += delegate { logBox.Clear(); };

        header.Controls.Add(clear);
        header.Controls.Add(title);
        panel.Controls.Add(logBox);
        panel.Controls.Add(header);
        return panel;
    }

    private Panel NewPage()
    {
        var page = new Panel();
        page.Dock = DockStyle.Fill;
        page.BackColor = Bg;
        return page;
    }

    private FlowLayoutPanel NewPageFlow()
    {
        var flow = new FlowLayoutPanel();
        flow.Dock = DockStyle.Fill;
        flow.AutoScroll = true;
        flow.FlowDirection = FlowDirection.TopDown;
        flow.WrapContents = false;
        flow.BackColor = Bg;
        flow.Padding = new Padding(0, 0, 10, 0);
        flow.Resize += delegate { ResizeCards(flow); };
        flow.SizeChanged += delegate { ResizeCards(flow); };
        flow.ControlAdded += delegate { ResizeCards(flow); };
        return flow;
    }

    private void ResizeCards(FlowLayoutPanel flow)
    {
        int width = Math.Min(
            flow.ClientSize.Width - flow.Padding.Left - flow.Padding.Right - 30,
            ClientSize.Width - 300);
        if (width < 420) width = 420;
        foreach (Control c in flow.Controls)
        {
            c.MinimumSize = new Size(width, 0);
            c.MaximumSize = new Size(width, 0);
            c.Width = width;
        }
    }

    private CardPanel NewCard(string title, string subtitle)
    {
        var card = new CardPanel();
        card.AutoSize = true;
        card.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        card.Width = 800;
        card.Margin = new Padding(0, 0, 0, 14);
        card.Padding = new Padding(20, 16, 20, 18);

        var outer = new TableLayoutPanel();
        outer.Dock = DockStyle.Top;
        outer.AutoSize = true;
        outer.ColumnCount = 1;
        outer.RowCount = 3;
        outer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        outer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        outer.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var titleLabel = new Label();
        titleLabel.Text = title;
        titleLabel.AutoSize = true;
        titleLabel.Font = new Font("Microsoft YaHei UI", 12F, FontStyle.Bold);
        titleLabel.ForeColor = TextColor;
        titleLabel.Margin = new Padding(0, 0, 0, 2);

        var subtitleLabel = new Label();
        subtitleLabel.Text = subtitle;
        subtitleLabel.AutoSize = true;
        subtitleLabel.Font = new Font("Microsoft YaHei UI", 9F);
        subtitleLabel.ForeColor = Muted;
        subtitleLabel.Margin = new Padding(0, 0, 0, 0);

        var body = new TableLayoutPanel();
        body.Dock = DockStyle.Top;
        body.AutoSize = true;
        body.ColumnCount = 2;
        body.RowCount = 0;
        body.Padding = new Padding(0, 10, 0, 0);
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 130));
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        outer.Controls.Add(titleLabel, 0, 0);
        outer.Controls.Add(subtitleLabel, 0, 1);
        outer.Controls.Add(body, 0, 2);
        card.Controls.Add(outer);
        card.Tag = body;
        return card;
    }

    private void AddField(TableLayoutPanel table, string label, Control control, ref int row)
    {
        table.RowCount = row + 1;
        table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var l = new Label();
        l.Text = label;
        l.AutoSize = true;
        l.ForeColor = Color.FromArgb(55, 65, 81);
        l.Anchor = AnchorStyles.Left;
        l.Margin = new Padding(0, 9, 10, 9);
        control.Anchor = AnchorStyles.Left | AnchorStyles.Right;
        control.Margin = new Padding(0, 6, 0, 6);
        table.Controls.Add(l, 0, row);
        table.Controls.Add(control, 1, row);
        row++;
    }

    private void AddWide(TableLayoutPanel table, Control control, ref int row)
    {
        table.RowCount = row + 1;
        table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        control.Dock = DockStyle.Top;
        control.Margin = new Padding(0, 6, 0, 6);
        table.Controls.Add(control, 0, row);
        table.SetColumnSpan(control, 2);
        row++;
    }

    private Panel FileRow(TextBox box, EventHandler browse)
    {
        var panel = new Panel();
        panel.Height = 32;
        panel.Dock = DockStyle.Top;
        panel.Margin = new Padding(0);
        box.Dock = DockStyle.Fill;
        box.Margin = new Padding(0);
        var button = SecondaryButton("浏览…", browse);
        button.Dock = DockStyle.Right;
        button.Width = 78;
        button.Margin = new Padding(6, 0, 0, 0);
        panel.Controls.Add(box);
        panel.Controls.Add(button);
        return panel;
    }

    private FlowLayoutPanel NewButtonRow()
    {
        var row = new FlowLayoutPanel();
        row.AutoSize = true;
        row.Dock = DockStyle.Top;
        row.WrapContents = false;
        row.Margin = new Padding(0, 4, 0, 0);
        return row;
    }

    private Button PrimaryButton(string text, EventHandler onClick)
    {
        var b = new Button();
        b.Text = text;
        b.Width = 124;
        b.Height = 34;
        b.Margin = new Padding(0, 0, 10, 0);
        b.FlatStyle = FlatStyle.Flat;
        b.FlatAppearance.BorderSize = 0;
        b.FlatAppearance.MouseOverBackColor = PrimaryDark;
        b.FlatAppearance.MouseDownBackColor = PrimaryDark;
        b.BackColor = Primary;
        b.ForeColor = Color.White;
        b.Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Bold);
        b.Cursor = Cursors.Hand;
        b.Click += onClick;
        return b;
    }

    private Button SecondaryButton(string text, EventHandler onClick)
    {
        var b = new Button();
        b.Text = text;
        b.Width = 112;
        b.Height = 34;
        b.Margin = new Padding(0, 0, 10, 0);
        b.FlatStyle = FlatStyle.Flat;
        b.FlatAppearance.BorderSize = 1;
        b.FlatAppearance.BorderColor = Border;
        b.FlatAppearance.MouseOverBackColor = Color.FromArgb(243, 244, 246);
        b.FlatAppearance.MouseDownBackColor = Color.FromArgb(229, 231, 235);
        b.BackColor = Color.White;
        b.ForeColor = Color.FromArgb(55, 65, 81);
        b.Font = new Font("Microsoft YaHei UI", 9.5F);
        b.Cursor = Cursors.Hand;
        b.Click += onClick;
        return b;
    }

    private void ShowPage(int index)
    {
        for (int i = 0; i < pages.Count; i++)
        {
            pages[i].Visible = i == index;
        }
        for (int i = 0; i < navButtons.Count; i++)
        {
            bool active = i == index;
            Button b = navButtons[i];
            b.BackColor = active ? Color.FromArgb(232, 238, 255) : Color.Transparent;
            b.ForeColor = active ? Primary : Color.FromArgb(55, 65, 81);
            b.Font = new Font("Microsoft YaHei UI", 9.5F, active ? FontStyle.Bold : FontStyle.Regular);
        }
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
            specBox.Items.Add(new SpecItem(Path.GetFileName(f), f));
        }
        if (specBox.Items.Count > 0) specBox.SelectedIndex = 0;
    }

    private void ApplyMode()
    {
        bool isTemplate = templateMode.Checked;
        tempSet(templateCard, isTemplate);
        tempSet(aiCard, !isTemplate);
        if (templateCard != null) templateCard.Visible = isTemplate;
        if (aiCard != null) aiCard.Visible = !isTemplate;
    }

    private void tempSet(Control card, bool enabled)
    {
        if (card == null) return;
        foreach (Control c in card.Controls) SetEnabledRecursive(c, enabled);
    }

    private void SetEnabledRecursive(Control control, bool enabled)
    {
        control.Enabled = enabled;
        foreach (Control child in control.Controls) SetEnabledRecursive(child, enabled);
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
        string outXml = aiOutBox.Text.Trim();
        if (outXml.Length == 0) outXml = Path.Combine("out", "ai_generated.xml");
        lastOutputDir = Absolute(Path.GetDirectoryName(outXml) ?? "out");
        string args = Quote(req) + " -o " + Quote(outXml);
        if (useIoCheck.Checked)
        {
            if (IoRowCount() == 0)
            {
                MessageBox.Show(this, "已勾选“使用 IO 表”，但表里没有有效行。请在「IO 表」页填写，或取消勾选。");
                return;
            }
            string ioText = BuildIoCsv();
            string ioDir = Absolute("out");
            Directory.CreateDirectory(ioDir);
            string ioPath = Path.Combine(ioDir, "io_table.csv");
            File.WriteAllText(ioPath, ioText, new UTF8Encoding(false));
            args += " --io " + Quote(ioPath);
        }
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
        statusLabel.BackColor = Color.FromArgb(254, 249, 195);
        statusLabel.ForeColor = Color.FromArgb(146, 64, 14);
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
                    statusLabel.BackColor = code == 0 ? Color.FromArgb(236, 253, 243) : Color.FromArgb(254, 242, 242);
                    statusLabel.ForeColor = code == 0 ? Color.FromArgb(4, 120, 87) : Color.FromArgb(185, 28, 28);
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

internal sealed class CardPanel : Panel
{
    public int Radius = 10;
    public Color BorderColor = Color.FromArgb(229, 231, 235);

    public CardPanel()
    {
        SetStyle(ControlStyles.SupportsTransparentBackColor, true);
        SetStyle(ControlStyles.OptimizedDoubleBuffer, true);
        SetStyle(ControlStyles.AllPaintingInWmPaint, true);
        SetStyle(ControlStyles.UserPaint, true);
        BackColor = Color.Transparent;
        DoubleBuffered = true;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        var rect = new Rectangle(0, 0, Width - 1, Height - 1);
        using (var path = RoundRect(rect, Radius))
        using (var brush = new SolidBrush(BackColor == Color.Transparent ? Color.White : BackColor))
        using (var pen = new Pen(BorderColor))
        {
            e.Graphics.FillPath(brush, path);
            e.Graphics.DrawPath(pen, path);
        }
    }

    private static GraphicsPath RoundRect(Rectangle rect, int radius)
    {
        int d = radius * 2;
        var path = new GraphicsPath();
        path.AddArc(rect.X, rect.Y, d, d, 180, 90);
        path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
        path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
        path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
}
