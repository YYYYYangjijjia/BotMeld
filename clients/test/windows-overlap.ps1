param([int]$Peer, [long]$Target, [int]$Owner, [long]$Left, [long]$Right, [int]$PeerOne, [int]$PeerTwo)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'Requires an isolated Windows runner'
}
Add-Type -AssemblyName System.Windows.Forms
if ($Peer) {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "BotMeld overlap fixture $Peer"
  $form.StartPosition = 'Manual'
  $form.SetBounds(310 + $Peer * 50, 40 + $Peer * 40, 410, 360)
  $form.add_Shown({ [Console]::WriteLine($form.Handle.ToInt64()) })
  [System.Windows.Forms.Application]::Run($form)
  exit
}

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Order {
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, int action);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern int GetWindowLongW(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, int flags);
  [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr h, int msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
function Assert-Window([long]$handle, [int]$expected) {
  [uint32]$actual=0
  [void][Order]::GetWindowThreadProcessId($handle,[ref]$actual)
  if (!$actual -or $actual -ne $expected) { throw 'Test window no longer available' }
}
function Get-CoverCount {
  $p = [Order]::GetWindow($Target,3)
  $n = 0
  for ($i=0; $p -ne [IntPtr]::Zero; $i++) {
    if ($i -ge 1024) { throw 'Unstable Z order' }
    if ($p.ToInt64() -in @($Left,$Right)) { $n++ }
    $p = [Order]::GetWindow($p,3)
  }
  return $n
}
while ($line = [Console]::ReadLine()) {
  Assert-Window $Target $Owner
  Assert-Window $Left $PeerOne
  Assert-Window $Right $PeerTwo
  switch ($line) {
    'cover' {
      foreach ($h in @($Left,$Right)) {
        if (![Order]::SetWindowPos($h,0,0,0,0,0,3)) { throw 'Cannot raise peer' }
        [void][Order]::SetForegroundWindow($h)
      }
    }
    'behind' {
      # Same placement as floating behind a non-topmost shell anchor.
      # Use only the test's own ordinary window, never the real taskbar.
      if (![Order]::SetWindowPos($Target,$Left,0,0,0,0,19)) { throw 'Cannot position fixture' }
    }
    'caption' { [void][Order]::SendMessageW($Target,0x21,$Target,0xa10002) }
    'body' { [void][Order]::SendMessageW($Target,0x21,$Target,0x2010001) }
    'read' {}
    default { throw 'Unknown test action' }
  }
  Start-Sleep -Milliseconds 100
  $result = @{
    covered = Get-CoverCount
    pinned = [bool]([Order]::GetWindowLongW($Target,-20) -band 8)
    foreground = [Order]::GetForegroundWindow().ToInt64() -eq $Target
  }
  [Console]::WriteLine(($result | ConvertTo-Json -Compress))
}
