import * as path from 'path';
import { PlatformId } from '../core/finding';
import { ProjectManifest } from '../core/project-manifest';
import { assertSafeProjectPath } from '../utils/fs-safe';
import { discoverDeploymentConfigs } from './config-reader';
import { discoverDependencies } from './dependency-reader';
import { walkProjectFiles, WalkOptions, WalkResult } from './file-walker';
import { summarizeProjectFrameworks } from './framework-detector';
import { analyzeSourceFiles } from './source-analyzer';

export function discoverProject(rootDir: string, walkOptions?: WalkOptions): ProjectManifest {
  const resolvedRoot = path.resolve(rootDir);
  const walked = walkProjectFiles(resolvedRoot, walkOptions);
  return analyzeProject(resolvedRoot, walked);
}

/** Select a package by workspace-relative directory or by its unambiguous package name. */
export function discoverService(rootDir: string, selector: string): ProjectManifest {
  const workspace = path.resolve(rootDir);
  const { files } = walkProjectFiles(workspace);
  const packages = discoverDependencies(workspace, files);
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
  const selected = assertSafeProjectPath(workspace, matches[0]!);
  const walked = walkProjectFiles(selected);
  const nestedPackages = walked.files
    .filter((file) => file.endsWith('/package.json'))
    .map((file) => path.posix.dirname(file));
  const ownsFile = (file: string) => !nestedPackages.some((dir) => file.startsWith(`${dir}/`));
  const manifest = analyzeProject(selected, {
    files: walked.files.filter(ownsFile),
    skipped: walked.skipped.filter((item) => ownsFile(item.file)),
  });
  if (manifest.packageManagers.includes('unknown')) {
    manifest.primaryPackageManager = packages.primaryPackageManager;
  }
  return manifest;
}

function analyzeProject(resolvedRoot: string, walked: WalkResult): ProjectManifest {
  const depInfo = discoverDependencies(resolvedRoot, walked.files);
  const fwSummary = summarizeProjectFrameworks(depInfo.services);
  const cfgInfo = discoverDeploymentConfigs(resolvedRoot, walked.files);
  const srcInfo = analyzeSourceFiles(resolvedRoot, walked.files, depInfo.services);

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
    skippedFiles: walked.skipped,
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
    return true;
  });
}
