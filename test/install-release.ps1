# Run with powershell -NoProfile -File test/install-release.ps1 or pwsh.
$ErrorActionPreference = "Stop"
$Installer = Join-Path $PSScriptRoot "../install-release.ps1"

function Invoke-WebRequest($Uri, $OutFile) {
  if ($Uri -ne $Expected) { throw "Expected $Expected, got $Uri" }
  throw "Download intercepted"
}

function Test-Download($Expected, $Version = "latest") {
  try {
    & $Installer -Version $Version
    throw "Expected a download"
  } catch {
    if ($_.Exception.Message -ne "Download intercepted") { throw }
  }
}

$env:OPENCODE_OTEL_REPO = $null
$env:OPENCODE_OTEL_RELEASE_ASSET_NAME = $null
$env:OPENCODE_OTEL_ARCHIVE_URL = $null
$env:OSS_ENDPOINT = $null
$GitHub = "https://github.com/GuanceCloud/opencode-otel-plugin/releases"
Test-Download "$GitHub/latest/download/opencode-otel-plugin.tar.gz"
Test-Download "$GitHub/download/v1.2.3/opencode-otel-plugin.tar.gz" "1.2.3"

$env:OSS_ENDPOINT = "https://example.org/agent_plugins/"
$Mirror = "https://example.org/agent_plugins/opencode-otel-plugin"
Test-Download "$Mirror/opencode-otel-plugin.tar.gz"
Test-Download "$Mirror/opencode-otel-plugin-v1.2.3.tar.gz" "1.2.3"
$env:OPENCODE_OTEL_RELEASE_ASSET_NAME = "custom.tar.gz"
Test-Download "$Mirror/custom.tar.gz" "v1.2.3"
$env:OPENCODE_OTEL_ARCHIVE_URL = "https://example.org/override.tar.gz"
Test-Download $env:OPENCODE_OTEL_ARCHIVE_URL
