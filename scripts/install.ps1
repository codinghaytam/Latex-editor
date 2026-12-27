<#
.SYNOPSIS
  Offline installer for LatexEditor on Windows 10/11 (x86_64).
  Requires NO Docker, NO Administrator privileges, and ZERO internet downloads.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -Portable
#>
[CmdletBinding()]
param(
  [string]$Prefix = (Join-Path $env:LOCALAPPDATA "LatexEditor"),
  [string]$ProjectsDir = (Join-Path $env:USERPROFILE "LatexEditorProjects"),
  [switch]$Portable,
  [switch]$NoShortcut,
  [switch]$NoPath,
  [switch]$UseSystemPython
)

$ErrorActionPreference = "Stop"
$BundleDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Target = "windows-x86_64"
$TlPlatform = "windows"

if (-not (Test-Path (Join-Path $BundleDir "app\backend")) -or
    -not (Test-Path (Join-Path $BundleDir "app\frontend\dist\index.html"))) {
  Write-Error @"
This script must be run from inside a built offline bundle directory.
Expected:
  $BundleDir\app\backend\
  $BundleDir\app\frontend\dist\index.html
Build the bundle first using scripts/build-offline-bundle.sh.
"@
  exit 1
}

if ($Portable) {
  $InstallDir = Join-Path $BundleDir "installed-$Target"
  $ProjectsDir = Join-Path $BundleDir "projects"
} else {
  $InstallDir = $Prefix
}

$PythonArchive = Join-Path $BundleDir "runtime\python\$Target.tar.gz"
$WheelsDir = Join-Path $BundleDir "runtime\wheels\$Target"
$BundleTexDir = Join-Path $BundleDir "runtime\tex"

Write-Host "==> Installing LatexEditor offline ($Target)"
Write-Host "    Install dir  : $InstallDir"
Write-Host "    Projects dir : $ProjectsDir"

New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir "bin"), (Join-Path $InstallDir "runtime"), $ProjectsDir | Out-Null

# 1. Copy application files
Write-Host "==> [1/5] Installing application files..."
foreach ($sub in @("backend", "frontend", "prompts")) {
  $dst = Join-Path $InstallDir $sub
  if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
}
Copy-Item -Recurse -Force (Join-Path $BundleDir "app\backend") (Join-Path $InstallDir "backend")
New-Item -ItemType Directory -Force -Path (Join-Path $InstallDir "frontend") | Out-Null
Copy-Item -Recurse -Force (Join-Path $BundleDir "app\frontend\dist") (Join-Path $InstallDir "frontend\dist")
Copy-Item -Recurse -Force (Join-Path $BundleDir "app\prompts") (Join-Path $InstallDir "prompts")

$EnvExample = Join-Path $BundleDir ".env.example"
$EnvTarget = Join-Path $InstallDir ".env"
if ((Test-Path $EnvExample) -and -not (Test-Path $EnvTarget)) {
  Copy-Item $EnvExample $EnvTarget
}

$UninstallSrc = Join-Path $BundleDir "uninstall.ps1"
if (Test-Path $UninstallSrc) {
  Copy-Item -Force $UninstallSrc (Join-Path $InstallDir "uninstall.ps1")
}

$ProjTemplate = Join-Path $BundleDir "app\projects-template"
if (Test-Path $ProjTemplate) {
  Get-ChildItem -Directory $ProjTemplate | ForEach-Object {
    $destProj = Join-Path $ProjectsDir $_.Name
    if (-not (Test-Path $destProj)) {
      Copy-Item -Recurse -Force $_.FullName $destProj
    }
  }
}

# 2. Extract standalone Python runtime (offline)
Write-Host "==> [2/5] Setting up isolated Python runtime (offline)..."
$PyHome = Join-Path $InstallDir "runtime\python"
$PythonExe = $null

if (Test-Path $PythonArchive) {
  if (Test-Path $PyHome) { Remove-Item -Recurse -Force $PyHome }
  New-Item -ItemType Directory -Force -Path $PyHome | Out-Null
  & tar.exe -xzf $PythonArchive -C $PyHome --strip-components=1
  if ($LASTEXITCODE -ne 0) { throw "Failed to extract $PythonArchive with tar.exe" }
  if (Test-Path (Join-Path $PyHome "python.exe")) {
    $PythonExe = Join-Path $PyHome "python.exe"
  } elseif (Test-Path (Join-Path $PyHome "python\python.exe")) {
    $PythonExe = Join-Path $PyHome "python\python.exe"
  }
} elseif ($UseSystemPython -and (Get-Command python -ErrorAction SilentlyContinue)) {
  if (Test-Path $PyHome) { Remove-Item -Recurse -Force $PyHome }
  & python -m venv $PyHome
  $PythonExe = Join-Path $PyHome "Scripts\python.exe"
} else {
  throw "Standalone Python archive not found: $PythonArchive"
}

