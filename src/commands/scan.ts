import * as fs from 'fs';
import * as path from 'path';
import { Finding, PlatformId, SEVERITY_ORDER, Severity } from '../core/finding';
import { RuleEngine } from '../core/rule-engine';
import { getAllRules } from '../core/rule-registry';
import { resolveProjectScope, getProjectParseErrors } from '../discovery';
import { ProjectManifest } from '../core/project-manifest';
import { describeScanCoverage, workspaceFile } from '../reporting/coverage';
import {
  BaselineSummary,
  compareBaseline,
  findingFingerprint,
  renderBaseline,
} from '../reporting/baseline';
import { renderJsonScanReport } from '../reporting/json';
import { renderSarifScanReport } from '../reporting/sarif';
import { renderTerminalScanReport } from '../reporting/terminal';
import {
  isInteractiveTerminal,
  PLATFORM_SELECTION_REQUIRED,
  PromptAdapter,
  resolveTargetPlatform,
  TerminalPromptAdapter,
} from '../utils/prompts';

export interface ScanCommandOptions {
  targetDir: string;
  service?: string;
  failOnIncomplete?: boolean;
  baseline?: string;
  platform?: string;
  format?: 'terminal' | 'json' | 'sarif' | 'baseline';
  failOn?: 'critical' | 'warning' | 'info' | 'none';
  noColor?: boolean;
  nonInteractive?: boolean;
  promptAdapter?: PromptAdapter;
  version?: string;
}

export interface ScanCommandResult {
  exitCode: number;
  output: string;
  findings: Finding[];
  platform?: PlatformId;
}

export function shouldFailOnFindings(
  findings: Finding[],
  failOn: 'critical' | 'warning' | 'info' | 'none',
): boolean {
  if (failOn === 'none') return false;
  const thresholdWeight = SEVERITY_ORDER[failOn as Severity];
  return findings.some((f) => SEVERITY_ORDER[f.severity] >= thresholdWeight);
}

export async function executeScanCommand(options: ScanCommandOptions): Promise<ScanCommandResult> {
  const version = options.version ?? '1.0.0';
  const format = options.format ?? 'terminal';
  const failOn = options.failOn ?? 'critical';

  if (!['terminal', 'json', 'sarif', 'baseline'].includes(format)) {
    return {
      exitCode: 2,
      output: `Error: Invalid output format '${format}'. Supported formats: terminal, json, sarif.`,
      findings: [],
    };
  }

  if (!['critical', 'warning', 'info', 'none'].includes(failOn)) {
    return {
      exitCode: 2,
      output: `Error: Invalid --fail-on level '${failOn}'. Supported levels: critical, warning, info, none.`,
      findings: [],
    };
  }

  const resolvedPath = path.resolve(options.targetDir || '.');
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
    return {
      exitCode: 2,
      output: `Error: Target directory '${options.targetDir}' does not exist or is not a directory.`,
      findings: [],
    };
  }

  let manifest: ProjectManifest;
  let platform: PlatformId | null;

  try {
    manifest = resolveProjectScope(resolvedPath, options.service)();
    platform = resolveTargetPlatform({
      explicitPlatform: options.platform,
      inferredPlatforms: manifest.inferredPlatforms,
      primaryFramework: manifest.primaryFramework,
      detectedFrameworks: manifest.detectedFrameworks,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      exitCode: 2,
      output: `Error: ${msg}`,
      findings: [],
    };
  }

  if (!platform) {
    if (isInteractiveTerminal(options.nonInteractive) && format === 'terminal') {
      const prompter = options.promptAdapter ?? new TerminalPromptAdapter();
      platform = await prompter.selectPlatform();
    } else {
      return {
        exitCode: 2,
        output: PLATFORM_SELECTION_REQUIRED,
        findings: [],
      };
    }
  }

  const parseErrors = getProjectParseErrors(manifest, platform).map((error) => ({
    ...error,
    file: workspaceFile(manifest.servicePath, error.file),
  }));
  const allRules = getAllRules();
  const engine = new RuleEngine(allRules);
  const serviceFindings = engine.evaluateProject(manifest, platform);
  const findings = serviceFindings.map((finding) =>
    finding.file
      ? { ...finding, file: workspaceFile(manifest.servicePath, finding.file) }
      : finding,
  );
  const coverage = describeScanCoverage(manifest, platform);
  const scope = { platform, service: manifest.servicePath ?? null };
  if (format === 'baseline') {
    if (options.baseline !== undefined) {
      return {
        exitCode: 2,
        output: 'Error: Choose baseline capture or comparison.',
        findings,
        platform,
      };
    }
    if (coverage.partial) {
      return {
        exitCode: 1,
        output: 'Error: Baseline capture requires complete scan coverage.',
        findings,
        platform,
      };
    }
    return {
      exitCode: 0,
      output: renderBaseline(scope, serviceFindings.map(findingFingerprint)),
      findings,
      platform,
    };
  }
  let baseline: BaselineSummary | undefined;
  if (options.baseline !== undefined) {
    try {
      const comparison = compareBaseline(
        options.baseline,
        scope,
        serviceFindings.map(findingFingerprint),
      );
      baseline = comparison.summary;
      // A partial scan cannot establish that missing findings were resolved.
      if (coverage.partial) baseline = { ...baseline, resolved: 0 };
      for (const [index, finding] of findings.entries()) {
        findings[index] = {
          ...finding,
          baselineState: comparison.isNew[index] ? 'new' : 'unchanged',
        };
      }
    } catch (error) {
      return { exitCode: 2, output: 'Error: ' + (error as Error).message, findings: [], platform };
    }
  }

  const triggeredRules = new Set(findings.map((f) => f.ruleId));
  const applicableRulesCount = allRules.filter((r) =>
    r.definition.platforms.includes(platform!),
  ).length;
  const passedChecksCount = Math.max(0, applicableRulesCount - triggeredRules.size);

  let output: string;
  if (format === 'json') {
    output = renderJsonScanReport({
      version,
      targetPath: options.targetDir || '.',
      platform,
      manifest,
      findings,
      passedChecksCount,
      baseline,
    });
  } else if (format === 'sarif') {
    output = renderSarifScanReport({
      version,
      platform,
      findings,
      parseErrors,
      coverage,
      service: manifest.servicePath,
      baseline,
    });
  } else {
    output = renderTerminalScanReport(
      {
        version,
        targetPath: options.targetDir || '.',
        platform,
        manifest,
        findings,
        passedChecksCount,
        baseline,
      },
      { noColor: options.noColor },
    );
  }

  const exitCode =
    ((options.failOnIncomplete || options.baseline !== undefined) && coverage.partial) ||
    (failOn !== 'none' &&
      (parseErrors.length > 0 ||
        shouldFailOnFindings(
          findings.filter((finding) => finding.baselineState !== 'unchanged'),
          failOn,
        )))
      ? 1
      : 0;
  return {
    exitCode,
    output,
    findings,
    platform,
  };
}
