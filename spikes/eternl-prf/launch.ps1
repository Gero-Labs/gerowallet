param(
  [Parameter(Mandatory=$true)][string]$Folder,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId,
  [switch]$Resume
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Folder).Path
if ((Split-Path $root -Leaf) -notmatch '^gero-prf-[A-Za-z0-9_-]{6}$') { throw 'Invalid test folder' }
$bin = Join-Path $env:LOCALAPPDATA 'ms-playwright\chromium-1234\chrome-win64\chrome.exe'
$profile = Join-Path $root 'profile'
$ext = Join-Path $root 'extension'
$entry = "chrome-extension://$ExtensionId/index.html"
if ($ExtensionId -eq 'bgpipimickeadkjlklgciifhnalhdjhe') {
  $source = Join-Path $PSScriptRoot '..\..\extension\manifest.json'
  $target = Join-Path $ext 'manifest.json'
  if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
    throw 'Gero development manifest changed'
  }
  if (!(Test-Path -LiteralPath (Join-Path $ext 'eternl-qa\index.html'))) {throw 'Missing Gero test page'}
  $entry = "chrome-extension://$ExtensionId/eternl-qa/index.html"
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
if (-not $Resume) {
  $first = Start-InteractiveGeroCheck $entry
  Write-Output "Isolated browser process $($first.Id) started"
  $first.WaitForExit()
  if ($first.ExitCode -ne 0) {throw 'The first test browser stopped unexpectedly'}
  Write-Output "First browser process has exited"
  Start-Sleep -Seconds 1
}
$second = Start-InteractiveGeroCheck ($entry + '?verify')
Write-Output "Verification browser process $($second.Id) started"
