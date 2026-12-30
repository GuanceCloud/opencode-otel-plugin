# Changelog

All notable changes to this project will be documented in this file.

## [0.1.9] - 2026-12-30

The Windows installer now downloads OpenCode and MiMo archives from `OSS_ENDPOINT` when configured. An explicit `OPENCODE_OTEL_ARCHIVE_URL` still takes priority.

## [0.1.8] - 2026-12-30

OpenCode and MiMo can redact telemetry by content category and validate rules offline. Invalid policies suppress captured content. See [Telemetry privacy](docs/telemetry-privacy.md).

## [0.1.7] - 2026-12-28

Collect OpenCode 2 session events, including model usage and tool calls. Verified locally with OpenCode 2.6.7.

A normal update preserves existing settings, including preview. To disable content capture on a previous preview installation, reinstall with `--capture-content none` and restart OpenCode.

## [0.1.6] - 2026-09-20

### Added

- Added native MiMo host support with variant-aware configuration, installers, and fail-open startup behavior

### Fixed

- Removed production dependency command symlinks from release archives so Windows `tar.exe` can extract the plugin without Developer Mode or elevated symlink privileges
- Disabled macOS metadata emission and added release-archive checks that reject symbolic links and AppleDouble metadata

### Security

- Replaced credential-like values in customer installation examples with explicit placeholders

### Changed

- Updated pinned-version installation examples for the current release
- Removed the type-only OpenCode SDK and development caches from the bundled runtime, reducing archive size and avoiding unrelated Node.js engine warnings during packaging
- Replaced the custom `ttft` millisecond attribute with the OpenTelemetry `gen_ai.response.time_to_first_chunk` attribute expressed in seconds

## [0.1.5] - 2026-09-08

### Fixed

- Prevented missing MCP values from causing telemetry serialization failures
- Isolated telemetry hook and diagnostic logger failures from OpenCode business execution

### Added

- Added regression coverage for missing MCP fields and hook failure isolation
- Added versioned archives and SHA-256 checksums to release assets

## [0.1.4] - 2026-07-30

### Added

- Windows PowerShell release installer: `install-release.ps1`
- Windows local installer: `scripts/install.ps1`

### Changed

- Added Windows installation examples to README and customer install documentation
- Included `install-release.ps1` in release assets

## [0.1.3] - 2026-07-30

### Changed

- Stopped running `npm ci` on customer machines during installation
- Bundled production runtime dependencies directly into the release archive
- Reduced installer sensitivity to host Node/npm dependency-engine warnings

### Documentation

- Clarified that runtime dependencies are prepackaged in the release asset
- Updated customer install guide to reference `v0.1.3`

## [0.1.2] - 2026-07-30

### Changed

- Simplified `README.md` into a shorter customer-facing overview
- Removed remaining Chinese text from repository files
- Kept release installation as the primary delivery path

### Documentation

- Updated customer install guide to reference `v0.1.2`

## [0.1.1] - 2026-07-30

### Added

- Release-based installer workflow for customer deployment
- `install-release.sh` for GitHub Release installation
- `scripts/install.sh` for local runtime installation into `~/.config/opencode`
- `scripts/install-config.mjs` for updating `opencode.json` and `gtrace.json`
- `scripts/package-release.sh` for generating release assets
- Customer-facing installation guide in `docs/install-customer.md`

### Changed

- Switched recommended installation method from Git source checkout to fixed release installer semantics
- Auto-configure `experimental.openTelemetry=false` during installation
- Auto-inject `To-Headless=true` for GTrace installs
- Simplified customer installation and upgrade flow to a single `curl | bash` command

## [0.1.0] - 2026-07-30

### Added

- Initial OpenCode OTel plugin release
- OTLP trace and metrics export for OpenCode hooks
- `gtrace.json` support under `~/.config/opencode`
- Minimal upload success/failure logging in `~/.config/opencode/gtrace-hook.log`
