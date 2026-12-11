# DEKU JARVIS - agent Windows persistant (capture d'écran / souris / clavier)
# Protocole : une requête JSON par ligne sur stdin, une réponse JSON par ligne sur stdout.
# Lancé deux fois par le serveur : -Mode capture et -Mode input (pour ne jamais bloquer l'un par l'autre).
param([string]$Mode = 'input')

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
[Console]::InputEncoding = $utf8

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

$source = @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class JarvisAgent
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO ci);
    [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
    [DllImport("user32.dll")] static extern bool LockWorkStation();

    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT pt; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }

    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_EXTENDEDKEY = 0x1, KEYEVENTF_KEYUP = 0x2, KEYEVENTF_UNICODE = 0x4;
    const uint MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x01000;

    static Bitmap full;
    static Bitmap scaled;
    static ImageCodecInfo jpegCodec;

    public static void Init()
    {
        try { SetProcessDpiAwareness(2); } catch { try { SetProcessDPIAware(); } catch { } }
        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpegCodec = c;
    }

    public static Rectangle Bounds(int monitor)
    {
        var screens = Screen.AllScreens;
        if (monitor < 0 || monitor >= screens.Length) return Screen.PrimaryScreen.Bounds;
        return screens[monitor].Bounds;
    }

    public static string Screens()
    {
        var sb = new StringBuilder("[");
        var s = Screen.AllScreens;
        for (int i = 0; i < s.Length; i++)
        {
            if (i > 0) sb.Append(",");
            var b = s[i].Bounds;
            sb.AppendFormat("{{\"index\":{0},\"x\":{1},\"y\":{2},\"width\":{3},\"height\":{4},\"primary\":{5}}}", i, b.X, b.Y, b.Width, b.Height, s[i].Primary ? "true" : "false");
        }
        return sb.Append("]").ToString();
    }

    // Capture JPEG encodée en base64. Renvoie le JSON de la réponse complète.
    public static string Capture(int id, int monitor, int maxWidth, long quality)
    {
        var b = Bounds(monitor);
        if (full == null || full.Width != b.Width || full.Height != b.Height)
        {
            if (full != null) full.Dispose();
            full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb);
        }
        using (var g = Graphics.FromImage(full))
        {
            g.CopyFromScreen(b.X, b.Y, 0, 0, b.Size, CopyPixelOperation.SourceCopy);
            var ci = new CURSORINFO(); ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
            if (GetCursorInfo(ref ci) && ci.flags == 1)
            {
                IntPtr hdc = g.GetHdc();
                DrawIconEx(hdc, ci.pt.X - b.X, ci.pt.Y - b.Y, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
                g.ReleaseHdc(hdc);
            }
        }
        Bitmap output = full;
        if (maxWidth > 0 && b.Width > maxWidth)
        {
            int w = maxWidth;
            int h = (int)Math.Round((double)b.Height * maxWidth / b.Width);
            if (scaled == null || scaled.Width != w || scaled.Height != h)
            {
                if (scaled != null) scaled.Dispose();
                scaled = new Bitmap(w, h, PixelFormat.Format24bppRgb);
            }
            using (var g2 = Graphics.FromImage(scaled))
            {
                g2.InterpolationMode = InterpolationMode.Bilinear;
                g2.PixelOffsetMode = PixelOffsetMode.HighSpeed;
                g2.CompositingQuality = CompositingQuality.HighSpeed;
                g2.DrawImage(full, 0, 0, w, h);
            }
            output = scaled;
        }
        using (var ms = new MemoryStream())
        {
            var ep = new EncoderParameters(1);
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            output.Save(ms, jpegCodec, ep);
            return "{\"id\":" + id + ",\"ok\":true,\"data\":{\"width\":" + output.Width + ",\"height\":" + output.Height +
                   ",\"screenWidth\":" + b.Width + ",\"screenHeight\":" + b.Height + ",\"jpeg\":\"" + Convert.ToBase64String(ms.ToArray()) + "\"}}";
        }
    }

    public static void MoveNormalized(double nx, double ny, int monitor)
    {
        var b = Bounds(monitor);
        nx = Math.Max(0, Math.Min(1, nx)); ny = Math.Max(0, Math.Min(1, ny));
        SetCursorPos(b.X + (int)Math.Round(nx * (b.Width - 1)), b.Y + (int)Math.Round(ny * (b.Height - 1)));
    }

    public static void MoveRelative(int dx, int dy)
    {
        POINT p; GetCursorPos(out p);
        var v = SystemInformation.VirtualScreen;
        int x = Math.Max(v.Left, Math.Min(v.Right - 1, p.X + dx));
        int y = Math.Max(v.Top, Math.Min(v.Bottom - 1, p.Y + dy));
        SetCursorPos(x, y);
    }

    static INPUT Mouse(uint flags, uint data)
    {
        var i = new INPUT(); i.type = INPUT_MOUSE; i.U.mi.dwFlags = flags; i.U.mi.mouseData = data; return i;
    }

    static uint Flag(string button, bool down)
    {
        switch (button)
        {
            case "right": return down ? 0x0008u : 0x0010u;
            case "middle": return down ? 0x0020u : 0x0040u;
            default: return down ? 0x0002u : 0x0004u;
        }
    }

    public static void Button(string button, string action)
    {
        if (action == "down") Send(Mouse(Flag(button, true), 0));
        else if (action == "up") Send(Mouse(Flag(button, false), 0));
        else Send(Mouse(Flag(button, true), 0), Mouse(Flag(button, false), 0));
    }

    public static void Scroll(int dy, int dx)
    {
        if (dy != 0) Send(Mouse(MOUSEEVENTF_WHEEL, unchecked((uint)dy)));
        if (dx != 0) Send(Mouse(MOUSEEVENTF_HWHEEL, unchecked((uint)dx)));
    }

    static bool IsExtended(ushort vk)
    {
        switch (vk)
        {
            case 0x21: case 0x22: case 0x23: case 0x24: case 0x25: case 0x26: case 0x27: case 0x28:
            case 0x2D: case 0x2E: case 0x5B: case 0x5C: case 0x5D: case 0x6F: case 0x90: case 0xA3: case 0xA5:
                return true;
        }
        return false;
    }

    static INPUT Key(ushort vk, bool up)
    {
        var i = new INPUT(); i.type = INPUT_KEYBOARD; i.U.ki.wVk = vk;
        i.U.ki.dwFlags = (up ? KEYEVENTF_KEYUP : 0) | (IsExtended(vk) ? KEYEVENTF_EXTENDEDKEY : 0);
        return i;
    }

    // Combinaison : toutes les touches enfoncées dans l'ordre puis relâchées en sens inverse.
    public static void Combo(int[] vks)
    {
        var list = new INPUT[vks.Length * 2];
        for (int i = 0; i < vks.Length; i++) list[i] = Key((ushort)vks[i], false);
        for (int i = 0; i < vks.Length; i++) list[vks.Length + i] = Key((ushort)vks[vks.Length - 1 - i], true);
        Send(list);
    }

    public static void TypeText(string text)
    {
        foreach (char ch in text)
        {
            if (ch == '\r') continue;
            if (ch == '\n') { Combo(new int[] { 0x0D }); continue; }
            var down = new INPUT(); down.type = INPUT_KEYBOARD; down.U.ki.wScan = ch; down.U.ki.dwFlags = KEYEVENTF_UNICODE;
            var up = new INPUT(); up.type = INPUT_KEYBOARD; up.U.ki.wScan = ch; up.U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            Send(down, up);
        }
    }

    public static void Lock() { LockWorkStation(); }

    static void Send(params INPUT[] inputs)
    {
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Length) throw new Exception("SendInput bloqué (fenêtre administrateur au premier plan ?)");
    }
}
"@

Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing, System.Windows.Forms
[JarvisAgent]::Init()

