using System;
using System.Diagnostics;
using System.IO;
using System.Text;

internal static class Program
{
    private static int Main(string[] args)
    {
        try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }

        string root = AppDomain.CurrentDomain.BaseDirectory;
        string cli = Path.Combine(root, "src", "cli.ts");
        if (!File.Exists(cli))
        {
            Fail("src/cli.ts not found. Please run install.cmd or unzip the full package.");
            return 1;
        }

        string node = Path.Combine(root, "runtime", "node", "node.exe");
        if (!File.Exists(node)) node = "node";

        var psi = new ProcessStartInfo();
        psi.FileName = node;
        psi.WorkingDirectory = root;
        psi.UseShellExecute = false;

        var sb = new StringBuilder();
        sb.Append("--experimental-strip-types --no-warnings ");
        sb.Append(Quote(cli));
        foreach (string arg in args)
        {
            sb.Append(' ');
            sb.Append(Quote(arg));
        }
        psi.Arguments = sb.ToString();

        try
        {
            using (Process p = Process.Start(psi))
            {
                if (p == null) throw new InvalidOperationException("Process.Start returned null.");
                p.WaitForExit();
                return p.ExitCode;
            }
        }
        catch (Exception ex)
        {
            Fail("Failed to start Node.js: " + ex.Message +
                 "\r\nRun install.cmd first, or install Node.js 22.6+.");
            return 1;
        }
    }

    private static string Quote(string value)
    {
        if (value == null) return "\"\"";
        return "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
    }

    private static void Fail(string message)
    {
        Console.Error.WriteLine();
        Console.Error.WriteLine("[ERROR] " + message);
        Console.Error.WriteLine();
        try
        {
            if (!Console.IsInputRedirected)
            {
                Console.Error.WriteLine("Press Enter to close...");
                Console.ReadLine();
            }
        }
        catch { }
    }
}
