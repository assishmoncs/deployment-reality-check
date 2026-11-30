# Beta implementation plan

The first beta series started from `main` at `c199dde`. The upgrade roadmap below starts from `beta` at `b247171`.

## First beta commits

| Area               | Finding on main                                                                                                                                                     | Beta change and acceptance check                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub Actions     | Push validation runs on main only.                                                                                                                                  | Run CI and Security for beta pushes and PRs targeting beta. Check all six OS and Node combinations, the dependency audit, and CodeQL.                                                                   |
| Railway config     | The TOML parser strips quoted hashes, accepts malformed values, and can write into inherited object state. Command checks miss TOML and some incorrect JSON values. | Use a TOML parser, report syntax errors without source excerpts, and check base build and start command fields in JSON and TOML. Cover quoted hashes, arrays, malformed values, and mixed config types. |
| Platform selection | Fix and verify can fall back to Vercel when the deployment target is unknown. Conflicting config files can be resolved by a framework guess.                        | Prompt in an interactive terminal. In CI and other non-interactive runs, require an explicit platform when the signals conflict or are insufficient.                                                    |
| Verification       | A nested lockfile can select the package manager for a root command. The health probe always requests the root URL.                                                 | Select the root declaration, then the root lockfile, then npm. Accept `--health-path` and verify an app whose root returns 404 while its health endpoint succeeds.                                      |
| Vercel Express     | The listen rule warns on the supported Express port listener pattern.                                                                                               | Recognize Express listeners in documented entry files and keep Railway fixed-port checks. [Vercel Express documentation](https://vercel.com/docs/frameworks/backend/express#using-a-port-listener)      |

## Upgrade roadmap

The next release should let a team answer three questions in a pull request. Which service did DRC check? How much of it could DRC inspect? Which deployment risks did this change introduce?

The beta baseline includes 12 rules, Vercel and Railway support, and service selection for `verify`. All 57 tests passed locally. The six OS and Node CI jobs, dependency audit, and CodeQL passed on the baseline commit. [CI results](https://github.com/assishmoncs/deployment-reality-check/actions/runs/46391745478) · [Security results](https://github.com/assishmoncs/deployment-reality-check/actions/runs/46391745500)

### 1. Show when a scan is incomplete

**First pull request.** Start in `src/discovery/file-walker.ts`, `src/commands/scan.ts`, and the three reporters. The walker already records skips and defaults to 5,000 files, ten levels, and 1 MiB per file. Give limit and read failures stable reason codes. Report where traversal stopped and why. Pruning a directory leaves the number of unseen descendants unknown.

**Acceptance.** Force each limit with a fixture. Terminal, JSON, and SARIF must agree on whether the scan was partial. Preserve existing JSON fields and default exit behavior. A proposed `--fail-on-incomplete` flag makes a partial scan exit 1 even with zero findings. A project containing only ordinary ignored directories and valid source passes.

### 2. Use one service boundary across scan, fix, and verify

Reuse the existing package selector in `scan` and `fix`. Resolve the package once per command, show its workspace-relative path, and use that same directory for discovery, diff generation, writes, and the post-fix scan. Keep the workspace path available to reporters so a CI annotation opens the right file.

**Acceptance.** Use a fixture with two services that both have `src/index.ts` and conflicting environment templates. Scanning either by name or directory yields the same findings. A dry run produces a diff with zero writes. Applying it changes only the selected service. Ambiguous names return exit 2 before any write.

### 3. Make individual autofixes reliable in a busy file

Carry syntax-node source ranges from discovery into the patch planner. Group approved edits by file, detect overlaps, validate the resulting file, and reuse the existing hash check and atomic write. Start with localhost URLs and frontend environment reads, where repeated expressions can look identical.

**Acceptance.** Put two identical literals, a comment containing the literal, and two findings on the same line in one fixture. Approve just one edit and check the exact resulting bytes. A second run must be idempotent. An overlapping edit or a concurrent file change must leave the affected file intact and explain the conflict.

### 4. Let teams gate pull requests on new findings

Build an opt-in baseline from the service-aware JSON report. Identify a finding using its rule, platform, service, relative path, and normalized evidence. Keep raw secrets out of the baseline. Provide a copyable GitHub Actions example that scans the PR and compares it against a reviewed baseline from the base branch.

**Acceptance.** An existing warning and a line-number shift pass the example check. A newly introduced critical finding fails it. Two occurrences in one file remain distinguishable, a resolved finding disappears from the active count, and a partial scan remains visible. Validate the workflow in a sample PR before documenting it for users.

### 5. Add Render support for Node web services

Use the service boundary from milestone 2 to map a Render Blueprint entry to the package it deploys. Start with build and start commands, port binding, and writes to local storage. Distinguish configuration DRC can read from settings the operator must confirm in the dashboard. [Render Blueprint reference](https://render.com/docs/blueprint-spec) · [Render web services](https://render.com/docs/web-services)

**Acceptance.** Test a Blueprint with two services, a valid web service, a loopback-only listener, and local storage both inside and outside a configured disk mount. Each finding must identify the affected service and provide evidence. Run the existing Vercel and Railway fixtures alongside the Render cases.

### Release checks and sequencing

Treat milestones 1 and 2 as the first release candidate. Milestones 3 and 4 can then ship independently. Start Render after service ownership is stable. Keep each milestone independently reviewable on `beta`.

- Validate lockfile changes with the npm version pinned in CI. Require the full Linux, macOS, and Windows matrix, audit, and CodeQL to pass on the candidate commit.
- Install the actual npm tarball into a clean consumer directory in CI. Run the installed executable against a healthy service and an intentionally broken service, and assert their exit codes.
- Extend the labeled fixture set with a known failure and a healthy counterpart for each new detection. Track false positives and missed findings separately. Record scan time on a fixed large workspace before choosing a performance target.
- Publish CLI examples and changes to flags, report fields, and exit codes with each release. Promote a beta candidate once its acceptance cases and package checks pass.

The first local benchmark used three packages with 1,000 JavaScript files each. A complete JSON scan of all 3,003 files took 6.27–7.03 seconds over three CLI runs on Windows with Node.js 24.11.1. Use the same file count and package layout when comparing future changes.
