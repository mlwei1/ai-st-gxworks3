<#
  Build a Windows release zip for end users.
  Usage:
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-release.ps1
    powershell ... -WithPortableNode
#>
[CmdletBinding()]
param(
  [string]$Version = '',
  [string]$OutDir = 'release',
  [switch]$WithPortableNode
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot

if (-not $Version) {
  $pkgPath = Join-Path $Root 'package.json'
  $pkg = [IO.File]::ReadAllText($pkgPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
  $Version = $pkg.version
}

$ReleaseRoot = Join-Path $Root $OutDir
$StageName = "ai-st-gxworks3-$Version-win"
$Stage = Join-Path $ReleaseRoot $StageName
$Zip = Join-Path $ReleaseRoot "$StageName.zip"

Write-Host "Building $Zip"

if (Test-Path $Stage) { Remove-Item -Recurse -Force $Stage }
if (Test-Path $Zip) { Remove-Item -Force $Zip }
New-Item -ItemType Directory -Force -Path $Stage | Out-Null

$items = @(
  'src', 'templates', 'specs', 'profiles', 'bench', 'examples', 'docs', 'tools',
  'scripts',
  'README.md', 'CHANGELOG.md', 'LICENSE', 'package.json',
  'launcher.cmd', 'install.cmd', 'ai-setup.cmd', 'ai-test.cmd', 'ai-status.cmd'
)

foreach ($item in $items) {
  $src = Join-Path $Root $item
  if (Test-Path $src) {
    Copy-Item -Path $src -Destination $Stage -Recurse -Force
  } else {
    Write-Warning "missing: $item"
  }
}

# Keep the release small: docs/RAG PDFs and evidence screenshots are for developers.
foreach ($exclude in @('docs\RAG', 'docs\evidence', 'tools\.cache')) {
  $p = Join-Path $Stage $exclude
  if (Test-Path $p) { Remove-Item -Recurse -Force $p }
}

# Do not ship local config/secrets/artifacts.
foreach ($exclude in @('.ai-st-gxworks3', 'config\ai.json', 'out', 'cases', 'runtime')) {
  $p = Join-Path $Stage $exclude
  if (Test-Path $p) { Remove-Item -Recurse -Force $p }
}

if ($WithPortableNode) {
  $node = Join-Path $Root 'runtime\node'
  if (Test-Path (Join-Path $node 'node.exe')) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Stage 'runtime') | Out-Null
    Copy-Item -Path $node -Destination (Join-Path $Stage 'runtime\node') -Recurse -Force
    Write-Host '  included portable Node.js runtime'
  } else {
    Write-Warning 'Portable Node not found at runtime\node; run install.cmd first or omit -WithPortableNode.'
  }
}

# Build the Windows entry-point exe (small C# launcher; requires .NET Framework csc).
$launcherCs = Join-Path $Root 'scripts\gui-launcher.cs'
$cscCandidates = @(
  (Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  (Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe')
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($csc -and (Test-Path $launcherCs)) {
  $exe = Join-Path $Stage 'AI-ST-GXWorks3.exe'
  & $csc -nologo -target:winexe -optimize+ "-out:$exe" -reference:System.Windows.Forms.dll -reference:System.Drawing.dll $launcherCs | Out-Null
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $exe)) {
    Write-Warning 'failed to build AI-ST-GXWorks3.exe'
  } else {
    Write-Host '  built AI-ST-GXWorks3.exe'
  }
} else {
  Write-Warning 'csc.exe or scripts\gui-launcher.cs not found; release has launcher.cmd only.'
}

# Compress-Archive in PowerShell 5.1 mangles non-ASCII entry names.
# Build the zip with .NET ZipArchive and explicit UTF-8 entry names.
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipStream = [IO.File]::Open($Zip, [IO.FileMode]::Create)
$archive = New-Object IO.Compression.ZipArchive($zipStream, [IO.Compression.ZipArchiveMode]::Create, $false, [Text.Encoding]::UTF8)
try {
  Get-ChildItem -Path $Stage -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($Stage.Length + 1).Replace([char]92, [char]47)
    $entry = $archive.CreateEntry("$StageName/$rel", [IO.Compression.CompressionLevel]::Optimal)
    $entry.LastWriteTime = $_.LastWriteTime
    $out = $entry.Open()
    try {
      $in = [IO.File]::OpenRead($_.FullName)
      try { $in.CopyTo($out) } finally { $in.Dispose() }
    } finally { $out.Dispose() }
  }
} finally {
  $archive.Dispose()
  $zipStream.Dispose()
}
$size = [Math]::Round((Get-Item $Zip).Length / 1MB, 2)
Write-Host "OK: $Zip ($size MB)" -ForegroundColor Green
Write-Host "Next: unzip, run install.cmd, then ai-setup.cmd"
