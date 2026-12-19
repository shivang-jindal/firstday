# firstday â€” clone to first merged PR in 60 seconds

[![ci](https://github.com/shivang-jindal/firstday/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/firstday/actions/workflows/ci.yml)

> **The flagship.** One command: environment up, architecture tour, matched issue,
  branch ready, failing test written, draft PR opened.
> Bundles `ctxc` + `issue-radar` + `dxlint` + `snipci` into the moment that actually matters.

**Archetype:** CLI (`npx @nexhigh/firstday owner/repo`) Â· **Buzz:** ðŸ”¥ðŸ”¥ðŸ”¥ Â· **Overpowered:** ðŸ’ŠðŸ’ŠðŸ’ŠðŸ’ŠðŸ’Š

---

## Install

Requires Node.js >= 20. Zero dependencies â€” nothing to install besides this package.

```bash snipci="skip reason=install"
npm install -g @shivang-jindal/firstday    # or: npx @shivang-jindal/firstday --help (no install)
firstday --help
```

## 60-second demo

```bash snipci="skip reason=demo"
node src/cli.js <path>
```

## The problem

The single most expensive moment in open source is **day one.** The funnel:

```
lands on repo â†’ reads README â†’ clones â†’ dev env breaks â†’ gives up     (~40%)
              â†’ env works â†’ picks an impossible issue â†’ stalls        (~30%)
              â†’ opens a PR â†’ doesn't know conventions â†’ rejected/quiet (~20%)
              â†’ merged ðŸŽ‰                                              (â€¦the rest)
```

Every OSS program on earth is trying to fix this with *more documentation.*
Documentation isn't the fix. **A working state is the fix.**

Devcontainers, Gitpod, and Codespaces solved the *environment* half and stopped
there. Nobody solved "okay, but what do I *do* now?"

## The idea

```bash
$ npx @nexhigh/firstday vercel/next.js
  â”€â”€ environment â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ âœ… node 22 + pnpm, 38s
  â”€â”€ map â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ ctxc Â· 6 hotspots loaded
  â”€â”€ your issue â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ #61234 â˜…0.87 (issue-radar)
  â”€â”€ tour â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ "route handler resolution"
       src/server/render.tsx â†’ â€¦ â†’ the 4 files you'll touch
  â”€â”€ branch â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ fix/route-handler-docs
  â”€â”€ failing test â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ test/docs/routes.test.ts (red)
  â”€â”€ conventions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ commit: conventional Â· tests: vitest

  Ready. Open your editor?  [y/N]
```

Sixty seconds later the newcomer is in an editor with a **red test that
reproduces the issue**, a map of exactly which 4 files matter, and a branch
already following repo conventions. The psychological shift is total: this is no
longer "a repo I might contribute to," it's "my PR in progress."

## Why it wins

- **It compresses the entire funnel into one command.** Competitors solve a
  slice (env) or a doc (guide). This solves the *outcome*.
- **It's the product version of three primitives.** `ctxc` gives the map,
  `issue-radar` gives the match, `snipci` guarantees the quickstart works. Each
  primitive is useful alone; together they're a demo nobody forgets.
- **Demo-ability is insane.** A 30-second terminal GIF of "npx @nexhigh/firstday <repo>"
  going from nothing to a red test is the most shareable dev-tool clip possible.
- **Framing for maintainers:** "your project's contributor conversion rate" is a
  metric they've never had and instantly want.

## Who wants it

Individual newcomers (obviously), but the **buyer** is the project: maintainers
and foundations whose entire existence depends on a steady stream of
contributors. Hacktoberfest programs, university clubs, company OSS programs.

## Features

**v0 (weekend):** detect toolchain â†’ build devcontainer or use local â†’ run tests
until green â†’ print "first good issue" from a static list.
**v1:** `ctxc` integration for the tour Â· `issue-radar` for matching Â· failing-
test skeleton generation Â· branch + conventional-commit setup Â· draft PR with
repo's own template Â· `--codespace` fallback.
**v2:** interactive walkthrough ("explain this function to me" wired to `.ctx/`),
post-merge celebration + credit graph, maintainer dashboard (how many firstdays
completed, conversion to merged), `firstday onboard` for companies' own repos.

## Architecture

```
firstday CLI
 â”œâ”€ detect      toolchain fingerprints â†’ devcontainer / mise / codespace
 â”œâ”€ provision   docker Â· podman Â· gh codespace Â· local
 â”œâ”€ map         ctxc build  â†’ .ctx/MAP.md + symbols.db
 â”œâ”€ match       issue-radar â†’ issue + fingerprint score
 â”œâ”€ tour        .ctx + issue diff â†’ call-path narrative (4-8 files)
 â”œâ”€ scaffold    branch Â· failing test from issue repro Â· commit-msg hook
 â””â”€ open        draft PR w/ repo template Â· links to tour + test
```

Everything is deterministic except the tour text. Keep the model *optional* â€”
the tour degrades to a file list if no API key.

## Growth loop

1. **The GIF.** `npx @nexhigh/firstday <famous-repo>` â†’ Twitter/HN/Reddit. This is 80% of
   the launch.
2. **Maintainer embed:** a `Try it` button on the repo homepage and in
   CONTRIBUTING: `npx @nexhigh/firstday .`. One line of copy for them to add.
3. **Education market:** bootcamps and university clubs run entire classes off
   it. Sticky, annual, and extremely loyal.
4. **Data flywheel:** completed firstdays â†’ merged-PR outcomes â†’ better matching
   (shared, anonymized, opt-in) â†’ higher conversion â†’ more embeds.

## Competitors & wedge

| Existing | Gap you exploit |
|----------|-----------------|
| Gitpod / Codespaces / devcontainers | Environment only â€” "now what?" |
| `good first issue` lists | Discovery only, no environment |
| CONTRIBUTING.md | Static docs; people don't read walls of text |
| AI coding agents | Start from zero context, no repo conventions, no matched issue |

**Wedge:** the end-to-end outcome. Nobody ships "green test in your editor."

## 48-hour MVP

1. Day 1 AM: toolchain detection + devcontainer/local provisioning + test-run loop.
2. Day 1 PM: static `good-first-issue` fetch + branch + PR template.
3. Day 2 AM: tour = "top 5 files by churn in the issue's area" + a hard-coded
   prompt template for the narrative.
4. Day 2 PM: record the 30s GIF against 3 famous repos. Post it. That's the test.

## Monetization (open core)

- Free: public repos, local execution, forever.
- **Maintainer tier:** embeddable button, conversion dashboard, custom onboarding
  steps, private-repo support, "office hours" mode.
- **Enterprise:** internal-repo onboarding for new hires + OSS program metrics.

## Risks

- **"It works on my machine" risk is existential.** Ship conservative detection,
  always offer the devcontainer fallback, never claim success without a green test.
- **Repo heterogeneity.** Start with 10 ecosystems you can support well.
- **Maintenance burden of matching many repos' toolchains.** Community
  "adapters" (a JSON fingerprint per ecosystem) keep it manageable.

## Build & test

Zero runtime dependencies - Node >= 20 only. No `npm install`, no lockfile.

```bash
# run from the firstday directory
node src/cli.js --help
node src/cli.js <path>          # dry-run: plan + handoff card, writes nothing
node src/cli.js owner/repo      # clone into ~/.cache/firstday/repos, then run there
node src/cli.js <path> --apply  # writes <path>/.firstday/ (state.json, TOUR.md, plan.json)
node src/cli.js <path> --json   # machine-readable report
node src/cli.js <path> --resume # skip stages recorded ok; rerun the failed one
node src/cli.js <path> --issue 42        # skip matching; use issue 42
node src/cli.js <path> --no-tour        # no tour stage, no TOUR.md
node src/cli.js <path> --apply --provision local  # force the host toolchain
node src/cli.js <path> --apply --editor vscode   # open the editor when ready
node src/cli.js <path> --apply --scaffold        # branch + failing test + hooks (+ draft PR)
node src/cli.js <path> --scaffold                # dry-run: print the exact commands
node src/cli.js <path> --apply --scaffold --no-pr  # scaffold without any PR/patch step
node src/cli.js adapters [path]  # supported toolchains (+ live confidence for a repo)
node src/cli.js onboard <path>   # print ONBOARDING.md (--apply writes .firstday/ONBOARDING.md)
node src/cli.js status <path>   # read-only stage table for a previous run
node src/cli.js clean <path>    # remove <path>/.firstday (exact inverse of --apply)
node --test test/               # 219 tests
```

## v0 status

**Shipped, covered by 219 passing tests:**

- **Detect**: a toolchain matrix from pure filesystem signals - JS package
  manager (multiple lockfiles detected as ambiguous instead of guessed),
  Python env (uv/poetry/pip), test command (package.json script > Makefile >
  native Go/Rust runner > explicit pytest config > CI workflow), languages,
  monorepo, devcontainer/nix, tool versions; anything
  below `high` confidence becomes a `needsInput` question, never a guess
- **Verify**: runs the real install + test through an injected runner -
  `FIRSTDAY_VERIFY=1` in the environment, one retry for flaky detection
  (flagged loudly, never hidden), process-tree timeout kill, and an exact
  reproduce command on red. No green test, no "ready"
- **Map**: deterministic heuristics (structure, entry points, LOC +
  import-degree hotspots, test topology, import edges) with optional `ctxc`
  deep-map integration that degrades honestly (dry-run skips the build,
  failure warns and falls back, nothing is invented)
- **Match**: optional `issue-radar` integration plus a static fallback
  (good-first-issue doc mentions + TODO/FIXME clusters); "no match found" is a
  first-class, honest result
- **Tour**: BFS along import edges from the entry point toward the matched
  area (LOC-rank fallback), with citation verification - every rendered
  `path:line` is checked to exist and broken citations are dropped
- **Safety rails**: dry-run is byte-for-byte read-only (asserted by tree
  fingerprints in the suite), `--apply` writes only inside `<path>/.firstday/`
  via a path-traversal-proof confined writer, and failed stages persist so
  `--resume` can continue
- **Output**: a handoff card with real durations and honest
  UNVERIFIED/flaky states, `--json`, and exit codes
  0 ready / 1 warnings / 2 usage / 3 stage failure
- **`status <path>`**: a strictly read-only stage table over a previous run's
  `.firstday/state.json` - per-stage status, duration, and timestamp; a failed
  stage prints its message, the exact reproduce command, the tail of its
  output (also in `--json` as `failure`), and the `--resume` command; no state
  at all is an honest exit 3, never a fresh run
- **`clean <path>`**: removes exactly what `--apply` created (`<path>/.firstday/`)
  and nothing else - the inverse property is asserted by tree fingerprints;
  `--json` reports whether anything was removed
- **Remote input**: `owner/repo` and GitHub URL forms are parsed strictly
  (GitLab URLs, bare names, extra segments are rejected, never guessed) and
  cloned into a managed cache with `git clone --depth 1`; an existing clone is
  reused, a non-clone cache path is refused rather than overwritten, and clone
  failures report git's own stderr
- **Flags**: `--issue <n>` skips matching and uses the requested issue without
  inventing metadata; `--no-tour` removes the tour stage and `TOUR.md`
  entirely; `--editor vscode|cursor|zed|jetbrains|none` opens the editor only
  after a successful `--apply` (a dry-run prints the exact command instead)
- **Provision ladder**: `--provision auto|devcontainer|nix|mise|asdf|local`
  probes each rung with a read-only `--version`, prepares the first that works
  (`devcontainer up`, `nix develop`, `mise/asdf install`) and runs install +
  tests *inside* it; a dry-run only reports the planned ladder, a failed rung
  falls through in auto mode but is fatal when explicitly requested, and the
  chosen strategy is persisted so `--resume` reconstructs the environment
- **Scaffold (opt-in)**: `--scaffold` with `--apply` creates a branch named from
  the repo's own conventions (`fix/<issue>-<slug>`, honoring `feat/` vs `feat-`
  and the issue number), a failing test skeleton next to the tour's anchor
  (node:test / vitest / jest / mocha / pytest / go / cargo, mirroring the
  existing test layout and never overwriting an existing file), and a
  conventional-commit `commit-msg` hook when the history uses them. The
  skeleton is actually executed: a green result is a failure and the branch is
  rolled back - red is the proof. A dirty tree or an existing branch is
  refused, never reused
- **Draft PR**: `gh pr create --draft` (with the repo's own PR template in the
  body) runs only when `gh` is authenticated *and* a fork remote is configured;
  otherwise firstday writes `.firstday/PR.md` + `.firstday/scaffold.patch` with
  instructions. It pushes only to your fork, never force-pushes, and a dry-run
  prints the exact command (`--no-pr` skips the step entirely)
- **`adapters [path]`**: the supported toolchain/environment adapters, and for
  a repo their live detection confidence from the same `detect()` the pipeline
  uses (never a static marketing list)
- **`onboard [path|--repo r]`**: generates ONBOARDING.md for a repo - toolchain,
  layout, entry points, where to start, tests, suggested first issues,
  conventions, workflow. Prints it by default; `--apply` writes exactly
  `.firstday/ONBOARDING.md`

**Deferred (v1+, documented, not silently dropped):** the codespace rung (it creates remote, billable resources), automatic worktree isolation for `--scaffold` (it runs opt-in in the target checkout and refuses a dirty tree), and LLM tour narration (deterministic and model-optional by design).
