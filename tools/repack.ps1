param(
  [string]$Source = '',
  [string]$Dist = (Join-Path $PSScriptRoot '..\dist')
)

# Packs the plugin source into a versioned tarball that the plugin manager can
# install with `install_bundle`. Packing from the source folder - instead of
# installing that folder directly - keeps the profile free of links, so moving
# or deleting the source never breaks the installed plugin.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# Two layouts are supported: a working copy with the bundle in a sibling folder,
# and a published repo where the bundle is the repository root.
if ($Source -eq '') {
  $nested = Join-Path $PSScriptRoot '..\dsh-live-wallpaper'
  $Source = if (Test-Path (Join-Path $nested 'package.json')) { $nested } else { Join-Path $PSScriptRoot '..' }
}

$Source = (Resolve-Path $Source).Path
$manifestPath = Join-Path $Source 'package.json'
if (-not (Test-Path $manifestPath)) { throw "no package.json in $Source" }
# A BOM makes the manifest invalid JSON for the plugin manager's own validation,
# which rejects the whole install; catch it here instead of after a failed install.
$head = [System.IO.File]::ReadAllBytes($manifestPath)
if ($head.Length -ge 3 -and $head[0] -eq 0xEF -and $head[1] -eq 0xBB -and $head[2] -eq 0xBF) {
  throw "package.json starts with a UTF-8 BOM; rewrite it without a BOM before packing"
}
$manifest = Get-Content -Raw $manifestPath | ConvertFrom-Json
$version = [string]$manifest.version
$name = [string]$manifest.name

New-Item -ItemType Directory -Force -Path $Dist | Out-Null
$stage = Join-Path $env:TEMP ('dshw-pack-' + [guid]::NewGuid().ToString('N'))
$package = Join-Path $stage 'package'
New-Item -ItemType Directory -Force -Path $package | Out-Null

# Only the runtime files: tools, tests and packing leftovers stay out.
$include = @('package.json', 'index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'README.md')
foreach ($file in $include) {
  $full = Join-Path $Source $file
  if (Test-Path $full) { Copy-Item $full (Join-Path $package $file) -Force }
}
$locale = Join-Path $Source 'locale'
if (Test-Path $locale) { Copy-Item $locale (Join-Path $package 'locale') -Recurse -Force }
# The detail documents each locale points at; a declared but missing file is an
# error on the plugin page, so they have to travel with the package.
$docs = Join-Path $Source 'docs'
if (Test-Path $docs) { Copy-Item $docs (Join-Path $package 'docs') -Recurse -Force }

$tarball = Join-Path $Dist ("{0}-{1}.tgz" -f $name, $version)
if (Test-Path $tarball) { Remove-Item $tarball -Force }
tar -czf $tarball -C $stage package
Remove-Item $stage -Recurse -Force

Write-Output ("packed {0} {1}" -f $name, $version)
Write-Output ("tarball: {0} ({1} bytes)" -f $tarball, (Get-Item $tarball).Length)
Write-Output 'install it with the plugin manager, for example:'
Write-Output ('  dsh plugin --profile desktop add "{0}"' -f $tarball)
