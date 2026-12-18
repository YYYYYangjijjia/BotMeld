@echo off
setlocal
cd /d "%~dp0"
if not exist "BotMeld.exe" (
  echo Please extract the entire BotMeld folder first.
  pause
  exit /b 1
)
echo Use an existing SSH host alias or user@host for your BotMeld Linux server.
echo Keep this window open. To leave a running tmux server, press Ctrl+B then D.
cd /d "%USERPROFILE%"
start "" "%~dp0BotMeld.exe"
powershell.exe -NoLogo -NoProfile -Command ^
  "$ErrorActionPreference='Stop'; $file=Join-Path $env:APPDATA 'BotMeld/ssh.json';" ^
  "$config=$null; $prompt='SSH host'; $validHost='\A[A-Za-z0-9_][A-Za-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9.-]*)?\z';" ^
  "if (Test-Path -LiteralPath $file) {" ^
  "  try { $config=Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json } catch { throw 'Cannot read BotMeld/ssh.json' };" ^
  "  if ($config.host -isnot [string] -or $config.host -cnotmatch $validHost) {throw 'Invalid SSH profile host'};" ^
  "  $prompt+=' ['+$config.host+']';" ^
  "};" ^
  "$target=Read-Host $prompt; $bin=$null;" ^
  "if ($config -and !$target) { $target=$config.host; $dir=$config.serverDir; $bin=$config.path } else {" ^
  "  if ($target -cnotmatch $validHost) { throw 'Enter an SSH alias or user@host.' };" ^
  "  $dir=Read-Host 'Absolute server directory (e.g. /srv/botmeld/server) or @running for an existing BotMeld tmux session';" ^
  "};" ^
  "if ($dir -isnot [string] -or $dir -cnotmatch '\A(?:/[A-Za-z0-9_./+-]+|@running)\z') { throw 'Invalid server directory' };" ^
  "$launch='npm run desktop';" ^
  "if ($null -ne $bin) {" ^
  "  if ($bin -isnot [string] -or $bin -cnotmatch '\A/[A-Za-z0-9_./+-]+(?::/[A-Za-z0-9_./+-]+)*\z') { throw 'Invalid server PATH' };" ^
  "  $launch='env PATH='+$bin+' '+$launch;" ^
  "};" ^
  "$command=if ($dir -ceq '@running') { 'tmux -L botmeld attach-session -t =server' } else { 'cd '+$dir+' && '+$launch };" ^
  "ssh.exe -t -o ExitOnForwardFailure=yes -L 127.0.0.1:47380:127.0.0.1:47380 $target $command; exit $LASTEXITCODE"
if errorlevel 1 pause
