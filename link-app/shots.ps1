# Opens every screen on sample data and photographs it (the window only), at the normal and at the smallest size.
param([string]$exe, [string]$out)
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public class W {
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Rt, B; }
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out R r, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
}
'@
[void][W]::SetProcessDPIAware()
New-Item -ItemType Directory -Force $out | Out-Null
$bad = 0
foreach ($size in '900x640', '640x480') {
  foreach ($s in 'connect','choose','permissions','now','projects','messages','settings','offline','paused','refused','noclaude','auto','empty','loading','stopped','ask','log','setup','setup-new','uninstall','requests') {
    if ($size -eq '640x480' -and $s -in 'paused','refused','auto','loading','stopped') { continue }
    $env:CCC_LINK_SIZE = if ($s -in 'settings', 'requests' -and $size -eq '900x640') { '900x730' } else { $size }
    $p = Start-Process $exe -ArgumentList '--demo', $s -PassThru
    for ($i = 0; $i -lt 60 -and -not $p.HasExited -and $p.MainWindowHandle -eq 0; $i++) { Start-Sleep -Milliseconds 100; $p.Refresh() }
    if ($p.HasExited -or $p.MainWindowHandle -eq 0) { "NO WINDOW: $s"; $bad++; continue }
    [void][W]::SetWindowPos($p.MainWindowHandle, [IntPtr]::Zero, 4, 4, 0, 0, 1); [void][W]::SetForegroundWindow($p.MainWindowHandle)
    Start-Sleep -Milliseconds 900
    $r = New-Object W+R; [void][W]::DwmGetWindowAttribute($p.MainWindowHandle, 9, [ref]$r, 16)
    $b = New-Object System.Drawing.Bitmap ($r.Rt - $r.L), ($r.B - $r.T)
    $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($r.L, $r.T, 0, 0, $b.Size); $b.Save("$out\$size-$s.png"); $g.Dispose(); $b.Dispose()
    $p.Refresh(); if ($s -eq 'now') { "window open: $([int]($p.WorkingSet64/1MB)) MB, private $([int]($p.PrivateMemorySize64/1MB)) MB, cpu $([math]::Round($p.CPU, 2)) s" }
    if ($s -eq 'now' -and $size -eq '900x640') {
      $c = $p.CPU; Start-Sleep 10; $p.Refresh(); "idle for 10 s: $([math]::Round($p.CPU - $c, 3)) s of cpu"
      [void]$p.CloseMainWindow(); if (-not $p.WaitForExit(5000)) { 'CLOSING THE WINDOW DID NOT END IT'; $bad++ } else { 'closing the window ends it' }
    }
    if (-not $p.HasExited) { Stop-Process $p }
  }
}
exit $bad
