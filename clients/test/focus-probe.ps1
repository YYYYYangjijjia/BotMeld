param([long]$main, [long]$other, [int]$owner, [int]$hit, [int]$button)
$ErrorActionPreference='Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Only for disposable Windows runners' }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Probe {
 [DllImport("user32.dll")] public static extern IntPtr SendMessageW(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
 [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
'@
foreach ($handle in @($main,$other)) {
  [uint32]$actual=0
  [void][Probe]::GetWindowThreadProcessId($handle,[ref]$actual)
  if ($actual -ne $owner -or (Get-Process -Id $owner).ProcessName -ne 'electron') { throw 'Wrong test window' }
}
function Get-Order {
  $p=[Probe]::GetWindow($main,3)
  for ($i=0; $i -lt 512 -and $p -ne [IntPtr]::Zero; $i++) {
    if ($p.ToInt64() -eq $other) { return 'covered' }
    $p=[Probe]::GetWindow($p,3)
  }
  return 'front'
}
$before=Get-Order
[void][Probe]::SendMessageW($main,0x21,[IntPtr]$main,[IntPtr](($button -shl 16) -bor $hit))
Start-Sleep -Milliseconds 100
"$before -> $(Get-Order)"