if (-not $PythonExe -or -not (Test-Path $PythonExe)) {
  throw "Could not locate python.exe inside $PyHome"
}

# 3. Install Python dependencies strictly offline
Write-Host "==> [3/5] Installing Python packages from local wheelhouse (no network)..."
if (-not (Test-Path $WheelsDir)) {
  throw "Offline wheels directory not found: $WheelsDir"
}

$env:PIP_NO_INDEX = "1"
$env:PIP_DISABLE_PIP_VERSION_CHECK = "1"
& $PythonExe -m pip install --no-index --find-links $WheelsDir --quiet -r (Join-Path $InstallDir "backend\requirements.txt")
if ($LASTEXITCODE -ne 0) { throw "Offline pip install failed." }

# The desktop window needs Qt. Fall back to the browser where Qt cannot run.
$DesktopWindow = $false
& $PythonExe -m pip install --no-index --find-links $WheelsDir --quiet -r (Join-Path $InstallDir "backend\requirements-desktop.txt")
if ($LASTEXITCODE -eq 0) {
  & $PythonExe -c "import PySide6.QtWebEngineWidgets"
  $DesktopWindow = ($LASTEXITCODE -eq 0)
}
if (-not $DesktopWindow) {
  Write-Host "    Note: the desktop window cannot run on this system. Using the web browser instead."
}

# 4. Wire Portable TeX Live (includes bundled tlpkg/tlperl for latexmk)
$TexBinResolved = ""
$TexPerlBin = ""
$BundleTexBin = Join-Path $BundleTexDir "bin\$TlPlatform"
if (Test-Path $BundleTexBin) {
  if ($Portable) {
    Write-Host "==> [4/5] Linking Portable TeX Live in-place ($TlPlatform)..."
    $TexBinResolved = $BundleTexBin
    $CandidatePerl = Join-Path $BundleTexDir "tlpkg\tlperl\bin"
    if (Test-Path $CandidatePerl) { $TexPerlBin = $CandidatePerl }
  } else {
    Write-Host "==> [4/5] Installing Portable TeX Live for $TlPlatform..."
    $DstTex = Join-Path $InstallDir "tex"
    if (Test-Path $DstTex) { Remove-Item -Recurse -Force $DstTex }
    New-Item -ItemType Directory -Force -Path (Join-Path $DstTex "bin") | Out-Null
    Copy-Item -Recurse -Force $BundleTexBin (Join-Path $DstTex "bin\$TlPlatform")
    Get-ChildItem -Force $BundleTexDir | Where-Object { $_.Name -ne "bin" } | ForEach-Object {
      Copy-Item -Recurse -Force $_.FullName (Join-Path $DstTex $_.Name)
    }
    $TexBinResolved = Join-Path $DstTex "bin\$TlPlatform"
    $CandidatePerl = Join-Path $DstTex "tlpkg\tlperl\bin"
    if (Test-Path $CandidatePerl) { $TexPerlBin = $CandidatePerl }
  }
} else {
  Write-Host "==> [4/5] Note: Bundled TeX Live for $TlPlatform not present in bundle; will fall back to system PATH."
}

# 5. Create launcher (.cmd + Start Menu shortcut + User PATH)
Write-Host "==> [5/5] Creating launcher..."
$BinDir = Join-Path $InstallDir "bin"
$LauncherCmd = Join-Path $BinDir "latexeditor.cmd"

