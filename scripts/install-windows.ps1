<#
  AI-ST-GXWorks3 Windows installer
  - Uses portable Node.js in .\runtime\node if present
  - Otherwise uses system Node.js 22.6+
  - Otherwise downloads Node.js zip (or uses -Offline / -NodeZip)
  - Creates desktop + Start Menu shortcuts
#>
[CmdletBinding()]
param(
  [string]$NodeVersion = '22.19.0',
  [switch]$Offline,
  [string]$NodeZip = '',
  [switch]$NoShortcut
)

$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
  Write-Error 'This installer is for Windows only.'
  exit 1
}

$Root = Split-Path -Parent $PSScriptRoot
$Runtime = Join-Path $Root 'runtime'
$Portable = Join-Path $Runtime 'node'
$PortableExe = Join-Path $Portable 'node.exe'

function Test-Node([string]$exe) {
  if (-not $exe -or -not (Test-Path $exe)) { return $false }
  try { $v = & $exe --version 2>$null } catch { return $false }
  if ($v -notmatch '^v(\d+)\.(\d+)\.(\d+)') { return $false }
  $major = [int]$Matches[1]
  $minor = [int]$Matches[2]
  Write-Host "  found Node.js $v : $exe"
  return ($major -gt 22 -or ($major -eq 22 -and $minor -ge 6))
}

function Get-SystemNode {
  try {
    $cmd = Get-Command node -ErrorAction Stop
    return $cmd.Source
  } catch {
    return $null
  }
}

Write-Host ''
Write-Host '=== AI-ST-GXWorks3 installer ===' -ForegroundColor Cyan
Write-Host "Root: $Root"

$NodeExe = $null
if (Test-Node $PortableExe) {
  $NodeExe = $PortableExe
} else {
  if (Test-Path $PortableExe) {
    $bad = "$Portable.broken-" + (Get-Date -Format 'yyyyMMddHHmmss')
    Move-Item -Path $Portable -Destination $bad
    Write-Warning "Existing runtime is not usable; moved to $bad"
  }
  $systemNode = Get-SystemNode
  if ($systemNode -and (Test-Node $systemNode)) {
    $NodeExe = $systemNode
    Write-Host '  using system Node.js (portable runtime not installed)'
  }
}

if (-not $NodeExe) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }
  $folder = "node-v$NodeVersion-$arch"
  $url = "https://nodejs.org/dist/v$NodeVersion/$folder.zip"
  $zip = $NodeZip

  if (-not $zip) {
    $candidates = @()
    if (Test-Path $Runtime) {
      $candidates = Get-ChildItem -Path $Runtime -Filter 'node-v*-win-*.zip' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending
    }
    if ($candidates.Count -gt 0) { $zip = $candidates[0].FullName }
  }

  if (-not $zip) {
    if ($Offline) {
      Write-Error "Offline mode: put a Node.js Windows zip in $Runtime (or pass -NodeZip <path>)."
      exit 1
    }
    Write-Host "  downloading Node.js $NodeVersion ($arch)..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $zip = Join-Path $env:TEMP "$folder.zip"
    try {
      Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
    } catch {
      Write-Host ''
      Write-Host 'Download failed. Manual options:' -ForegroundColor Yellow
      Write-Host "  1) Download $url"
      Write-Host "  2) Put the zip in $Runtime"
      Write-Host "  3) Run: install.cmd -Offline"
      Write-Host '  4) Or install Node.js 22.6+ from https://nodejs.org/'
      exit 1
    }
  }

  if (-not (Test-Path $zip)) {
    Write-Error "Node zip not found: $zip"
    exit 1
  }

  Write-Host "  extracting $zip ..."
  New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
  $staging = Join-Path $Runtime ("_extract_" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $staging | Out-Null
  Expand-Archive -Path $zip -DestinationPath $staging -Force
  $extracted = Get-ChildItem -Path $staging -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'node.exe') } | Select-Object -First 1
  if (-not $extracted) {
    Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
    Write-Error 'Node zip does not contain node.exe.'
    exit 1
  }
  if (Test-Path $Portable) {
    $backup = "$Portable.bak-" + (Get-Date -Format 'yyyyMMddHHmmss')
    Move-Item -Path $Portable -Destination $backup
    Write-Host "  previous runtime moved to $backup"
  }
  Move-Item -Path $extracted.FullName -Destination $Portable
  Remove-Item -Recurse -Force $staging -ErrorAction SilentlyContinue
  if ($zip -like (Join-Path $env:TEMP '*')) {
    Remove-Item -Force $zip -ErrorAction SilentlyContinue
  }

  if (-not (Test-Node $PortableExe)) {
    Write-Error 'Portable Node.js install failed.'
    exit 1
  }
  $NodeExe = $PortableExe
}

# Quick CLI smoke test
Write-Host '  running CLI smoke test...'
$launcher = Join-Path $Root 'launcher.cmd'
$smoke = & $env:ComSpec /c "`"$launcher`" ai path" 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-Error "CLI smoke test failed: $smoke"
  exit 1
}
Write-Host '  CLI OK' -ForegroundColor Green

if (-not $NoShortcut) {
  Write-Host '  creating shortcuts...'
  $ws = New-Object -ComObject WScript.Shell
  $entry = Join-Path $Root 'AI-ST-GXWorks3.exe'
  if (-not (Test-Path $entry)) { $entry = $launcher }

  $desktop = [Environment]::GetFolderPath('Desktop')
  $lnk = $ws.CreateShortcut((Join-Path $desktop 'AI-ST-GXWorks3.lnk'))
  $lnk.TargetPath = $entry
  $lnk.WorkingDirectory = $Root
  $lnk.IconLocation = "$env:SystemRoot\System32\shell32.dll,13"
  $lnk.Description = 'AI-assisted GX Works3 ST workbench'
  $lnk.Save()

  $startDir = Join-Path ([Environment]::GetFolderPath('Programs')) 'AI-ST-GXWorks3'
  New-Item -ItemType Directory -Force -Path $startDir | Out-Null
  foreach ($item in @(
      @{ Name = 'AI-ST-GXWorks3'; Target = $entry },
      @{ Name = 'AI Setup'; Target = (Join-Path $Root 'ai-setup.cmd') },
      @{ Name = 'AI Test'; Target = (Join-Path $Root 'ai-test.cmd') }
    )) {
    $s = $ws.CreateShortcut((Join-Path $startDir ($item.Name + '.lnk')))
    $s.TargetPath = $item.Target
    $s.WorkingDirectory = $Root
    $s.IconLocation = "$env:SystemRoot\System32\shell32.dll,13"
    $s.Save()
  }
}

Write-Host ''
Write-Host 'Install OK.' -ForegroundColor Green
if ($NodeExe -eq $PortableExe) {
  Write-Host "Portable Node: $PortableExe"
} else {
  Write-Host "System Node: $NodeExe"
}
Write-Host 'Next steps:'
Write-Host '  1) Run ai-setup.cmd and paste your API key'
Write-Host '  2) Run ai-test.cmd'
Write-Host '  3) Run launcher.cmd (or desktop shortcut) for CLI help'
Write-Host ''
exit 0
