import { posix } from 'path';
import { Finding, RuleDefinition } from '../core/finding';
import { ProjectManifest, RenderService } from '../core/project-manifest';
import { RuleEvaluationContext } from '../core/rule-engine';
import { PlatformAdapter, PlatformCapabilitySpec } from './adapter';

export const RENDER_CAPABILITIES: PlatformCapabilitySpec = {
  id: 'render',
  displayName: 'Render',
  executionModel: 'container-service',
  hasPersistentLocalFilesystemByDefault: false,
  supportsAttachedVolumes: true,
  supportsLongRunningProcesses: true,
  supportsStatefulWebSockets: true,
  requiresDynamicPortBinding: false,
  requiresZeroHostBinding: true,
  limitsSummary: {
    functionDurationNote: 'Node web services run a persistent server process.',
    bundleSizeNote: 'Node web services build from source.',
    memoryNote: 'Resources depend on the instance plan.',
    filesystemNote: 'Only writes under an attached disk mount persist.',
  },
  officialDocs: {
    overview: 'https://render.com/docs/web-services',
    limits: 'https://render.com/docs/web-services#port-binding',
    environmentVariables: 'https://render.com/docs/configure-environment-variables',
    storage: 'https://render.com/docs/disks',
    configuration: 'https://render.com/docs/blueprint-spec',
  },
  lastReviewedDate: '2026-11-30',
};

export class RenderPlatformAdapter implements PlatformAdapter {
  readonly id = 'render';
  readonly capabilities = RENDER_CAPABILITIES;

  isRecommendedForFramework(framework: string): boolean {
    return framework === 'express' || framework === 'nextjs';
  }

  hasExplicitVolumeConfigured(manifest: ProjectManifest): boolean {
    return (
      manifest.configFacts.renderServices?.some((service) => Boolean(service.mountPath)) ?? false
    );
  }
}

function services(manifest: ProjectManifest): RenderService[] {
  if (manifest.configFacts.renderServices) return manifest.configFacts.renderServices;
  if (manifest.configFacts.renderBlueprint) return [];
  return [
    {
      name: manifest.rootPackageJson?.name ?? manifest.servicePath ?? 'web service',
      rootDir: '.',
      sourceRoot: manifest.servicePath ?? '.',
    },
  ];
}

function serviceForFile(manifest: ProjectManifest, file: string): RenderService[] {
  const matches = services(manifest).filter(
    ({ rootDir }) => rootDir === '.' || file.startsWith(rootDir + '/'),
  );
  const best = Math.max(...matches.map(({ rootDir }) => rootDir.length));
  return matches.filter(({ rootDir }) => rootDir.length === best);
}

function finding(
  definition: RuleDefinition,
  service: RenderService,
  source: Pick<Finding, 'file' | 'line' | 'column'>,
  title: string,
  severity: Finding['severity'],
  evidence: string,
  suggestedFix: string,
): Finding {
  return {
    ...source,
    ruleId: definition.id,
    title,
    severity,
    confidence: severity === 'info' ? 'medium' : 'high',
    platform: 'render',
    service: service.name,
    category: definition.category,
    message: service.name + ' (' + service.sourceRoot + ') — ' + evidence,
    evidence,
    whyItHappens: definition.whyItHappens,
    deploymentImpact:
      'Review the Render service to prevent startup failures or loss of local data.',
    suggestedFix,
    fix: { eligible: false, safety: 'manual-guided', description: suggestedFix },
    docsUrl: definition.docsUrls.render,
  };
}