function Reply($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5))
    [Console]::Out.Flush()
}

[Console]::Out.WriteLine('{"ready":true,"mode":"' + $Mode + '"}')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim() -eq '') { continue }
    $id = 0
    $raw = $null
    try {
        $r = $line | ConvertFrom-Json
        $id = [int]$r.id
        $monitor = if ($null -ne $r.monitor) { [int]$r.monitor } else { 0 }
        switch ($r.cmd) {
            'capture' {
                $mw = if ($r.maxWidth) { [int]$r.maxWidth } else { 1280 }
                $q = if ($r.quality) { [long]$r.quality } else { 55 }
                $raw = [JarvisAgent]::Capture($id, $monitor, $mw, $q)
            }
            'screens' { $raw = '{"id":' + $id + ',"ok":true,"data":' + [JarvisAgent]::Screens() + '}' }
            'move' { [JarvisAgent]::MoveNormalized([double]$r.x, [double]$r.y, $monitor) }
            'moveRel' { [JarvisAgent]::MoveRelative([int]$r.dx, [int]$r.dy) }
            'button' { [JarvisAgent]::Button([string]$r.button, [string]$r.action) }
            'scroll' { [JarvisAgent]::Scroll([int]$r.dy, [int]$r.dx) }
            'combo' { [JarvisAgent]::Combo([int[]]$r.keys) }
            'type' { [JarvisAgent]::TypeText([string]$r.text) }
            'lock' { [JarvisAgent]::Lock() }
            'ping' { }
            default { throw "Commande inconnue : $($r.cmd)" }
        }
        if ($raw) {
            [Console]::Out.WriteLine($raw)
            [Console]::Out.Flush()
        } else {
            Reply @{ id = $id; ok = $true }
        }
    } catch {
        Reply @{ id = $id; ok = $false; error = $_.Exception.Message }
    }
}
