# Only run on a disposable GitHub-hosted Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This install test needs a clean GitHub-hosted Windows runner'
}
$version = (Get-Content ./package.json -Raw | ConvertFrom-Json).version
$installer = (Resolve-Path "./out/BotMeld-Setup-$version-x64.exe").Path
$licenseHash = (Get-FileHash -Algorithm SHA256 ../LICENSE).Hash
$notices = @('BotMeld-LICENSE.txt', 'NOTICES.txt', 'LICENSE', 'LICENSES.chromium.html')
$zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path "./out/BotMeld-$version-windows-x64.zip").Path)
try {
  foreach ($name in $notices) {
    $entry = $zip.GetEntry("BotMeld/$name")
    if (!$entry -or !$entry.Length) { throw "Portable notice missing: $name" }
  }
  $stream = $zip.GetEntry('BotMeld/BotMeld-LICENSE.txt').Open()
  try {
    if ((Get-FileHash -Algorithm SHA256 -InputStream $stream).Hash -ne $licenseHash) {
      throw 'Portable BotMeld license differs from repository'
    }
  } finally { $stream.Dispose() }
} finally { $zip.Dispose() }
$folder = Join-Path $env:LOCALAPPDATA 'Programs\botmeld'
$links = [Environment]::GetFolderPath('Programs')
$paths = @("$folder\BotMeld.exe", "$folder\Uninstall BotMeld.exe", "$folder\resources\app.asar",
           "$folder\resources\app-update.yml", "$folder\Connect.cmd", "$links\BotMeld.lnk", "$links\BotMeld SSH.lnk")
$paths += $notices | ForEach-Object { Join-Path $folder $_ }
if (Test-Path $folder) { throw 'Unexpected existing installation' }

function Invoke-Installer([string]$File) {
  $process = Start-Process -FilePath $File -ArgumentList '/S' -PassThru -Wait
  if ($process.ExitCode -ne 0) { throw "Installer failed with code $($process.ExitCode)" }
}

foreach ($attempt in 1..2) {
  Invoke-Installer $installer
  foreach ($file in $paths) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Installed file missing: $file" }
  }
  if ((Get-FileHash -Algorithm SHA256 "$folder\BotMeld-LICENSE.txt").Hash -ne $licenseHash) {
    throw 'Installed BotMeld license differs from repository'
  }
  $actual = (Get-Item "$folder\BotMeld.exe").VersionInfo.ProductVersion
  if ($actual -ne $version) { throw "Unexpected application version: $actual" }
  if ($env:BOTMELD_WINDOWS_PUBLISHER) {
    foreach ($file in @($installer, "$folder\BotMeld.exe", "$folder\Uninstall BotMeld.exe")) {
      $auth = Get-AuthenticodeSignature $file
      if ($auth.Status -ne 'Valid' -or $auth.SignerCertificate.GetNameInfo('SimpleName', $false) -ne $env:BOTMELD_WINDOWS_PUBLISHER) {
        throw "Untrusted Windows signature: $file"
      }
    }
  }
}
Invoke-Installer "$folder\Uninstall BotMeld.exe"
foreach ($file in $paths) {
  if (Test-Path -LiteralPath $file) { throw "Uninstall left $file" }
}
