import { posix } from 'path';
import { parse } from 'yaml';
import { RenderService } from '../core/project-manifest';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function entries(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Expected a list');
  return value;
}

export function parseRenderServices(content: string): RenderService[] {
  const data: unknown = parse(content);
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('Expected a Blueprint mapping');
  }
  const blueprint = record(data);
  const services = [
    ...entries(blueprint.services),
    ...entries(record(blueprint.ungrouped).services),
    ...entries(blueprint.projects).flatMap((project) =>
      entries(record(project).environments).flatMap((env) => entries(record(env).services)),
    ),
  ];
  return services.flatMap((entry) => {
    const service = record(entry);
    if (service.type !== 'web' || (service.runtime ?? service.env) !== 'node' || service.repo)
      return [];
    if (
      typeof service.name !== 'string' ||
      !service.name.trim() ||
      (service.rootDir !== undefined && typeof service.rootDir !== 'string')
    ) {
      throw new Error('Invalid Node web service');
    }
    const rootDir = posix
      .normalize((service.rootDir ?? '.').replace(/\\/g, '/'))
      .replace(/\/$/, '');
    if (
      posix.isAbsolute(rootDir) ||
      /^[A-Za-z]:/.test(rootDir) ||
      rootDir === '..' ||
      rootDir.startsWith('../')
    ) {
      throw new Error('Invalid rootDir');
    }
    const disk = record(service.disk);
    const portValue = entries(service.envVars)
      .map(record)
      .find((env) => env.key === 'PORT')?.value;
    const port =
      typeof portValue === 'string' || typeof portValue === 'number' ? Number(portValue) : NaN;
    return [
      {
        name: service.name,
        rootDir,
        sourceRoot: rootDir,
        buildCommand:
          typeof service.buildCommand === 'string' ? service.buildCommand.trim() : undefined,
        startCommand:
          typeof service.startCommand === 'string' ? service.startCommand.trim() : undefined,
        mountPath:
          typeof disk.mountPath === 'string' &&
          disk.mountPath.startsWith('/') &&
          posix.normalize(disk.mountPath) !== '/'
            ? posix.normalize(disk.mountPath).replace(/\/$/, '')
            : undefined,
        port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined,
      },
    ];
  });
}
