import { Finding, PlatformId } from '../core/finding';
import { ProjectManifest } from '../core/project-manifest';
import { getProjectParseErrors } from '../discovery';
import { redactSecrets } from '../utils/redactor';
import { describeScanCoverage, ScanCoverage, workspaceFile } from './coverage';
import { BaselineSummary } from './baseline';

export interface JsonScanReport {
  schemaVersion: '1.0.0';
  toolVersion: string;
  targetPath: string;
  platform: PlatformId;
  framework: string;
  isMonorepo: boolean;
  service?: string;
  coverage: ScanCoverage;
  baseline?: BaselineSummary;
  summary: {
    critical: number;
    warning: number;
    info: number;
    passed: number;
    totalFindings: number;
    autofixableCount: number;
  };
  findings: Finding[];
  parseErrors?: ProjectManifest['parseErrors'];
}

export function buildJsonScanReport(params: {
  version: string;
  targetPath: string;
  platform: PlatformId;
  manifest: ProjectManifest;
  findings: Finding[];
  passedChecksCount: number;
  baseline?: BaselineSummary;
}): JsonScanReport {
  const sanitizedFindings: Finding[] = params.findings.map((f) => ({
    ...f,
    message: redactSecrets(f.message),
    evidence: redactSecrets(f.evidence),
    suggestedFix: redactSecrets(f.suggestedFix),
  }));

  const parseErrors = getProjectParseErrors(params.manifest, params.platform).map(
    ({ file, error }) => ({
      file: workspaceFile(params.manifest.servicePath, file),
      error: redactSecrets(error),
    }),
  );

  const critical = sanitizedFindings.filter((f) => f.severity === 'critical').length;
  const warning = sanitizedFindings.filter((f) => f.severity === 'warning').length;
  const info = sanitizedFindings.filter((f) => f.severity === 'info').length;
  const autofixableCount = sanitizedFindings.filter((f) => f.fix.eligible).length;
  const coverage = describeScanCoverage(params.manifest, params.platform);

  return {
    schemaVersion: '1.0.0',
    toolVersion: params.version,
    targetPath: params.targetPath,
    platform: params.platform,
    framework: params.manifest.primaryFramework,
    isMonorepo: params.manifest.isMonorepo,
    service: params.manifest.servicePath,
    coverage,
    baseline: params.baseline,
    summary: {
      critical,
      warning,
      info,
      passed: coverage.partial ? 0 : params.passedChecksCount,
      totalFindings: sanitizedFindings.length,
      autofixableCount,
    },
    findings: sanitizedFindings,
    ...(parseErrors.length > 0 ? { parseErrors } : {}),
  };
}

export function renderJsonScanReport(params: {
  version: string;
  targetPath: string;
  platform: PlatformId;
  manifest: ProjectManifest;
  findings: Finding[];
  passedChecksCount: number;
  baseline?: BaselineSummary;
}): string {
  const report = buildJsonScanReport(params);
  return JSON.stringify(report, null, 2);
}