export function evaluateRenderCommands(
  { manifest }: RuleEvaluationContext,
  rule: RuleDefinition,
): Finding[] {
  return services(manifest).flatMap((service) => {
    const file = manifest.configFacts.renderBlueprint;
    if (!file) {
      return [
        finding(
          rule,
          service,
          {},
          'Confirm Render commands in the dashboard',
          'info',
          'Build and start commands are unavailable without a local Render Blueprint.',
          'Confirm the configured commands in the Render dashboard.',
        ),
      ];
    }
    const pkg = manifest.services.find(({ relativePath }) => relativePath === service.rootDir);
    return (['buildCommand', 'startCommand'] as const).flatMap((field) => {
      const command = service[field];
      const npmScript = command?.match(/^npm (?:run(?:-script)?\s+([\w:-]+)|(start))\s*$/);
      const script = npmScript?.[1] ?? npmScript?.[2];
      if (
        command &&
        (!script ||
          Object.hasOwn(pkg?.scripts ?? {}, script) ||
          (npmScript?.[2] &&
            manifest.filesScanned.includes(posix.join(service.rootDir, 'server.js'))))
      )
        return [];
      const evidence = command
        ? field + ' references a missing package script.'
        : field + ' is missing or empty in the Blueprint.';
      return [
        finding(
          rule,
          service,
          { file },
          'Invalid Render ' + field,
          'critical',
          evidence,
          'Set a production ' + field + ' that works from the service root.',
        ),
      ];
    });
  });
}

export function evaluateRenderPorts(
  { manifest }: RuleEvaluationContext,
  rule: RuleDefinition,
): Finding[] {
  return manifest.listenCalls.flatMap((call) =>
    serviceForFile(manifest, call.file).flatMap((service) => {
      const loopback = /^(?:127(?:\.\d+){3}|localhost|::1)$/i.test(call.hostAddress ?? '');
      if (
        !loopback &&
        (call.hardcodedPort === undefined ||
          call.usesProcessEnvPort ||
          call.hardcodedPort === (service.port ?? 10000))
      )
        return [];
      const evidence = loopback
        ? 'Listener binds to the loopback host ' + call.hostAddress + '.'
        : 'Listener uses fixed port ' +
          call.hardcodedPort +
          ' instead of the configured or default PORT.';
      return [
        finding(
          rule,
          service,
          {
            file: call.file,
            line: call.line,
            column: call.column,
          },
          'Render web service port binding',
          loopback ? 'critical' : 'warning',
          evidence,
          'Bind the HTTP server to 0.0.0.0 and read the PORT environment variable.',
        ),
      ];
    }),
  );
}

export function evaluateRenderStorage(
  { manifest }: RuleEvaluationContext,
  rule: RuleDefinition,
): Finding[] {
  const storage =
    rule.id === 'DRC003'
      ? manifest.sqliteUsages
          .filter(
            (usage) =>
              !usage.isTestFile && !usage.isInMemory && !usage.file.endsWith('package.json'),
          )
          .map((usage) => ({
            ...usage,
            location: usage.dbPath,
            description: 'SQLite storage',
          }))
      : manifest.fileUploads
          .filter((usage) => !usage.isTestFile)
          .map((usage) => ({
            ...usage,
            location: usage.literalDestination,
            description: 'Local file upload',
          }));
  return storage.flatMap((usage) =>
    serviceForFile(manifest, usage.file).flatMap((service) => {
      const location = usage.location?.replace(/^file:/, '');
      const destination =
        location && posix.resolve('/opt/render/project/src', service.sourceRoot, location);
      if (
        service.mountPath &&
        destination &&
        (destination === service.mountPath || destination.startsWith(service.mountPath + '/'))
      )
        return [];
      const evidence = service.mountPath
        ? usage.description +
          ' at ' +
          (location ?? 'an unresolved path') +
          ' is not covered by the Blueprint disk mount.'
        : usage.description +
          ' at ' +
          (location ?? 'an unresolved path') +
          ' has no disk mount confirmed by the Blueprint.';
      return [
        finding(
          rule,
          service,
          { file: usage.file, line: usage.line, column: usage.column },
          'Render local storage persistence risk',
          'warning',
          evidence,
          'Confirm the service disk mount and write beneath it, or use external storage.',
        ),
      ];
    }),
  );
}
