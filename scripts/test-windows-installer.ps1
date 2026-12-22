# Exercise the actual release EXE in a clean, disposable Windows user profile.
# Never run the previous release (which can close a running editor) on a developer PC.
param([switch]$InstallPrevious)

$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:LOREWEAVE_INSTALLER_TEST_ENVIRONMENT -ne 'github-hosted') {
    throw 'Requires a disposable GitHub-hosted Windows runner'
}
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Loreweave'
$userData = Join-Path $env:APPDATA 'Loreweave'
$work = Join-Path $env:RUNNER_TEMP 'installer-check'
$location = Join-Path $work '写作 工作台'
$binary = Join-Path $location 'loreweave.exe'
$help = Join-Path $location 'resources/help-project'
$programs = [Environment]::GetFolderPath('Programs', 'Create')

function Invoke-TestInstaller([string]$File, [int]$Expected = 0, [string[]]$Options = @(), [switch]$Passive) {
    $mode = if ($Passive) { '/P' } else { '/S' }
    $process = Start-Process -FilePath $File -ArgumentList (@($mode) + $Options) -WindowStyle Hidden -PassThru
    if (!$process.WaitForExit(120000) -or $process.ExitCode -ne $Expected) {
        throw "Installer expected exit $Expected, received $($process.ExitCode)"
    }
}

function Assert-Installation([string]$Expected) {
    $entry = Get-ItemProperty -LiteralPath $key
    if ($entry.DisplayVersion -ne $Expected -or $entry.InstallLocation.Trim('"') -ne $location -or
        (Get-Item $binary).VersionInfo.ProductVersion -ne $Expected -or
        !(Test-Path (Join-Path $location 'uninstall.exe'))) {
        throw "Expected $Expected at $location with an uninstaller"
    }
    # Read the Unicode target through the Windows shell. WScript.Shell may
    # expose a legacy path when the folder name is outside the system code page.
    $link = Get-Item -LiteralPath (Join-Path $programs 'Loreweave.lnk')
    $target = (New-Object -ComObject Shell.Application).NameSpace($programs).ParseName($link.Name).GetLink.Path
    $legacy = (New-Object -ComObject WScript.Shell).CreateShortcut($link.FullName).TargetPath
    Write-Host "v$Expected Start menu target '$target' (WScript '$legacy'), expected '$binary'"
    if (!$target) { throw 'Missing shortcut target' }
    node -e "const path=require('node:fs').realpathSync.native; require('node:assert/strict').equal(path(process.argv[1]).toLowerCase(),path(process.argv[2]).toLowerCase())" "$target" "$binary"
    if ($LASTEXITCODE) { throw "Broken Start menu shortcut for v$Expected" }
}

if ($InstallPrevious) {
    if ((Test-Path $key) -or (Test-Path $userData) -or (Get-Process loreweave -ErrorAction SilentlyContinue)) {
        throw 'Expected an unused Windows profile'
    }
    New-Item -Type Directory -Path $work | Out-Null
    $previous = Join-Path $work 'previous.exe'
    Invoke-WebRequest -Uri 'https://github.com/husterhyx/Loreweave/releases/download/v1.10.1/Loreweave_1.10.1_x64-setup.exe' `
        -OutFile $previous -MaximumRetryCount 2
    if ((Get-FileHash $previous).Hash -ne '5041c51bbb67c356d28c5625e603dfc30b36d9df18a5f5252c61adfd03f47bc9') {
        throw 'Unexpected installer for v1.10.1'
    }
    Invoke-TestInstaller $previous -Options @("/D=$location")
    Assert-Installation '1.10.1'
    return
}

$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$release = (Resolve-Path 'src-tauri/target/release').Path
$setup = Join-Path $release "bundle/nsis/Loreweave_${version}_x64-setup.exe"
Assert-Installation '1.10.1'
$project = Join-Path $userData 'local-projects/old-help'
New-Item -Type Directory -Path $project -Force | Out-Null
Copy-Item -Path "$help/*" -Destination $project -Recurse
Set-Content -LiteralPath "$project/project.json" -Value '我的帮助笔记'
Set-Content -LiteralPath "$userData/settings.json" -Value '{"theme":"dark"}'
$original = Get-ChildItem $userData -File -Recurse | Get-FileHash
if (!$original -or !($original.Path -match '\.png$') -or !($original.Path -match '\.sqlite$')) {
    throw 'Missing sample project assets'
}

# A harmless process with the same executable name stands in for a writer with unsaved work.
$busy = Join-Path $work 'loreweave.exe'
Copy-Item "$env:WINDIR/System32/ping.exe" $busy
$writer = Start-Process -FilePath $busy -ArgumentList '-n 90 127.0.0.1' -WindowStyle Hidden -PassThru
try {
    Invoke-TestInstaller $setup -Expected 32
    if ($writer.HasExited) { throw 'Setup terminated the running editor' }
    Assert-Installation '1.10.1'
} finally {
    if (!$writer.HasExited) { $writer.Kill() }
    $writer.WaitForExit()
}

# A locked resource must stop the upgrade before it can change the executable.
$lock = [IO.File]::Open("$help/project.json", 'Open', 'Read', 'None')
try {
    Invoke-TestInstaller $setup -Expected 32
    Assert-Installation '1.10.1'
} finally {
    $lock.Dispose()
}

# Use the updater's passive installation path. Omit /R so the restarted
# application cannot import help or change the test profile before comparison.
Invoke-TestInstaller $setup -Passive -Options @('/UPDATE')
Assert-Installation $version
# Tauri patches the bundle type while building NSIS, then restores the original
# EXE on disk. Reproduce that one change in memory and verify every other byte.
$expectedBytes = [IO.File]::ReadAllBytes("$release/loreweave.exe")
$marker = '__TAURI_BUNDLE_TYPE_VAR_UNK'
$text = [Text.Encoding]::Latin1.GetString($expectedBytes)
$offset = $text.IndexOf($marker, [StringComparison]::Ordinal)
if ($offset -lt 0 -or $offset -ne $text.LastIndexOf($marker, [StringComparison]::Ordinal)) {
    throw 'Expected exactly one Tauri bundle marker. Check the pinned CLI before releasing.'
}
[Text.Encoding]::ASCII.GetBytes('NSS').CopyTo($expectedBytes, $offset + $marker.Length - 3)
$expectedHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($expectedBytes))
if ((Get-FileHash $binary).Hash -ne $expectedHash) {
    throw 'Installed executable differs from the expected NSIS payload'
}
Set-Content -LiteralPath "$help/project.json" -Value 'damaged'
Invoke-TestInstaller $setup
Assert-Installation $version
if ((Get-FileHash $binary).Hash -ne $expectedHash) { throw 'Repair changed the executable' }
if ((Get-FileHash "$help/project.json").Hash -ne (Get-FileHash 'src-tauri/resources/help-project/project.json').Hash) {
    throw 'Repair did not restore bundled help'
}

Set-ItemProperty -LiteralPath $key -Name DisplayVersion -Value '99.0.0'
Invoke-TestInstaller $setup -Expected 1638
if ((Get-ItemProperty $key).DisplayVersion -ne '99.0.0') { throw 'Downgrade overwrote the registered version' }
foreach ($file in $original) {
    if ((Get-FileHash -LiteralPath $file.Path).Hash -ne $file.Hash) { throw "Changed user data: $($file.Path)" }
}
Write-Host "Passed v1.10.1 -> v$version, running process, file lock, custom path, Start menu, repair, downgrade, user data."
