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

- `-p, --platform <vercel|railway>`: Explicitly set target deployment platform.
- `-f, --format <terminal|json|sarif>`: Output format (default: `terminal`).
- `--fail-on <critical|warning|info|none>`: Minimum severity that causes exit code `1` (default: `critical`).
- `--non-interactive`: Fail with exit code `2` instead of prompting when platform cannot be inferred.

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
```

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
