import { Finding, PlatformId, RuleDefinition } from '../core/finding';
import { getAllRuleDefinitions } from '../core/rule-registry';
import { redactSecrets } from '../utils/redactor';
import { ScanCoverage } from './coverage';
import { BaselineSummary } from './baseline';

function mapSeverityToSarifLevel(severity: Finding['severity']): 'error' | 'warning' | 'note' {
  switch (severity) {
    case 'critical':
      return 'error';
    case 'warning':
      return 'warning';
    case 'info':
      return 'note';
  }
}

export function renderSarifScanReport(params: {
  version: string;
  platform: PlatformId;
  findings: Finding[];
  rules?: RuleDefinition[];
  parseErrors?: Array<{ file: string; error: string }>;
  service?: string;
  coverage?: ScanCoverage;
  baseline?: BaselineSummary;
}): string {
  const rules = params.rules ?? getAllRuleDefinitions();

  const sarifRules = rules.map((r) => ({
    id: r.id,
    name: r.name,
    shortDescription: { text: r.summary },
    fullDescription: { text: r.whatItMeans },
    helpUri: r.docsUrls[params.platform],
    defaultConfiguration: {
      level: mapSeverityToSarifLevel(r.defaultSeverity),
    },
    properties: {
      category: r.category,
      confidence: r.defaultConfidence,
      autofixEligible: r.autofixEligible,
    },
  }));

  const notifications = (params.parseErrors ?? []).map(({ file, error }) => ({
    level: 'error',
    message: { text: file + ': ' + redactSecrets(error) },
  }));
  if (params.coverage?.partial) {
    notifications.push({ level: 'warning', message: { text: 'Scan coverage is partial.' } });
  }

  const results = params.findings.map((f) => ({
    ruleId: f.ruleId,
    baselineState: f.baselineState,
    level: mapSeverityToSarifLevel(f.severity),
    message: {
      text: `${redactSecrets(f.message)} Suggested fix: ${redactSecrets(f.suggestedFix)}`,
    },
    locations: f.file
      ? [
          {
            physicalLocation: {
              artifactLocation: {
                uri: f.file.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/'),
              },
              region: {
                startLine: f.line ?? 1,
                startColumn: f.column ?? 1,
              },
            },
          },
        ]
      : [],
    properties: {
      confidence: f.confidence,
      platform: f.platform,
      service: f.service,
      category: f.category,
      evidence: redactSecrets(f.evidence),
      autofixEligible: f.fix.eligible,
      fixSafety: f.fix.safety,
    },
  }));

  const sarifLog = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'Deployment Reality Check (DRC)',
            informationUri: 'https://github.com/assishmoncs/deployment-reality-check',
            version: params.version,
            rules: sarifRules,
          },
        },
        results,
        ...(params.coverage || params.service || params.baseline
          ? {
              properties: {
                coverage: params.coverage,
                service: params.service,
                baseline: params.baseline,
              },
            }
          : {}),
        ...(notifications.length
          ? {
              invocations: [
                {
                  executionSuccessful: !params.parseErrors?.length,
                  toolExecutionNotifications: notifications,
                },
              ],
            }
          : {}),
      },
    ],
  };

  return JSON.stringify(sarifLog, null, 2);
}
