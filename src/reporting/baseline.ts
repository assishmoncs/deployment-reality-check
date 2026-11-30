import { createHash } from 'crypto';
import { readFileSync, statSync } from 'fs';
import { Finding, PlatformId } from '../core/finding';
import { redactSecrets } from '../utils/redactor';

interface BaselineScope {
  platform: PlatformId;
  service: string | null;
}

export interface BaselineSummary {
  new: number;
  unchanged: number;
  resolved: number;
}

export function findingFingerprint(finding: Finding): string {
  const location = finding.file && finding.line ? finding.file + ':' + finding.line : undefined;
  const evidence = location ? finding.evidence.replace(location, finding.file!) : finding.evidence;
  const identity = [
    finding.ruleId,
    finding.severity,
    finding.service ?? '',
    finding.file ?? '',
    redactSecrets(evidence).trim(),
  ];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

export function renderBaseline(scope: BaselineScope, fingerprints: string[]): string {
  return JSON.stringify({ version: 1, ...scope, fingerprints: [...fingerprints].sort() }, null, 2);
}

export function compareBaseline(file: string, scope: BaselineScope, fingerprints: string[]) {
  let data: unknown;
  try {
    if (statSync(file).size > 8 * 1024 * 1024) throw new Error('Too large');
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Unable to read the baseline JSON file.');
  }
  if (typeof data !== 'object' || data === null) throw new Error('Invalid baseline document.');
  const { version, platform, service, fingerprints: previous } = data as Record<string, unknown>;
  if (
    version !== 1 ||
    !Array.isArray(previous) ||
    !previous.every((value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))
  ) {
    throw new Error('Invalid baseline version or fingerprint list.');
  }
  if (platform !== scope.platform || service !== scope.service) {
    throw new Error('The baseline platform and service must match the scan.');
  }
  // Consume each saved occurrence once. Identical findings still count separately.
  const remaining = new Map<string, number>();
  for (const fingerprint of previous) {
    remaining.set(fingerprint, (remaining.get(fingerprint) ?? 0) + 1);
  }
  const isNew = fingerprints.map((fingerprint) => {
    const count = remaining.get(fingerprint) ?? 0;
    if (!count) return true;
    remaining.set(fingerprint, count - 1);
    return false;
  });
  const newCount = isNew.filter(Boolean).length;
  const unchanged = fingerprints.length - newCount;
  const summary: BaselineSummary = {
    new: newCount,
    unchanged,
    resolved: previous.length - unchanged,
  };
  return { isNew, summary };
}
