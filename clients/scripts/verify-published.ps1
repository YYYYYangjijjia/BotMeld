# Run only on an empty, disposable Windows runner, after publishing a stable release.
# No test feed, device pairing, signing key or release write access is required.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows' -or
    $env:GITHUB_REPOSITORY -ne 'YYYYYangjijjia/BotMeld' -or $env:GITHUB_EVENT_NAME -ne 'workflow_dispatch') {
  throw 'Requires a manually requested run on the official GitHub-hosted Windows runner'
}
$version = (Get-Content "$PSScriptRoot/../package.json" -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$' -or [version]$version -le [version]'0.3.26') {
  throw 'Check out the new stable release before running this test'
}
$name = "BotMeld-Setup-$version-x64.exe"
$release = Invoke-RestMethod "https://api.github.com/repos/$env:GITHUB_REPOSITORY/releases/latest" -MaximumRetryCount 2
$asset = @($release.assets | Where-Object { $_.name -eq $name })
if ($release.tag_name -ne "v$version" -or $asset.Count -ne 1 -or $asset[0].digest -notmatch '^sha256:[0-9a-f]{64}$') {
  throw 'The public release does not match this checkout'
}
$parent = Join-Path $env:RUNNER_TEMP 'BotMeld 更新测试'
$folder = Join-Path $parent 'BotMeld'
$cache = Join-Path $env:LOCALAPPDATA 'botmeld-updater'
$pending = Join-Path $cache 'pending'
$app = Join-Path $folder 'BotMeld.exe'
$previous = Join-Path $env:RUNNER_TEMP 'BotMeld-Setup-0.3.26-x64.exe'
foreach ($path in @($parent, $cache, $previous, "$env:APPDATA/BotMeld", "$env:LOCALAPPDATA/Programs/botmeld")) {
  if (Test-Path -LiteralPath $path) { throw 'Unexpected existing installation, profile or cache' }
}
Invoke-WebRequest "https://github.com/$env:GITHUB_REPOSITORY/releases/download/v0.3.26/BotMeld-Setup-0.3.26-x64.exe" -OutFile $previous -MaximumRetryCount 3
if ((Get-FileHash $previous -Algorithm SHA256).Hash -ne '2e8dbad72b155bd96b3d22ad5e43791067ebd0e4444d5351ed60f5534445e1c2') {
  throw 'Unexpected baseline installer'
}
function Invoke-BotMeldInstaller([string]$File, [string]$Options) {
  $proc = Start-Process -FilePath $File -ArgumentList $Options -PassThru -Wait
  if ($proc.ExitCode -ne 0) { throw "Installer failed with code $($proc.ExitCode)" }
}
New-Item -ItemType Directory -Path $parent | Out-Null
Invoke-BotMeldInstaller $previous "/S /D=$folder"
if ((Get-Item $app).VersionInfo.ProductVersion -ne '0.3.26' -or (Test-Path $pending)) {
  throw 'Expected a fresh 0.3.26 installation'
}
Write-Host "Launching the installed 0.3.26 client and waiting for its own download of $name"
$client = Start-Process -FilePath $app -PassThru
$receipt = Join-Path $pending 'update-info.json'
$download = Join-Path $pending $name
$timer = [Diagnostics.Stopwatch]::StartNew()
while (!(Test-Path -LiteralPath $receipt)) {
  if ($client.HasExited) { throw 'Client exited before downloading the update' }
  if ($timer.Elapsed.TotalSeconds -gt 240) { throw 'Timed out waiting for the public update' }
  Start-Sleep -Seconds 2
}
$info = Get-Content $receipt -Raw | ConvertFrom-Json
$hash = [Convert]::FromHexString((Get-FileHash $download -Algorithm SHA512).Hash)
if ($info.fileName -ne $name -or $info.sha512 -cne [Convert]::ToBase64String($hash) -or
    (Get-Item $download).Length -ne $asset[0].size -or
    "sha256:$((Get-FileHash $download -Algorithm SHA256).Hash)" -ne $asset[0].digest) {
  throw 'Downloaded installer differs from the public asset or update receipt'
}
Write-Host "Verified automatic download, cache receipt and public digest in $([int]$timer.Elapsed.TotalSeconds) seconds"
$client.Refresh()
if (!$client.CloseMainWindow() -or !$client.WaitForExit(15000)) { throw 'Client failed to close normally' }
if ((Get-Item $app).VersionInfo.ProductVersion -ne '0.3.26') { throw 'Client installed without confirmation' }
Invoke-BotMeldInstaller $download '--updated /S'
if ((Get-Item $app).VersionInfo.ProductVersion -ne $version) { throw 'In-place upgrade failed' }
Write-Host "Verified the downloaded installer upgraded 0.3.26 to $version in the original folder"
Invoke-BotMeldInstaller "$folder/Uninstall BotMeld.exe" '/S'
