# CLI Command Reference

## Global Options

| Flag            | Description                                                    |
| :-------------- | :------------------------------------------------------------- |
| `-v, --version` | Print the DRC version, platform, and Node.js runtime version   |
| `-h, --help`    | Print general or command-specific usage documentation          |
| `--no-color`    | Disable ANSI colors (also respects `NO_COLOR` and `TERM=dumb`) |

## Exit Codes

| Exit Code | Meaning                                                                            |
| :-------- | :--------------------------------------------------------------------------------- |
| `0`       | The command completed successfully                                                 |
| `1`       | Scan met the failure threshold, a patch failed to apply, or verification failed    |
| `2`       | Usage error, invalid CLI option, invalid target directory, or unsupported platform |

For scan, fix, and verify, specify `--platform` in non-interactive runs when the target is ambiguous or unknown.

## `drc scan [path]`

Scans a project directory (defaults to `.`) in read-only mode. Syntax errors are reported in every format and return exit code `1` unless `--fail-on none` is set.

```bash
drc scan .
drc scan ./my-app --platform vercel
drc scan ./my-app --platform railway
drc scan . --format json
drc scan . --format sarif
drc scan . --fail-on warning
```

### Options

- `-p, --platform <vercel|railway|render>`: Explicitly set target deployment platform.
- `-f, --format <terminal|json|sarif|baseline>`: Output format (default: `terminal`).
- `--fail-on <critical|warning|info|none>`: Minimum severity that causes exit code `1` (default: `critical`).
- `--fail-on-incomplete` returns exit code `1` when traversal, reads, or syntax errors leave coverage partial, even with `--fail-on none`.
- `--service <name|directory>` selects one package. Findings in the report use paths relative to the workspace.
- `--baseline <file>` reports new and existing findings and applies the failure threshold to new findings. Baseline comparisons require complete coverage.
- `--non-interactive`: Fail with exit code `2` instead of prompting when platform cannot be inferred.

JSON reports include `coverage.partial`, `coverage.discoveredFiles`, and a `coverage.skipped` list with paths and reason codes. SARIF carries the same data under `runs[0].properties.coverage`. Discovery counts include files encountered by the walker. A count of unseen files is unavailable when traversal stops before reading a subtree.

## `drc explain <ruleId>`

Prints a comprehensive explanation of a rule (`DRC001`–`DRC012`), including why it happens, how it impacts deployment, remediation examples, and official platform documentation links.

```bash
drc explain DRC001
drc explain DRC003 --platform vercel
```

## `drc fix [path]`

Generates safe patches for eligible findings, displays unified diffs with secret redaction, prompts for approval (or auto-applies `safe-auto` fixes), validates generated syntax, and re-scans the project.

```bash
drc fix
drc fix --dry-run
drc fix ./my-app --platform railway --yes
drc fix . --service apps/api --platform railway --dry-run
```

Use `--service` with the same package name or directory accepted by `scan` and `verify`. DRC previews source edits individually and applies the approved edits together per file. It reports overlapping edits and changes detected since the preview.

## `drc verify [path]`

Use `--service <name|directory>` to verify one package in a monorepo. For example, `drc verify . --service apps/api --build --startup --allow-exec` runs both scripts in `apps/api`. The selector accepts a directory relative to the target workspace or a unique package name. A matching directory takes precedence. Use `--service .` to select the root package.

Service verification reads the selected package’s source, deployment configuration, and environment templates. Nested packages are checked separately when selected. The service’s package manager declaration or lockfile takes precedence over the workspace root’s package manager.

Re-runs static analysis and configuration validation, and optionally performs opt-in production build (`--build`) or controlled startup health checks (`--startup`). Verification passes when every requested check passes. The startup probe expects an HTTP 2xx or 3xx response. It defaults to `GET /`, and `--health-path /health` selects a different local endpoint. Build and startup commands use the target root’s declared package manager, then its lockfile, with npm as the fallback. Use `--no-exec` on its own for static verification.

```bash
drc verify
drc verify --platform vercel
drc verify --build --allow-exec
drc verify --startup --health-path /health --allow-exec
drc verify --no-exec
```

## Review new findings in a pull request

Capture a baseline from reviewed source using the same platform and package as the PR check. Commit the generated file to the base branch. Capture requires complete coverage and writes versioned fingerprints to standard output.

```bash
mkdir -p .drc
drc scan . --service apps/api --platform railway --format baseline > .drc/api-baseline.json
```

This GitHub Actions example reads the baseline from the base commit, so changes to the baseline within a PR require separate review. Set the repository variable `DRC_VERSION` to an exact published version with baseline support.

```yaml
name: Deployment preflight
on: pull_request
permissions:
  contents: read
jobs:
  deployment-preflight:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - shell: bash
        env:
          BASE_SHA: ${{ github.event.pull_request.base.sha }}
          DRC_VERSION: ${{ vars.DRC_VERSION }}
        run: |
          : "${DRC_VERSION:?Set DRC_VERSION to a published version with baseline support}"
          git show "${BASE_SHA}:.drc/api-baseline.json" > "$RUNNER_TEMP/drc-baseline.json"
          npm exec --yes --package="deployment-reality-check@${DRC_VERSION}" -- \
            drc scan . --service apps/api --platform railway \
            --baseline "$RUNNER_TEMP/drc-baseline.json" --fail-on critical --fail-on-incomplete
```

Existing findings stay visible with an `unchanged` label. An extra occurrence of the same issue is new, and a complete scan counts missing baseline findings as resolved.
