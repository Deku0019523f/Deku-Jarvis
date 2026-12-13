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


# --- Module DEKU VISION : fenêtres, capture de zone avec masquage, signature de changement ---
# Compilé séparément : s'il échouait, la capture et le contrôle distant continueraient de fonctionner.
$visionSource = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class JarvisVision
{
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct VPOINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] struct VCURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public VPOINT pt; }
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref VCURSORINFO ci);
    [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int x, int y, IntPtr icon, int w, int h, int step, IntPtr brush, int flags);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

    static ImageCodecInfo jpeg;
    static string Esc(string s)
    {
        var sb = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < 32) sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static Rectangle FrameRect(IntPtr h)
    {
        RECT r;
        if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(h, out r);
        return new Rectangle(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
    }

    public static string Windows()
    {
        var list = new List<string>();
        IntPtr fg = GetForegroundWindow();
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            int len = GetWindowTextLength(h);
            if (len <= 0) return true;
            int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
            if ((GetWindowLong(h, -20) & 0x80) != 0) return true; // fenêtre outil
            var sb = new StringBuilder(len + 2); GetWindowText(h, sb, sb.Capacity);
            uint pid; GetWindowThreadProcessId(h, out pid);
            string proc = "";
            try { proc = Process.GetProcessById((int)pid).ProcessName; } catch { }
            var r = FrameRect(h);
            list.Add("{\"hwnd\":" + h.ToInt64() + ",\"title\":\"" + Esc(sb.ToString()) + "\",\"process\":\"" + Esc(proc) + "\",\"x\":" + r.X + ",\"y\":" + r.Y + ",\"width\":" + r.Width + ",\"height\":" + r.Height +
                     ",\"minimized\":" + (IsIconic(h) ? "true" : "false") + ",\"maximized\":" + (IsZoomed(h) ? "true" : "false") + ",\"foreground\":" + (h == fg ? "true" : "false") + "}");
            return true;
        }, IntPtr.Zero);
        return "[" + string.Join(",", list.ToArray()) + "]";
    }

    public static string WindowRect(long hwnd)
    {
        var h = new IntPtr(hwnd);
        if (!IsWindow(h)) throw new Exception("Fenêtre introuvable (fermée ?)");
        if (IsIconic(h)) throw new Exception("La fenêtre est réduite");
        var r = FrameRect(h);
        return r.X + "," + r.Y + "," + r.Width + "," + r.Height;
    }

    public static void WindowAction(long hwnd, string action)
    {
        var h = new IntPtr(hwnd);
        if (!IsWindow(h)) throw new Exception("Fenêtre introuvable (fermée ?)");
        switch (action)
        {
            case "focus": if (IsIconic(h)) ShowWindow(h, 9); BringWindowToTop(h); SetForegroundWindow(h); break;
            case "minimize": ShowWindow(h, 6); break;
            case "maximize": ShowWindow(h, 3); break;
            case "restore": ShowWindow(h, 9); break;
            case "close": PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); break;
            default: throw new Exception("Action de fenêtre inconnue : " + action);
        }
    }

    public static void MoveAbs(int x, int y)
    {
        var v = SystemInformation.VirtualScreen;
        SetCursorPos(Math.Max(v.Left, Math.Min(v.Right - 1, x)), Math.Max(v.Top, Math.Min(v.Bottom - 1, y)));
    }

    static Rectangle Clip(int x, int y, int w, int h)
    {
        var r = Rectangle.Intersect(new Rectangle(x, y, w, h), SystemInformation.VirtualScreen);
        if (r.Width < 2 || r.Height < 2) throw new Exception("Zone hors écran");
        return r;
    }

    static string SigOf(Bitmap src)
    {
        using (var small = new Bitmap(32, 18, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBilinear; g.DrawImage(src, 0, 0, 32, 18); }
            var bytes = new byte[32 * 18];
            for (int yy = 0; yy < 18; yy++)
                for (int xx = 0; xx < 32; xx++)
                {
                    var c = small.GetPixel(xx, yy);
                    bytes[yy * 32 + xx] = (byte)((c.R * 30 + c.G * 59 + c.B * 11) / 100);
                }
            return Convert.ToBase64String(bytes);
        }
    }

    public static string Signature(int x, int y, int w, int h)
    {
        var r = Clip(x, y, w, h);
        using (var bmp = new Bitmap(r.Width, r.Height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(r.X, r.Y, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
            return SigOf(bmp);
        }
    }

    // Capture d'une zone absolue (écran, fenêtre) ; `masks` = suite de x,y,w,h absolus à noircir.
    public static string Capture(int id, int x, int y, int w, int h, int maxWidth, long quality, int[] masks, bool cursor)
    {
        if (jpeg == null) foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpeg = c;
        var r = Clip(x, y, w, h);
        using (var full = new Bitmap(r.Width, r.Height, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(full)) g.CopyFromScreen(r.X, r.Y, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
            string sig = SigOf(full);
            int masked = 0;
            using (var g = Graphics.FromImage(full))
            {
                if (masks != null)
                    for (int i = 0; i + 3 < masks.Length; i += 4)
                    {
                        var m = Rectangle.Intersect(new Rectangle(masks[i], masks[i + 1], masks[i + 2], masks[i + 3]), r);
                        if (m.Width <= 0 || m.Height <= 0) continue;
                        g.FillRectangle(Brushes.Black, m.X - r.X, m.Y - r.Y, m.Width, m.Height);
                        masked++;
                    }
                if (cursor)
                {
                    var ci = new VCURSORINFO(); ci.cbSize = Marshal.SizeOf(typeof(VCURSORINFO));
                    if (GetCursorInfo(ref ci) && ci.flags == 1)
                    {
                        IntPtr hdc = g.GetHdc();
                        DrawIconEx(hdc, ci.pt.X - r.X, ci.pt.Y - r.Y, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
                        g.ReleaseHdc(hdc);
                    }
                }
            }
            Bitmap output = full; Bitmap scaled = null;
            try
            {
                if (maxWidth > 0 && r.Width > maxWidth)
                {
                    int ow = maxWidth, oh = (int)Math.Round((double)r.Height * maxWidth / r.Width);
                    scaled = new Bitmap(ow, oh, PixelFormat.Format24bppRgb);
                    using (var g2 = Graphics.FromImage(scaled)) { g2.InterpolationMode = InterpolationMode.HighQualityBilinear; g2.DrawImage(full, 0, 0, ow, oh); }
                    output = scaled;
                }
                using (var ms = new MemoryStream())
                {
                    var ep = new EncoderParameters(1);
                    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                    output.Save(ms, jpeg, ep);
                    return "{\"id\":" + id + ",\"ok\":true,\"data\":{\"width\":" + output.Width + ",\"height\":" + output.Height + ",\"regionX\":" + r.X + ",\"regionY\":" + r.Y +
                           ",\"regionWidth\":" + r.Width + ",\"regionHeight\":" + r.Height + ",\"masked\":" + masked + ",\"sig\":\"" + sig + "\",\"jpeg\":\"" + Convert.ToBase64String(ms.ToArray()) + "\"}}";
                }
            }
            finally { if (scaled != null) scaled.Dispose(); }
        }
    }
}
"@
$visionOk = $true
try { Add-Type -TypeDefinition $visionSource -ReferencedAssemblies System.Drawing, System.Windows.Forms } catch { $visionOk = $false; $visionError = $_.Exception.Message }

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
            'windows' { if (-not $visionOk) { throw "Module vision indisponible : $visionError" }; $raw = '{"id":' + $id + ',"ok":true,"data":' + [JarvisVision]::Windows() + '}' }
            'windowRect' { if (-not $visionOk) { throw "Module vision indisponible : $visionError" }; $raw = '{"id":' + $id + ',"ok":true,"data":"' + [JarvisVision]::WindowRect([long]$r.hwnd) + '"}' }
            'window' { if (-not $visionOk) { throw "Module vision indisponible : $visionError" }; [JarvisVision]::WindowAction([long]$r.hwnd, [string]$r.action) }
            'moveAbs' { if (-not $visionOk) { throw "Module vision indisponible : $visionError" }; [JarvisVision]::MoveAbs([int]$r.x, [int]$r.y) }
            'signature' { if (-not $visionOk) { throw "Module vision indisponible : $visionError" }; $raw = '{"id":' + $id + ',"ok":true,"data":"' + [JarvisVision]::Signature([int]$r.x, [int]$r.y, [int]$r.w, [int]$r.h) + '"}' }
            'vcapture' {
                if (-not $visionOk) { throw "Module vision indisponible : $visionError" }
                $mw = if ($r.maxWidth) { [int]$r.maxWidth } else { 1280 }
                $q = if ($r.quality) { [long]$r.quality } else { 70 }
                $masks = if ($r.masks) { [int[]]@($r.masks) } else { [int[]]@() }
                $raw = [JarvisVision]::Capture($id, [int]$r.x, [int]$r.y, [int]$r.w, [int]$r.h, $mw, $q, $masks, [bool]$r.cursor)
            }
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
