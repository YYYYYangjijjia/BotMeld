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
$defaultFolder = Join-Path $env:LOCALAPPDATA 'Programs\botmeld'
$links = [Environment]::GetFolderPath('Programs')
if (Test-Path $defaultFolder) { throw 'Unexpected existing installation' }

function Invoke-Installer([string]$File, [string]$Options = '/S') {
  Write-Host "Running $File $Options"
  $process = Start-Process -FilePath $File -ArgumentList $Options -PassThru -Wait
  if ($process.ExitCode -ne 0) { throw "Installer failed with code $($process.ExitCode)" }
}

function Assert-Shortcut([string]$Name, [string]$Expected) {
  # Read Unicode shell links without retaining handles across an uninstall.
  $shell = New-Object -ComObject Shell.Application
  $menu = $item = $null
  try {
    $menu = $shell.NameSpace($links)
    $item = $menu.ParseName($Name)
    $target = $item.ExtendedProperty('System.Link.TargetParsingPath')
    Write-Host "$Name -> $target (expected $Expected)"
    if (!$target -or !(Test-Path -LiteralPath $target -PathType Leaf) -or
        (Get-Item -LiteralPath $target).FullName -ne (Get-Item -LiteralPath $Expected).FullName) {
      throw "Incorrect target for $Name"
    }
  } finally {
    foreach ($obj in @($item, $menu, $shell)) {
      if ($null -ne $obj -and [Runtime.InteropServices.Marshal]::IsComObject($obj)) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($obj)
      }
    }
  }
}

function Assert-Installation([string]$folder) {
  $paths = @("$folder\BotMeld.exe", "$folder\Uninstall BotMeld.exe", "$folder\resources\app.asar",
             "$folder\resources\app-update.yml", "$folder\Connect.cmd", "$links\BotMeld.lnk")
  $paths += $notices | ForEach-Object { Join-Path $folder $_ }
  foreach ($file in $paths) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Installed file missing: $file" }
  }
  Assert-Shortcut 'BotMeld.lnk' "$folder\BotMeld.exe"
  if (Test-Path "$links\BotMeld SSH.lnk") { throw 'Legacy SSH shortcut still present' }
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
function Remove-Installation([string]$folder) {
  Invoke-Installer "$folder\Uninstall BotMeld.exe"
  foreach ($file in @($folder, "$links\BotMeld.lnk", "$links\BotMeld SSH.lnk")) {
    if (Test-Path -LiteralPath $file) { throw "Uninstall left $file" }
  }
}

# Exercise the transition from the original one-click installer on official builds.
if ($env:BOTMELD_RELEASE_REPOSITORY -eq 'YYYYYangjijjia/BotMeld') {
  $old = Join-Path $env:RUNNER_TEMP 'BotMeld-Setup-0.2.3-x64.exe'
  Invoke-WebRequest "https://github.com/$env:BOTMELD_RELEASE_REPOSITORY/releases/download/v0.2.3/BotMeld-Setup-0.2.3-x64.exe" -OutFile $old -MaximumRetryCount 3
  if ((Get-FileHash $old -Algorithm SHA256).Hash -ne '605655b6c869148d4bbfb17edf999b5f07aa080bdeb11bc57f0bae6741c8f5a6') {
    throw 'Unexpected baseline installer'
  }
  Invoke-Installer $old
  if ((Get-Item "$defaultFolder\BotMeld.exe").VersionInfo.ProductVersion -ne '0.2.3') { throw 'Missing baseline' }
} else {
  Invoke-Installer $installer
}
Invoke-Installer $installer '--updated /S'
Assert-Installation $defaultFolder
Remove-Installation $defaultFolder

# /D must be the final argument, without quotes, even for paths with spaces.
$parent = Join-Path $env:RUNNER_TEMP 'BotMeld test 安装'
$customFolder = Join-Path $parent 'BotMeld'
New-Item -ItemType Directory -Path $parent | Out-Null
$sentinel = Join-Path $parent 'keep.txt'
Set-Content -LiteralPath $sentinel 'unrelated'
Start-Process -FilePath $installer -ArgumentList "/S /D=$parent" -Wait
if ((Test-Path "$parent\BotMeld.exe") -or (Test-Path $defaultFolder)) { throw 'Adopted a non-empty folder' }
# Exercise an actual 0.2.5-to-current update in the chosen folder too.
if ($env:BOTMELD_RELEASE_REPOSITORY -eq 'YYYYYangjijjia/BotMeld') {
  Invoke-Installer $installer "/S /D=$customFolder"
  Assert-Installation $customFolder
  Remove-Installation $customFolder
  $previous = Join-Path $env:RUNNER_TEMP 'BotMeld-Setup-0.2.5-x64.exe'
  Invoke-WebRequest "https://github.com/$env:BOTMELD_RELEASE_REPOSITORY/releases/download/v0.2.5/BotMeld-Setup-0.2.5-x64.exe" -OutFile $previous -MaximumRetryCount 3
  if ((Get-FileHash $previous -Algorithm SHA256).Hash -ne 'f8d250abc43924b237328135ccae98d06204a5151dcf2d7d1b315d4e010bd677') {
    throw 'Unexpected prior installer'
  }
  Invoke-Installer $previous "/S /D=$customFolder"
  if ((Get-Item "$customFolder\BotMeld.exe").VersionInfo.ProductVersion -ne '0.2.5') { throw 'Missing prior custom install' }
} else {
  Invoke-Installer $installer "/S /D=$customFolder"
}
Invoke-Installer $installer '--updated /S'
Assert-Installation $customFolder
if (Test-Path $defaultFolder) { throw 'Update reverted to default folder' }
Remove-Installation $customFolder
if ((Get-Content -LiteralPath $sentinel) -ne 'unrelated') { throw 'Parent data lost' }
Write-Host 'Verified upgrade, custom directory, shortcuts, silent update and removal'
