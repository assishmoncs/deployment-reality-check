import * as path from 'path';
import { realpathSync } from 'fs';
import { PlatformId } from '../core/finding';
import { ProjectManifest, SkippedFile } from '../core/project-manifest';
import { assertSafeProjectPath, readTextFileSafe } from '../utils/fs-safe';
import { discoverDeploymentConfigs } from './config-reader';
import { discoverDependencies } from './dependency-reader';
import { walkProjectFiles, WalkOptions, WalkResult } from './file-walker';
import { summarizeProjectFrameworks } from './framework-detector';
import { analyzeSourceFiles } from './source-analyzer';
import { parseRenderServices } from './render-config';

export function discoverProject(rootDir: string, walkOptions?: WalkOptions): ProjectManifest {
  const resolvedRoot = path.resolve(rootDir);
  const walked = walkProjectFiles(resolvedRoot, walkOptions);
  return analyzeProject(resolvedRoot, walked);
}

/** Select a package by workspace-relative directory or by its unambiguous package name. */
export function discoverService(rootDir: string, selector: string): ProjectManifest {
  return resolveProjectScope(rootDir, selector)();
}

/** Keep the chosen package directory fixed when a command needs to scan again. */
export function resolveProjectScope(rootDir: string, selector?: string): () => ProjectManifest {
  const workspace = path.resolve(rootDir);
  if (selector === undefined) return () => discoverProject(workspace);
  const { files } = walkProjectFiles(workspace);
  const packages = discoverDependencies(workspace, files, (root, file) => {
    try {
      return readTextFileSafe(root, file);
    } catch {
      return { content: null };
    }
  });
  const directory = path.posix.normalize(selector.replace(/\\/g, '/')).replace(/\/$/, '');
  const directories = files
    .filter((file) => path.posix.basename(file) === 'package.json')
    .map((file) => path.posix.dirname(file));
  const matches = directories.includes(directory)
    ? [directory]
    : packages.services
        .filter((service) => service.name === selector)
        .map((service) => service.relativePath);
  if (matches.length !== 1) {
    throw new Error(
      matches.length
        ? `Ambiguous service '${selector}'. Use its relative directory.`
        : `Unknown service '${selector}'. Use a package name or workspace-relative directory.`,
    );
  }
  const servicePath = matches[0]!;
  const selected = realpathSync(assertSafeProjectPath(workspace, servicePath));
  return () => {
    if (realpathSync(assertSafeProjectPath(workspace, servicePath)) !== selected) {
      throw new Error('The selected service directory changed during the command.');
    }
    const manifest = analyzeProject(
      selected,
      walkProjectFiles(selected, { skipNestedPackages: true }),
      { workspace, servicePath, workspaceFiles: files },
    );
    manifest.servicePath = servicePath;
    if (manifest.packageManagers.includes('unknown')) {
      manifest.primaryPackageManager = packages.primaryPackageManager;
    }
    return manifest;
  };
}

function analyzeProject(
  resolvedRoot: string,
  walked: WalkResult,
  scope?: { workspace: string; servicePath: string; workspaceFiles: string[] },
): ProjectManifest {
  const readFailures = new Map<string, SkippedFile>();
  const read: typeof readTextFileSafe = (root, file, maxBytes) => {
    let result: ReturnType<typeof readTextFileSafe>;
    try {
      result = readTextFileSafe(root, file, maxBytes);
    } catch {
      result = { content: null, skippedReason: 'read_error' };
    }
    if (result.content === null) {
      readFailures.set(file, {
        file,
        reason: result.skippedReason ?? 'read_error',
        code: 'read_error',
      });
    }
    return result;
  };
  const depInfo = discoverDependencies(resolvedRoot, walked.files, read);
  const fwSummary = summarizeProjectFrameworks(depInfo.services);
  const cfgInfo = discoverDeploymentConfigs(resolvedRoot, walked.files, read);
  const srcInfo = analyzeSourceFiles(resolvedRoot, walked.files, depInfo.services, read);
  const workspace = scope?.workspace ?? resolvedRoot;
  const blueprint = ['render.yaml', 'render.yml'].find((file) =>
    (scope?.workspaceFiles ?? walked.files).includes(file),
  );
  if (blueprint) {
    const file = path.posix.relative(scope?.servicePath ?? '.', blueprint);
    const { content } = read(workspace, blueprint);
    const failure = readFailures.get(blueprint);
    if (failure && blueprint !== file) {
      readFailures.delete(blueprint);
      readFailures.set(file, { ...failure, file });
    }
    cfgInfo.configFacts.renderBlueprint = file;
    try {
      if (content === null) throw new Error('Unreadable Blueprint');
      const services = parseRenderServices(content);
      cfgInfo.configFacts.renderServices = scope
        ? services
            .filter((service) => service.rootDir === scope.servicePath)
            .map((service) => ({ ...service, rootDir: '.' }))
        : services;
      if (cfgInfo.configFacts.renderServices.length > 0) cfgInfo.inferredPlatforms.push('render');
    } catch {
      cfgInfo.inferredPlatforms.push('render');
      cfgInfo.parseErrors.push({ file, error: 'Unable to read or parse the Render Blueprint.' });
    }
  }

  return {
    rootDir: resolvedRoot,
    detectedFrameworks: fwSummary.detectedFrameworks,
    primaryFramework: fwSummary.primaryFramework,
    isMonorepo: fwSummary.isMonorepo,
    packageManagers: depInfo.packageManagers,
    primaryPackageManager: depInfo.primaryPackageManager,
    rootPackageJson: depInfo.rootPackageJson,
    services: depInfo.services,
    inferredPlatforms: cfgInfo.inferredPlatforms,
    filesScanned: walked.files,
    skippedFiles: [...walked.skipped, ...readFailures.values()],
    envFacts: cfgInfo.envFacts,
    envUsages: srcInfo.envUsages,
    localhostUsages: srcInfo.localhostUsages,
    sqliteUsages: srcInfo.sqliteUsages,
    listenCalls: srcInfo.listenCalls,
    corsUsages: srcInfo.corsUsages,
    fileUploads: srcInfo.fileUploads,
    longRunningProcesses: srcInfo.longRunningProcesses,
    databaseFacts: srcInfo.databaseFacts,
    configFacts: cfgInfo.configFacts,
    parseErrors: [...depInfo.parseErrors, ...cfgInfo.parseErrors, ...srcInfo.parseErrors],
  };
}

export function getProjectParseErrors(
  manifest: ProjectManifest,
  platform: PlatformId,
): ProjectManifest['parseErrors'] {
  return manifest.parseErrors.filter(({ file }) => {
    const name = path.posix.basename(file);
    if (name === 'vercel.json') return platform === 'vercel';
    if (name === 'railway.json' || name === 'railway.toml') return platform === 'railway';
    if (name === 'render.yaml' || name === 'render.yml') return platform === 'render';
    return true;
  });
}
