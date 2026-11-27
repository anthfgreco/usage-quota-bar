$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot
$temp = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName.TrimEnd('\', '/')
$run = Join-Path $temp ('quota-sandbox-' + [guid]::NewGuid().ToString('N'))
$profile = Join-Path $run 'profile'
$userSettings = Join-Path $profile 'User'
$extensions = Join-Path $run 'extensions'
New-Item -ItemType Directory -Path $userSettings, $extensions -Force | Out-Null
Push-Location $repo
try {
    $vsix = Join-Path $run 'preview.vsix'
    & npm.cmd run build:vsix -- --out $vsix
    if ($LASTEXITCODE) { throw 'VSIX build failed' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($vsix, $run)
    $extension = Join-Path $run 'extension'
    $manifest = Join-Path $extension 'package.json'
    $package = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
    $package | Add-Member -NotePropertyName sandboxEntry -NotePropertyValue $package.main
    $package.main = './fixture.cjs'
    [IO.File]::WriteAllText($manifest, ($package | ConvertTo-Json -Depth 30))
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'fixture.cjs') -Destination $extension
    [IO.File]::WriteAllText((Join-Path $userSettings 'settings.json'), (@{
        'window.title' = 'Quota hover sandbox'
        'usageQuotaBar.showClaude' = $false
        'workbench.startupEditor' = 'none'
    } | ConvertTo-Json))
    & code.cmd --wait --new-window --skip-welcome --skip-release-notes --user-data-dir $profile --extensions-dir $extensions "--extensionDevelopmentPath=$extension"
    if ($LASTEXITCODE) { throw 'VS Code sandbox failed' }
} finally {
    Pop-Location
    $target = (Resolve-Path -LiteralPath $run).Path
    if ($target -eq $run -and (Split-Path $target) -eq $temp) {
        # Code's CLI can exit before Chromium releases its profile locks.
        for ($attempt = 0; Test-Path -LiteralPath $target; $attempt++) {
            try { Remove-Item -LiteralPath $target -Recurse -Force; break }
            catch { if ($attempt -ge 19) { throw }; Start-Sleep -Milliseconds 250 }
        }
    }
}
