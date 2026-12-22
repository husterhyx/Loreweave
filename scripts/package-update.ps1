# Run from the repository root after the NSIS build. Test signatures never
# enter the directory uploaded by Actions.
param([switch]$Release)
$ErrorActionPreference = 'Stop'
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$name = "Loreweave_${version}_x64-setup.exe"
$source = Get-Item -LiteralPath "src-tauri/target/release/bundle/nsis/$name"
$cli = 'node_modules/@tauri-apps/cli/tauri.js'
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $source.VersionInfo.ProductVersion -ne $version) {
    throw 'Expected an NSIS installer for this stable version'
}
if ($Release) {
    if ($env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_REF -cne "refs/tags/v$version" -or !$env:LOREWEAVE_UPDATER_PUBLIC_KEY -or
        !$env:TAURI_SIGNING_PRIVATE_KEY -or !$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
        throw 'Expected a matching release tag, updater public key, private key and password'
    }
    $dir = Join-Path $env:RUNNER_TEMP 'windows-release'
    if (!(Test-Path -LiteralPath "$dir/Loreweave-help-$version.loreweave")) { throw 'Missing help backup' }
    $binary = [Text.Encoding]::Latin1.GetString([IO.File]::ReadAllBytes((Resolve-Path 'src-tauri/target/release/loreweave.exe')))
    if (!$binary.Contains($env:LOREWEAVE_UPDATER_PUBLIC_KEY.Trim())) { throw 'Updater public key missing from build' }
} else {
    $dir = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName
}
$setup = Join-Path $dir $name
try {
    Copy-Item -LiteralPath $source.FullName -Destination $setup
    if (!$Release) {
        $env:TAURI_SIGNING_PRIVATE_KEY = $null
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
        node $cli signer generate --ci -w "$dir/test.key" | Out-Null
        if ($LASTEXITCODE) { throw 'Unable to create temporary signing key' }
        $env:TAURI_SIGNING_PRIVATE_KEY_PATH = "$dir/test.key"
        $env:LOREWEAVE_TEST_PUBLIC_KEY = (Get-Content -Raw -LiteralPath "$dir/test.key.pub").Trim()
    }
    node $cli signer sign --app-version $version $setup | Out-Null
    if ($LASTEXITCODE) { throw 'Signing failed' }
    $env:TAURI_SIGNING_PRIVATE_KEY = $null
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $null
    $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $null
    $asset = @{
        url = "https://github.com/husterhyx/Loreweave/releases/download/v$version/$name"
        signature = (Get-Content -Raw -LiteralPath "$setup.sig").Trim()
    }
    @{ version = $version; platforms = @{ 'windows-x86_64' = $asset } } |
        ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8NoBOM -LiteralPath "$dir/latest.json"
    $env:LOREWEAVE_UPDATE_DIR = $dir
    $profileArgs = @(if ($Release) { '--release' })
    node scripts/test-artifact.mjs signature @profileArgs
    if ($LASTEXITCODE) { throw 'Updater rejected the signed release or accepted invalid data' }
} finally {
    if (!$Release) {
        foreach ($file in @('test.key', 'test.key.pub', $name, "$name.sig", 'latest.json')) {
            $path = Join-Path $dir $file
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
        }
        [IO.Directory]::Delete($dir)
    }
}
