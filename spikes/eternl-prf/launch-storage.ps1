param(
  [Parameter(Mandatory=$true)][string]$Folder,
  [string]$TestExport,
  [switch]$Resume
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Folder).Path
if ((Split-Path $root -Leaf) -notmatch '^gero-storage-[A-Za-z0-9_-]{6}$' -or
    (Split-Path $root -Parent) -ne [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')) { throw 'Invalid staging folder' }
$bin = Join-Path $env:LOCALAPPDATA 'ms-playwright\chromium-1234\chrome-win64\chrome.exe'
$profile = Join-Path $root 'profile'
$ext = Join-Path $root 'extension'
$results = Join-Path $root 'results'
$entry = 'chrome-extension://bgpipimickeadkjlklgciifhnalhdjhe/index.html#/welcome?eternlCheck=1'
if (!$Resume) {
  if (!$TestExport -or (Test-Path -LiteralPath $profile)) {throw 'Expected a new, isolated profile and a disposable test file'}
  node (Join-Path $PSScriptRoot 'stage-storage.cjs') $root $TestExport
  if ($LASTEXITCODE -ne 0) {throw 'Staging failed'}
  $default = Join-Path $profile 'Default'
  [void][IO.Directory]::CreateDirectory($default)
  [void][IO.Directory]::CreateDirectory($results)
  $preferences = @{
    credentials_enable_service=$false
    profile=@{password_manager_enabled=$false}
    autofill=@{profile_enabled=$false;credit_card_enabled=$false}
    download=@{default_directory=$results;prompt_for_download=$false}
    browser=@{check_default_browser=$false}
  }
  [IO.File]::WriteAllText((Join-Path $default 'Preferences'),($preferences | ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
} elseif (!(Test-Path -LiteralPath $profile)) { throw 'Missing isolated profile' }
$manifest=Get-Content -LiteralPath (Join-Path $ext 'manifest.json') -Raw | ConvertFrom-Json
if ($manifest.name -ne 'Gero Dashboard' -or $manifest.content_security_policy.extension_pages -notmatch "connect-src 'self';") {
  throw 'The Gero offline policy is missing'
}
$flags = @(
  "--user-data-dir=`"$profile`""
  "--disable-extensions-except=`"$ext`""
  "--load-extension=`"$ext`""
  '--no-first-run'
  '--no-default-browser-check'
  '--disable-sync'
  '--disable-background-networking'
  '--disable-background-mode'
  '--disable-component-update'
  '--disable-breakpad'
  '--disable-crash-reporter'
  '--disable-session-crashed-bubble'
  '--proxy-server=http://127.0.0.1:9'
  '--proxy-bypass-list=<-loopback>'
  '--host-resolver-rules="MAP * ~NOTFOUND"'
  '--new-window'
)
function Start-InteractiveGeroCheck([string]$Page) {
  # User-facing test only. No automation, remote debugging, traces, or screenshots.
  Start-Process -FilePath $bin -ArgumentList ($flags + @($Page)) -WindowStyle Normal -PassThru
}

if (!$Resume) {
  $first=Start-InteractiveGeroCheck $entry
  Write-Output "First test process started, PID $($first.Id)"
  $first.WaitForExit()
  Write-Output "First test process exited, status $($first.ExitCode)"
  if ($first.ExitCode -ne 0) {throw 'Test window exited unexpectedly'}
  Start-Sleep -Seconds 1
}
$second=Start-InteractiveGeroCheck $entry
Write-Output "Second test process started, PID $($second.Id)"
