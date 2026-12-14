<#
.SYNOPSIS
  Clean uninstaller for LatexEditor on Windows.
  Preserves user projects by default unless -PurgeProjects is passed.
#>
[CmdletBinding()]
param(
  [string]$Prefix = "",
  [switch]$PurgeProjects
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not $Prefix) {
  if (Test-Path (Join-Path $ScriptDir "install-meta.json")) {
    $Prefix = $ScriptDir
  } else {
    $Prefix = Join-Path $env:LOCALAPPDATA "LatexEditor"
  }
}

$MetaPath = Join-Path $Prefix "install-meta.json"
$InstallDir = $Prefix
$BinDir = Join-Path $Prefix "bin"
$ProjectsDir = ""
$ShortcutPath = ""
$PortableCmd = ""

if (Test-Path $MetaPath) {
  $Meta = Get-Content -Raw -Path $MetaPath | ConvertFrom-Json
  if ($Meta.InstallDir)   { $InstallDir = $Meta.InstallDir }
  if ($Meta.BinDir)       { $BinDir = $Meta.BinDir }
  if ($Meta.ProjectsDir)  { $ProjectsDir = $Meta.ProjectsDir }
  if ($Meta.ShortcutPath) { $ShortcutPath = $Meta.ShortcutPath }
  if ($Meta.PortableCmd)  { $PortableCmd = $Meta.PortableCmd }
}

Write-Host "==> Uninstalling LatexEditor from: $InstallDir"

# Remove BinDir from User PATH if present
$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($UserPath) {
  $Filtered = ($UserPath -split ";") | Where-Object { $_ -and ($_ -ne $BinDir) }
  [Environment]::SetEnvironmentVariable("Path", ($Filtered -join ";"), "User")
}

if ($ShortcutPath -and (Test-Path $ShortcutPath)) {
  Remove-Item -Force $ShortcutPath
  Write-Host "    Removed Start Menu shortcut: $ShortcutPath"
}

if ($PortableCmd -and (Test-Path $PortableCmd)) {
  Remove-Item -Force $PortableCmd
  Write-Host "    Removed portable launcher: $PortableCmd"
}

if (Test-Path $InstallDir) {
  Remove-Item -Recurse -Force $InstallDir
  Write-Host "    Removed install dir: $InstallDir"
} else {
  Write-Host "    Install dir not found (already removed): $InstallDir"
}

if ($PurgeProjects -and $ProjectsDir -and (Test-Path $ProjectsDir)) {
  Remove-Item -Recurse -Force $ProjectsDir
  Write-Host "    Deleted projects dir: $ProjectsDir"
} elseif ($ProjectsDir) {
  Write-Host "    Preserved projects dir: $ProjectsDir"
}

Write-Host "==> Uninstall complete."
