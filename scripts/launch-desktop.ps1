$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PackagedExe = Join-Path $ProjectRoot 'dist\win-unpacked\ChrisFM.exe'

if (Test-Path $PackagedExe) {
    Write-Host "[ChrisFM] Launching packaged desktop client: $PackagedExe"
    Start-Process -FilePath $PackagedExe -WorkingDirectory $ProjectRoot
} else {
    $DataDir = Join-Path $ProjectRoot 'data'
    if (-not (Test-Path $DataDir)) {
        New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
    }
    $LaunchLog = Join-Path $DataDir 'desktop-launch.log'
    if ((Test-Path $LaunchLog) -and ((Get-Item $LaunchLog).Length -gt 2MB)) {
        $BackupLog = "$LaunchLog.prev"
        Move-Item -Path $LaunchLog -Destination $BackupLog -Force
    }

    $NpmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
    if (-not $NpmCmd) {
        $NpmCmd = 'npm.cmd'
    }

    $Timestamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Add-Content -Path $LaunchLog -Value "=== [$Timestamp] Launching Electron in dev mode (npm run desktop) ===" -Encoding UTF8
    Write-Host "[ChrisFM] Packaged exe not found; launching Electron in dev mode (logs: $LaunchLog)..."

    $CmdArgs = "/d /c `"`"$NpmCmd`" run desktop >> `"$LaunchLog`" 2>&1`""
    Start-Process -FilePath 'cmd.exe' -ArgumentList $CmdArgs -WorkingDirectory $ProjectRoot -WindowStyle Hidden
}
