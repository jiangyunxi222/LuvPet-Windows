param(
    [Parameter(Mandatory = $true)][string]$ElectronDirectory,
    [Parameter(Mandatory = $true)][string]$ResourceEditor,
    [Parameter(Mandatory = $true)][string]$InnoSetupCompiler,
    [string]$PanelSource = "",
    [string]$PyInstallerModules = "",
    [string]$WebSocketModules = "",
    [string]$Live2DRuntime = $env:LOVEPET_LIVE2D_RUNTIME,
    [string]$SpineRuntime = $env:LUVPET_SPINE_RUNTIME,
    [string]$SignTool,
    [string]$CodeSigningThumbprint,
    [string]$CodeSigningTimestampUrl = 'http://timestamp.digicert.com'
)
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
if (-not $PanelSource) { $PanelSource = Join-Path $root "panel" }
$build = Join-Path $root "build"
$dist = Join-Path $root "dist"
$stage = Join-Path $build "player"
$electron = (Resolve-Path -LiteralPath $ElectronDirectory).Path
$resourceEditor = (Resolve-Path -LiteralPath $ResourceEditor).Path
$installerCompiler = (Resolve-Path -LiteralPath $InnoSetupCompiler).Path
$panel = (Resolve-Path -LiteralPath $PanelSource).Path
$icon = Join-Path $panel "ControlPanel.ico"
$metadata = Get-Content -Raw -LiteralPath (Join-Path $root "package.json") | ConvertFrom-Json
$version = $metadata.version
$signOptions = @()
if ($SignTool -or $CodeSigningThumbprint) {
    $CodeSigningThumbprint = $CodeSigningThumbprint -replace '\s', ''
    if (!$SignTool -or $CodeSigningThumbprint -notmatch '^[0-9a-fA-F]{40}$') {
        throw 'Pass -SignTool and the 40-digit -CodeSigningThumbprint from the current user certificate store.'
    }
    $SignTool = (Resolve-Path -LiteralPath $SignTool).Path
    $signingCertificate = Get-ChildItem -Path Cert:/CurrentUser/My -CodeSigningCert |
        Where-Object Thumbprint -eq $CodeSigningThumbprint
    if (!$signingCertificate.HasPrivateKey -or $signingCertificate.NotBefore -gt (Get-Date) -or $signingCertificate.NotAfter -le (Get-Date)) {
        throw 'The selected code signing certificate is unavailable, lacks its private key, or is outside its validity period.'
    }
    if ($CodeSigningTimestampUrl -notmatch '^https?://\S+$') { throw 'Pass a valid RFC 3161 timestamp URL.' }
    $signOptions = @('/sha1', $CodeSigningThumbprint, '/fd', 'SHA256', '/tr', $CodeSigningTimestampUrl, '/td', 'SHA256')
}
$modulePaths = @($PyInstallerModules, $WebSocketModules) | Where-Object { $_ } |
    ForEach-Object { (Resolve-Path -LiteralPath $_).Path }
if ($modulePaths) { $env:PYTHONPATH = $modulePaths -join [IO.Path]::PathSeparator }
$env:PYINSTALLER_CONFIG_DIR = Join-Path $build "pyinstaller-cache"
New-Item -ItemType Directory -Path $build,$dist,$stage -Force | Out-Null
if (Test-Path -LiteralPath (Join-Path $stage "resources/app")) { throw "Use a fresh build/player directory." }
Get-ChildItem -LiteralPath $electron | Where-Object { $_.Name -notin @("resources","PetProfile") } |
    Copy-Item -Destination $stage -Recurse
$binary = Get-ChildItem -LiteralPath $stage -File -Filter "*.exe" | Select-Object -First 1
if (!$binary) { throw 'Electron executable was not found.' }
if ($binary.Name -ne "BandoriLovePet.exe") { Rename-Item -LiteralPath $binary.FullName -NewName "BandoriLovePet.exe" }
& $resourceEditor (Join-Path $stage "BandoriLovePet.exe") --set-icon $icon --set-file-version $version --set-product-version $version --set-version-string FileDescription $metadata.productName --set-version-string ProductName $metadata.productName --set-version-string OriginalFilename "BandoriLovePet.exe"
if ($LASTEXITCODE) { throw "Windows application icon update failed" }
$resources = Join-Path $stage "resources"
$desktop = Join-Path $resources "app"
$backend = Join-Path $resources "panel"
New-Item -ItemType Directory -Path $desktop,$backend -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $root "package.json") -Destination $desktop
$desktopScripts = Join-Path $desktop 'desktop'
New-Item -ItemType Directory -Path $desktopScripts -Force | Out-Null
Get-ChildItem -LiteralPath (Join-Path $root 'desktop') -File |
    Where-Object Extension -in '.cjs', '.html' | Copy-Item -Destination $desktopScripts
