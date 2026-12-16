# Changelog

All notable changes to `firstday` are documented here. Format: Keep a Changelog; versioning: SemVer.

## [Unreleased]

### Added

- Remote repo input: `firstday owner/repo`, `https://github.com/owner/repo` and `git@github.com:owner/repo.git` clone into `~/.cache/firstday/repos/<owner>/<repo>` (`FIRSTDAY_CACHE_DIR` overrides) and reuse an existing clone; a local directory always wins, and the user's own checkout is never touched.
- `firstday clean <path> [--json]`: removes exactly what `--apply` created (`<path>/.firstday/`), the inverse of creation per SPEC §6. Reports whether anything was removed.
- Native test-runner detection: `go test ./...` when `go.mod` is present and `cargo test` when `Cargo.toml` is present (both high confidence, after a package.json script or Makefile target). Python gets `python -m pytest` only when pytest is actually configured (pytest.ini, conftest.py or `[tool.pytest]`) - a bare pyproject is not evidence.

### Changed

- A Rust repo without a Makefile/CI test step now verifies with `cargo test` instead of ending UNVERIFIED.

## [0.1.0] - 2026-12-04

### Added

- Initial public release: clone to first merged PR in 60 seconds — v0: detect, verify, map, match, tour
- 139 tests covering the CLI, core logic, invalid input and cross-platform paths.
- CI matrix (Node 20/22/24), CONTRIBUTING.md, SECURITY.md with a direct security contact.
- Zero runtime dependencies; Node >= 20; Apache-2.0 licensed.
