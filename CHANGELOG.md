# Changelog

All notable changes to `firstday` are documented here. Format: Keep a Changelog; versioning: SemVer.

## [Unreleased]

## [0.2.0] - 2026-12-20

### Added

- `firstday status` now surfaces the failure itself, not just the stage table: the failed stage's message, the exact reproduce command, and the tail of its output appear in both the table and `--json` (`failure: {stage, message, reproduce, output}`). A failed run is resumable, and this is the information you need to make it green.
- Scaffold stage (`--scaffold`, opt-in): a convention-following branch name (`fix/<issue>-<slug>`, honoring `feat/`-style or dash separators and the issue number), failing-test skeleton generation for node:test/vitest/jest/mocha/pytest/go/cargo (mirrors the existing test layout, never overwrites an existing file), a conventional-commit `commit-msg` hook when the repo's history uses them, and a real red-test proof: the skeleton is executed, a green result is a stage failure with the branch rolled back, and a dirty tree or existing branch is refused rather than reused.
- Draft PR creation: `gh pr create --draft` (body filled from the repo's own PR template) runs only when `gh` is authenticated and a fork remote is configured; otherwise `.firstday/PR.md` + `.firstday/scaffold.patch` are written with instructions. It pushes only to the fork, never force-pushes, `--no-pr` skips it, and a dry-run prints the exact commands it would run.
- `firstday adapters [path] [--json]`: the supported toolchain/environment adapters and, for a repo, their live detection confidence from the same detector the pipeline uses.
- `firstday onboard [path|--repo <r>] [--apply] [--json]`: generates ONBOARDING.md (toolchain, layout, entry points, where to start, tests, suggested first issues, conventions, workflow). Prints it by default; `--apply` writes exactly `.firstday/ONBOARDING.md`.
- Provision ladder execution (`--provision auto|devcontainer|nix|mise|asdf|local`): probes each rung, prepares the first available environment and runs install/tests inside it; dry-runs report the planned ladder, explicit failures are fatal, and `--resume` reconstructs the recorded environment.
- Flags: `--issue <n>` (skip matching, use the requested issue), `--no-tour` (skip tour generation and `TOUR.md`), and `--editor vscode|cursor|zed|jetbrains|none` (open the editor after a successful `--apply`; a dry-run only prints the command).
- Remote repo input: `firstday owner/repo`, `https://github.com/owner/repo` and `git@github.com:owner/repo.git` clone into `~/.cache/firstday/repos/<owner>/<repo>` (`FIRSTDAY_CACHE_DIR` overrides) and reuse an existing clone; a local directory always wins, and the user's own checkout is never touched.
- `firstday clean <path> [--json]`: removes exactly what `--apply` created (`<path>/.firstday/`), the inverse of creation per SPEC §6. Reports whether anything was removed.
- Native test-runner detection: `go test ./...` when `go.mod` is present and `cargo test` when `Cargo.toml` is present (both high confidence, after a package.json script or Makefile target). Python gets `python -m pytest` only when pytest is actually configured (pytest.ini, conftest.py or `[tool.pytest]`) - a bare pyproject is not evidence.

### Changed

- A Rust repo without a Makefile/CI test step now verifies with `cargo test` instead of ending UNVERIFIED.
- CI workflow test detection reads `run: |` / `run: >` block scalars line by line. A multi-line `run:` used to hide the real test command (the workflow marker itself was never a command), so common CI files now yield the command they actually run.

### Fixed

- `--resume` now records `resumed: true` in the saved state when it actually resumed a previous run (it only recorded the false case), and a failed verify stage records its message in state so `status` can explain the failure.

## [0.1.0] - 2026-12-04

### Added

- Initial public release: clone to first merged PR in 60 seconds — v0: detect, verify, map, match, tour
- 139 tests covering the CLI, core logic, invalid input and cross-platform paths.
- CI matrix (Node 20/22/24), CONTRIBUTING.md, SECURITY.md with a direct security contact.
- Zero runtime dependencies; Node >= 20; Apache-2.0 licensed.