$compiler = Join-Path $env:WINDIR "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
& $compiler /nologo /target:exe /platform:x64 /optimize+ "/out:$(Join-Path $backend 'PetWindow.exe')" (Join-Path $root "desktop/PetWindow.cs")
if ($LASTEXITCODE) { throw "Native window helper build failed" }
$gac = Join-Path $env:WINDIR 'Microsoft.NET/assembly/GAC_MSIL'
$automation = foreach ($module in @('WindowsBase', 'UIAutomationTypes', 'UIAutomationClient')) {
    $assembly = Get-ChildItem -LiteralPath (Join-Path $gac $module) -Recurse -Filter "$module.dll" | Select-Object -First 1
    if (!$assembly) { throw "Windows desktop assembly $module was not found." }
    "/reference:$($assembly.FullName)"
}
& $compiler /nologo /target:exe /platform:x64 /optimize+ @automation "/win32manifest:$(Join-Path $root 'desktop/WallpaperHost.manifest')" "/out:$(Join-Path $backend 'WallpaperHost.exe')" (Join-Path $root 'desktop/WallpaperHost.cs')
if ($LASTEXITCODE) { throw "Native wallpaper host build failed" }
Copy-Item -Path (Join-Path $panel "web"),(Join-Path $panel "ControlPanel.ico"),(Join-Path $panel "THIRD_PARTY_NOTICES.txt") -Destination $backend -Recurse
if (!$Live2DRuntime) { throw "Pass -Live2DRuntime or set LOVEPET_LIVE2D_RUNTIME to the directory with both Live2D runtimes." }
$runtimeHashes = @{
    'live2d.min.js' = 'e4ea1f18bdd44b65394ffd5a1bab16982e88757d45134d1bd0737c8a6b3ddd08'
    'live2dcubismcore.min.js' = '913e10e881aa7abec8e65bbb8c2540db3fe9acf987c7537befa521f8a7f51009'
}
foreach ($name in $runtimeHashes.Keys) {
    $script = Join-Path $Live2DRuntime $name
    if (!(Test-Path -LiteralPath $script -PathType Leaf) -or (Get-FileHash -LiteralPath $script -Algorithm SHA256).Hash -ne $runtimeHashes[$name]) {
        throw "Missing or unsupported Live2D runtime: $script"
    }
    Copy-Item -LiteralPath $script -Destination (Join-Path $backend "web/vendor/$name")
}
if ($SpineRuntime) {
    $spineName = 'pixi-spine.js'
    $spineHash = '76F45EDF421C8BB408EC1BE94338862E069E1E7F57CD20628DC60F6E5D009426'
    if (!(Test-Path -LiteralPath (Join-Path $SpineRuntime $spineName) -PathType Leaf)) {
        $spineName = 'pixi-spine-3.8.js'
        $spineHash = '60C6A0F32D6B391015C2FFF0C112C89AB3823AA495D79483FEE59BCF2035F3EF'
    }
    $script = Join-Path $SpineRuntime $spineName
    $notice = Join-Path $SpineRuntime 'SPINE-LICENSE'
    if (!(Test-Path -LiteralPath $notice -PathType Leaf) -or !(Test-Path -LiteralPath $script -PathType Leaf) -or
        (Get-FileHash -LiteralPath $script -Algorithm SHA256).Hash -ne $spineHash) {
        throw 'Pass pixi-spine 4.0.6 (or @pixi-spine/all-3.8 4.0.6) with its SPINE-LICENSE.'
    }
    $spineDestination = (Join-Path $backend 'web/vendor')
    Copy-Item -LiteralPath $script -Destination (Join-Path $spineDestination 'pixi-spine.js') -Force
    Copy-Item -LiteralPath $notice -Destination $spineDestination -Force
}
python -m PyInstaller --noconfirm --onefile --windowed --icon $icon --name ControlPanel --distpath $backend --workpath (Join-Path $build "backend-work") --specpath $build (Join-Path $panel "server.py")
if ($LASTEXITCODE) { throw "Control Panel build failed" }
$installerArgs = @("/DAppVersion=$version")
if ($signOptions.Count) {
    foreach ($executable in @(Join-Path $stage 'BandoriLovePet.exe') + @(
        foreach ($helper in @('ControlPanel.exe', 'PetWindow.exe', 'WallpaperHost.exe')) { Join-Path $backend $helper }
    )) {
        & $SignTool sign @signOptions $executable
        if ($LASTEXITCODE) { throw "Signing failed for $executable" }
        & $SignTool verify /pa $executable
        if ($LASTEXITCODE) { throw "Public trust verification failed for $executable" }
    }
    $installerArgs += '/DCodeSigning'
    $installerArgs += ('/SLuvPet=$q{0}$q sign {1} $f' -f $SignTool, ($signOptions -join ' '))
}
& $installerCompiler @installerArgs (Join-Path $root "installer.iss")
if ($LASTEXITCODE) { throw "Installer build failed" }
$installer = Join-Path $dist 'LuvPet-Setup.exe'
if ($signOptions.Count) {
    & $SignTool verify /pa $installer
    if ($LASTEXITCODE) { throw 'Public trust verification failed for the installer.' }
}
Get-FileHash -LiteralPath $installer