$TexEnvLines = ""
if ($TexBinResolved) {
  $TexEnvLines += "set `"TEX_BIN_DIR=$TexBinResolved`"`r`n"
  if ($TexPerlBin) {
    $TexEnvLines += "set `"PATH=$TexBinResolved;$TexPerlBin;%PATH%`"`r`n"
  } else {
    $TexEnvLines += "set `"PATH=$TexBinResolved;%PATH%`"`r`n"
  }
}

$DefaultArgs = if ($DesktopWindow) { "%*" } else { "--browser %*" }

@"
@echo off
setlocal
set "LATEXEDITOR_HOME=$InstallDir"
if not defined PROJECTS_ROOT set "PROJECTS_ROOT=$ProjectsDir"
set "PROMPTS_ROOT=$InstallDir\prompts"
set "STATIC_ROOT=$InstallDir\frontend\dist"
set "PYTHONPATH=$InstallDir\backend;%PYTHONPATH%"
$TexEnvLines"$PythonExe" -m app.launcher $DefaultArgs
"@ | Set-Content -Encoding ASCII -Path $LauncherCmd

# Started by the Start Menu shortcut through pythonw.exe, so no console window appears.
$LauncherPyw = Join-Path $BinDir "latexeditor.pyw"
$PythonW = Join-Path (Split-Path -Parent $PythonExe) "pythonw.exe"
$UseWindow = $DesktopWindow -and (Test-Path $PythonW)
if ($UseWindow) {
  @"
import os
import sys

os.environ["LATEXEDITOR_HOME"] = r"$InstallDir"
os.environ.setdefault("PROJECTS_ROOT", r"$ProjectsDir")
os.environ["PROMPTS_ROOT"] = r"$InstallDir\prompts"
os.environ["STATIC_ROOT"] = r"$InstallDir\frontend\dist"
tex_bin = r"$TexBinResolved"
if tex_bin:
    os.environ["TEX_BIN_DIR"] = tex_bin
    extra = [p for p in (tex_bin, r"$TexPerlBin") if p]
    os.environ["PATH"] = os.pathsep.join([*extra, os.environ.get("PATH", "")])
sys.path.insert(0, r"$InstallDir\backend")

try:
    from app.launcher import main

    code = main([])
except Exception as exc:
    import ctypes

    ctypes.windll.user32.MessageBoxW(None, f"LatexEditor could not start.\n\n{exc}", "LatexEditor", 0x10)
    code = 1
sys.exit(code)
"@ | Set-Content -Encoding UTF8 -Path $LauncherPyw
}

$PortableCmd = ""
$ShortcutPath = ""
$PathAdded = $false

if ($Portable) {
  $PortableCmd = Join-Path $BundleDir "latexeditor.cmd"
  @"
@echo off
call "$LauncherCmd" %*
"@ | Set-Content -Encoding ASCII -Path $PortableCmd
} else {
  if (-not $NoPath) {
    $UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $Parts = if ($UserPath) { $UserPath -split ";" | Where-Object { $_ -ne "" } } else { @() }
    if ($Parts -notcontains $BinDir) {
      $NewPath = ($Parts + $BinDir) -join ";"
      [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
      $PathAdded = $true
    }
  }

  if (-not $NoShortcut) {
    $ProgramsDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
    $ShortcutPath = Join-Path $ProgramsDir "LatexEditor.lnk"
    try {
      $WshShell = New-Object -ComObject WScript.Shell
      $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
      if ($UseWindow) {
        $Shortcut.TargetPath = $PythonW
        $Shortcut.Arguments = "`"$LauncherPyw`""
      } else {
        $Shortcut.TargetPath = $LauncherCmd
      }
      $Shortcut.WorkingDirectory = $InstallDir
      $Shortcut.Description = "LatexEditor (Offline Local LaTeX IDE)"
      $Shortcut.Save()
    } catch {
      Write-Warning "Could not create Start Menu shortcut: $_"
      $ShortcutPath = ""
    }
  }
}

$Meta = [ordered]@{
  InstallDir   = $InstallDir
  BinDir       = $BinDir
  ProjectsDir  = $ProjectsDir
  ShortcutPath = $ShortcutPath
  PortableCmd  = $PortableCmd
  PathAdded    = $PathAdded
  Target       = $Target
  Portable     = [bool]$Portable
}
$Meta | ConvertTo-Json | Set-Content -Encoding UTF8 -Path (Join-Path $InstallDir "install-meta.json")

Write-Host "==> Running offline self-check..."
& $LauncherCmd --check
if ($LASTEXITCODE -ne 0) { throw "Self-check failed." }

Write-Host ""
Write-Host "LatexEditor installed successfully (100% offline)."
if ($Portable) {
  Write-Host "  Start with: $PortableCmd"
} else {
  Write-Host "  Start with: latexeditor (in a new terminal) or $LauncherCmd"
}
Write-Host "  Projects  : $ProjectsDir"
Write-Host "  Uninstall : powershell -ExecutionPolicy Bypass -File `"$InstallDir\uninstall.ps1`""
