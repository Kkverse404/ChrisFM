$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PackagedExe = Join-Path $ProjectRoot 'dist\win-unpacked\ChrisFM.exe'

if (Test-Path $PackagedExe) {
    Write-Host "[ChrisFM] Launching packaged desktop client: $PackagedExe"
    Start-Process -FilePath $PackagedExe -WorkingDirectory $ProjectRoot
} else {
    Write-Host "[ChrisFM] Packaged exe not found; launching Electron in dev mode (npm run desktop)..."
    $NpmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source)
    if (-not $NpmCmd) {
        $NpmCmd = 'npm.cmd'
    }
    Start-Process -FilePath $NpmCmd -ArgumentList @('run', 'desktop') -WorkingDirectory $ProjectRoot -WindowStyle Hidden
}
