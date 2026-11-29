namespace Zettelblock.Protocol;

/// <summary>The work folders of a test script in the temp folder. They go when the script ends, also
/// after an unhandled exception, unless ZB_KEEP_WORK=1 keeps them for debugging.</summary>
public static class WorkFolders
{
    /// <summary>The environment variable that keeps the work folders after the run.</summary>
    public const string KeepVariable = "ZB_KEEP_WORK";

    /// <summary>How long the removal waits for a folder that the app under test still holds.</summary>
    public static readonly TimeSpan Wait = TimeSpan.FromSeconds(15);

    static readonly List<string> folders = [];
    static bool hooked;

    /// <summary>Removes the folders when the process ends: at its normal end, after an unhandled
    /// exception, and on Ctrl+C. A killed process removes nothing, and the script clears its folders
    /// when it starts.</summary>
    public static void RemoveAtExit(params string[] paths)
    {
        lock (folders)
        {
            folders.AddRange(paths);
            if (hooked) return;
            hooked = true;
        }
        AppDomain.CurrentDomain.ProcessExit += (_, _) => RemoveAll();
        AppDomain.CurrentDomain.UnhandledException += (_, _) => RemoveAll();
        Console.CancelKeyPress += (_, _) => RemoveAll();
    }

    /// <summary>Removes every folder that RemoveAtExit holds, once.</summary>
    public static void RemoveAll()
    {
        string[] list;
        lock (folders)
        {
            list = [.. folders];
            folders.Clear();
        }
        foreach (var folder in list) Remove(folder, Wait);
    }

    /// <summary>Removes one folder, or keeps it with ZB_KEEP_WORK=1. A read-only file does not stop it.
    /// While another process holds a file, it tries again until the wait is over, and then names the
    /// folder in a note instead of failing the test.</summary>
    public static void Remove(string folder, TimeSpan wait)
    {
        if (!Directory.Exists(folder)) return;
        if (Environment.GetEnvironmentVariable(KeepVariable) == "1")
        {
            Console.WriteLine($"NOTE the work folder stays ({KeepVariable}=1): {folder}");
            return;
        }
        var end = DateTime.UtcNow + wait;
        while (true)
        {
            try
            {
                foreach (var file in Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories))
                    File.SetAttributes(file, FileAttributes.Normal);
                Directory.Delete(folder, true);
                return;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                if (!Directory.Exists(folder)) return;
                if (DateTime.UtcNow > end)
                {
                    Console.WriteLine($"NOTE the work folder stays, held by another process: {folder}");
                    return;
                }
                Thread.Sleep(200);
            }
        }
    }
}
