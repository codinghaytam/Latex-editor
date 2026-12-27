// LatexEditor.exe: starts the app with the bundled Python, without a console window.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("LatexEditor")]
[assembly: AssemblyProduct("LatexEditor")]
[assembly: AssemblyCopyright("Copyright 2026 Mohamed Haytam Soukrati")]

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string arguments = "-I -m app.launcher";
        foreach (string arg in args)
        {
            // A backslash before the closing quote would escape it.
            arguments += " \"" + arg.TrimEnd('\\').Replace("\"", "\\\"") + "\"";
        }
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = Path.Combine(root, "runtime", "python", "pythonw.exe"),
                Arguments = arguments,
                UseShellExecute = false,
            });
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show("LatexEditor could not start.\n\n" + error.Message, "LatexEditor",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
