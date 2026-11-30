using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class PetWindow
{
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern IntPtr GetTopWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder title, int limit);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string windowClass, string caption);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

    private const uint NoSize = 0x01, NoMove = 0x02, NoZOrder = 0x04, NoActivate = 0x10, NoOwnerZOrder = 0x200;
    private const uint NextWindow = 2, PreviousWindow = 3;
    private const int ExtendedStyle = -20, TopmostStyle = 0x08;
    private static readonly IntPtr Topmost = new IntPtr(-1), NotTopmost = new IntPtr(-2), Bottom = new IntPtr(1);

    private static void ChooseLayer(IntPtr window, bool top)
    {
        const uint flags = NoSize | NoMove | NoActivate | NoOwnerZOrder;
        if (top)
        {
            SetWindowPos(window, Topmost, 0, 0, 0, 0, flags);
            return;
        }

        SetWindowPos(window, NotTopmost, 0, 0, 0, 0, flags);
        // Keep the pet above Explorer's icon/wallpaper surface and below regular windows.
        IntPtr shell = GetShellWindow();
        IntPtr previous = IntPtr.Zero;
        for (IntPtr other = GetTopWindow(IntPtr.Zero); other != IntPtr.Zero; other = GetWindow(other, NextWindow))
        {
            if (other == window || !IsWindowVisible(other)) continue;
            if (other == shell || FindWindowEx(other, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)
            {
                if (previous != IntPtr.Zero && (GetWindowLong(previous, ExtendedStyle) & TopmostStyle) == 0)
                    SetWindowPos(window, previous, 0, 0, 0, 0, flags);
                return;
            }
            previous = other;
        }
        SetWindowPos(window, Bottom, 0, 0, 0, 0, flags);
    }

    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--list")
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            var title = new StringBuilder(512);
            for (IntPtr item = GetTopWindow(IntPtr.Zero); item != IntPtr.Zero; item = GetWindow(item, NextWindow))
            {
                uint process;
                if (!IsWindowVisible(item) || GetWindowThreadProcessId(item, out process) == 0 || GetWindowText(item, title, title.Capacity) == 0) continue;
                Console.WriteLine(item.ToInt64() + "\t" + process + "\t" + title.ToString().Replace('\t', ' ').Replace('\r', ' ').Replace('\n', ' '));
            }
            return 0;
        }
        long handle;
        uint parent, owner;
        if (args.Length != 2 || !long.TryParse(args[0], out handle) || !uint.TryParse(args[1], out parent)) return 2;
        IntPtr window = new IntPtr(handle);
        if (GetWindowThreadProcessId(window, out owner) == 0 || owner != parent) return 2;
        SetProcessDpiAwarenessContext(new IntPtr(-4)); // Use physical pixels for Electron's screen coordinates.

        var commands = new BlockingCollection<string>();
        new Thread(() => {
            string command;
            while ((command = Console.ReadLine()) != null) commands.Add(command);
            commands.CompleteAdding();
        }) { IsBackground = true }.Start();
        bool homeOnly = false, hiddenForHome = false;
        IntPtr attached = IntPtr.Zero;
        uint attachedProcess = 0;
        while (!commands.IsCompleted && GetWindowThreadProcessId(window, out owner) != 0 && owner == parent)
        {
            string input;
            if (commands.TryTake(out input, homeOnly || attached != IntPtr.Zero ? 60 : 250))
            {
                if (input == "top" || input == "bottom" || input == "home")
                {
                    homeOnly = input == "home";
                    attached = IntPtr.Zero;
                    ChooseLayer(window, input != "bottom");
                    if (!homeOnly && hiddenForHome) { ShowWindow(window, 4); hiddenForHome = false; Console.WriteLine("visible 1"); }
                }
                else
                {
                    string[] fields = input.Split(' ');
                    int x, y;
                    long target;
                    const uint flags = NoActivate | NoZOrder | NoOwnerZOrder;
                    if (fields.Length == 3 && fields[0] == "attach" && long.TryParse(fields[1], out target) && uint.TryParse(fields[2], out attachedProcess))
                    {
                        attached = new IntPtr(target);
                        homeOnly = false;
                        SetWindowPos(window, NotTopmost, 0, 0, 0, 0, NoSize | NoMove | NoActivate | NoOwnerZOrder);
                    }
                    else if (fields.Length == 3 && fields[0] == "move" && attached == IntPtr.Zero &&
                        int.TryParse(fields[1], out x) && int.TryParse(fields[2], out y))
                        SetWindowPos(window, IntPtr.Zero, x, y, 0, 0, flags | NoSize);
                }
            }
            if (!homeOnly && attached == IntPtr.Zero) continue;
            IntPtr foreground = GetForegroundWindow();
            bool home = foreground == GetShellWindow() ||
                (foreground != IntPtr.Zero && FindWindowEx(foreground, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero);
            if (attached != IntPtr.Zero)
            {
                Rect target, pet;
                uint currentProcess;
                home = GetWindowThreadProcessId(attached, out currentProcess) != 0
                       && currentProcess == attachedProcess && IsWindowVisible(attached) && !IsIconic(attached);
                if (home && GetWindowRect(attached, out target) && GetWindowRect(window, out pet))
                {
                    IntPtr before = GetWindow(attached, PreviousWindow);
                    uint flags = NoActivate | NoSize | NoOwnerZOrder;
                    if (before == window) flags |= NoZOrder;
                    else if (before != IntPtr.Zero && (GetWindowLong(before, ExtendedStyle) & TopmostStyle) != 0 &&
                             (GetWindowLong(attached, ExtendedStyle) & TopmostStyle) == 0) before = NotTopmost;
                    SetWindowPos(window, before, Math.Max(target.Left, target.Right - (pet.Right - pet.Left)),
                        Math.Max(target.Top, target.Bottom - (pet.Bottom - pet.Top)), 0, 0, flags);
                }
            }
            if (home && hiddenForHome) { ShowWindow(window, 4); hiddenForHome = false; Console.WriteLine("visible 1"); }
            else if (!home && IsWindowVisible(window)) { ShowWindow(window, 0); hiddenForHome = true; Console.WriteLine("visible 0"); }
        }
        return 0;
    }
}
