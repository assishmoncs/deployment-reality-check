import { posix } from 'path';
import { ProjectManifest } from '../core/project-manifest';
import { PlatformId } from '../core/finding';
import { getProjectParseErrors } from '../discovery';
import { redactSecrets } from '../utils/redactor';

export function workspaceFile(service: string | undefined, file: string): string {
  if (!service || service === '.') return file;
  return posix.join(service, file);
}

export function describeScanCoverage(manifest: ProjectManifest, platform: PlatformId) {
  const skipped = manifest.skippedFiles.map(({ file, reason, code }) => ({
    file: workspaceFile(manifest.servicePath, file),
    code: code ?? reason.split(' ')[0]!,
    reason: redactSecrets(reason),
  }));
  // Large media, archives and other files outside the analyzers' inputs do not limit analysis.
  const partial =
    skipped.some(
      (skip) =>
        skip.code !== 'oversized' ||
        /(?:\.(?:[cm]?[jt]sx?|json|toml|ya?ml|prisma)$|(?:^|\/)(?:\.env(?:\.|$)|Procfile$|Dockerfile$))/.test(
          skip.file,
        ),
    ) || getProjectParseErrors(manifest, platform).length > 0;

  return {
    partial,
    discoveredFiles: manifest.filesScanned.length,
    skipped,
  };
}

export type ScanCoverage = ReturnType<typeof describeScanCoverage>;
