import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli';
import { discoverProject, discoverService } from '../../src/discovery';
import { parseSimpleToml } from '../../src/discovery/config-reader';

describe('Beta deployment checks', () => {
  let project: string;

  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'drc-beta-'));
  });

  afterEach(async () => {
    await fs.promises.rm(project, { recursive: true, force: true, maxRetries: 7, retryDelay: 250 });
  }, 10000);

  function write(file: string, content: string) {
    const fullPath = path.join(project, file);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
  }

  async function run(...args: string[]) {
    const [command, ...flags] = args;
    const output: string[] = [];
    const code = await runCli([command!, project, '--non-interactive', '--no-color', ...flags], {
      stdout: (message) => output.push(message),
      stderr: (message) => output.push(message),
    });
    return { code, output: output.join('\n') };
  }

  it('parses TOML arrays and quoted hashes without modifying inherited object properties', () => {
    const parsed = parseSimpleToml(
      '[build]\nwatchPatterns = [\n"src/**",\n]\n[deploy]\nstartCommand = "node app.js # launch"\n' +
        '[__proto__]\ndrcBetaProbe = true',
    );
    expect(parsed.data).toMatchObject({
      build: { watchPatterns: ['src/**'] },
      deploy: { startCommand: 'node app.js # launch' },
    });
    expect(Object.hasOwn(Object.prototype, 'drcBetaProbe')).toBe(false);
  });

  it('reports invalid TOML syntax without echoing the source and checks both Railway config formats', async () => {
    write('railway.toml', 'a = unexpected_demo_value');
    let result = await run('scan', '--platform', 'railway');
    expect(result.code).toBe(1);
    expect(result.output).toContain('line 1');
    expect(result.output).not.toContain('unexpected_demo_value');

    write('railway.toml', '[deploy]\nstartCommand = false');
    write('railway.json', '{"build":{"buildCommand":""},"deploy":{"startCommand":null}}');
    result = await run('scan', '--platform', 'railway');
    expect(result.code).toBe(1);
    expect(result.output).toContain('railway.toml has an invalid value for deploy.startCommand');
    expect(result.output).toContain('railway.json has an invalid value for build.buildCommand');
    expect(result.output).not.toContain(
      'railway.json has an invalid value for deploy.startCommand',
    );

    write('railway.toml', '# use defaults');
    write('railway.json', '');
    expect((await run('verify', '--platform', 'railway')).code).toBe(1);
  });

  it('selects the target root package manager independently of nested lockfiles', () => {
    write('apps/frontend/bun.lock', 'nested lock');
    write('package.json', '{}');
    expect(discoverProject(project).primaryPackageManager).toBe('npm');
    write('pnpm-lock.yaml', 'root lock');
    expect(discoverProject(project).primaryPackageManager).toBe('pnpm');
    write('package.json', '{"packageManager":"yarn@4.0.0"}');
    const manifest = discoverProject(project);
    expect(manifest.primaryPackageManager).toBe('yarn');
    expect(manifest.packageManagers).toEqual(expect.arrayContaining(['yarn', 'pnpm', 'bun']));
  });

  it('verifies only the selected service configuration, environment and scripts', async () => {
    write('package.json', '{"private":true,"workspaces":["apps/*"],"scripts":{"build":"exit 1"}}');
    write('apps/web/package.json', '{"name":"web","scripts":{"start":"exit 1"}}');
    write('apps/web/.env.example', 'WEB_ONLY=\n');
    write('apps/web/vercel.json', '{invalid');
    write(
      'apps/api/package.json',
      JSON.stringify({
        name: '@demo/api',
        scripts: { build: 'node build.js', start: 'node server.js' },
      }),
    );
    write('apps/api/railway.json', '{}');
    write('apps/api/build.js', "require('node:fs').writeFileSync('built', 'ok');");
    write(
      'apps/api/server.js',
      "require('node:http').createServer((req,res) => res.end()).listen(Number(process.env.PORT));",
    );
    write('apps/api/env.js', 'module.exports = [process.env.API_ONLY, process.env.WEB_ONLY];');
    write('apps/api/.env.example', 'API_ONLY=\n');
    write('apps/api/nested/package.json', '{}');
    write('apps/api/nested/railway.json', '{invalid');
    write('apps/api/nested/.env.example', 'WEB_ONLY=\n');
    const report = await run(
      'verify',
      '--service',
      '@demo/api',
      '--build',
      '--startup',
      '--allow-exec',
    );
    expect(report.code, report.output).toBe(0);
    expect(report.output).toContain('1 warning(s)');
    expect(report.output).toContain('Controlled startup health check succeeded');
    expect(fs.existsSync(path.join(project, 'apps/api/built'))).toBe(true);
    expect((await run('verify', '--service=apps/web')).code).toBe(1);
    write('pnpm-lock.yaml', '');
    expect(discoverService(project, 'apps/api').primaryPackageManager).toBe('pnpm');
    write('apps/api/yarn.lock', '');
    expect(discoverService(project, '@demo/api').primaryPackageManager).toBe('yarn');
  });

  it('rejects missing and ambiguous service selectors before running a script', async () => {
    write('a/package.json', '{"name":"shared"}');
    write('b/package.json', '{"name":"shared"}');
    for (const selector of ['shared', '../outside', 'missing']) {
      expect((await run('verify', '--service', selector, '--build', '--allow-exec')).code).toBe(2);
    }
    expect((await run('verify', '--service', 'a', '--platform', 'railway')).code).toBe(0);
  });

  it('requires an explicit platform for conflicting config or framework signals', async () => {
    write('package.json', '{"dependencies":{"next":"1.0.0"},"scripts":{"build":"next build"}}');
    write('vercel.json', '{}');
    write('railway.toml', '# railway');
    for (const command of ['scan', 'fix', 'verify']) {
      const result = await run(command);
      expect(result.code).toBe(2);
      expect(result.output).toContain('Use --platform vercel or --platform railway');
    }
    expect((await run('verify', '--platform=vercel')).code).toBe(0);
    fs.unlinkSync(path.join(project, 'vercel.json'));
    fs.unlinkSync(path.join(project, 'railway.toml'));
    write('apps/api/package.json', '{"dependencies":{"express":"1.0.0"}}');
    expect((await run('fix', '--dry-run')).code).toBe(2);
  });

  it('probes a custom local health endpoint and rejects external targets or missing startup flags', async () => {
    write('package.json', '{"scripts":{"start":"node server.js"}}');
    write(
      'server.js',
      `process.on('SIGTERM', () => {
        setTimeout(() => {
          require('node:fs').writeFileSync('shutdown-complete', '');
          process.exit(0);
        }, 100);
      });
      require('node:http').createServer((req, res) => {
        res.statusCode = req.url === '/health?ready=1' ? 204 : 404;
        res.end();
      }).listen(Number(process.env.PORT));`,
    );
    expect((await run('verify', '--platform=railway', '--health-path=/health')).code).toBe(2);
    for (const invalidPath of ['https://example.com', '//example.com', '/health#part']) {
      expect(
        (await run('verify', '--platform=railway', '--startup', '--health-path', invalidPath)).code,
      ).toBe(2);
    }
    const result = await run(
      'verify',
      '--platform=railway',
      '--startup',
      '--allow-exec',
      '--health-path=/health?ready=1',
    );
    expect(result.code).toBe(0);
    expect(result.output).toContain('Controlled startup health check succeeded');
    if (process.platform !== 'win32') {
      expect(fs.existsSync(path.join(project, 'shutdown-complete'))).toBe(true);
    }
  });

  it('accepts native Vercel Express listeners in entry files and still flags fixed ports on Railway', async () => {
    write(
      'package.json',
      '{"dependencies":{"express":"1.0.0"},"scripts":{"start":"node src/index.js"}}',
    );
    write(
      'src/index.js',
      "const express = require('express'); const app = express(); app.listen(3000);",
    );
    write(
      'src/server.mts',
      "import express from 'express'; const api = express(); api.listen(4000);",
    );
    write('tests/server.test.js', 'server.listen(9999);');
    expect((await run('scan', '--platform=vercel')).output).not.toContain('DRC005');
    const railway = await run('scan', '--platform=railway');
    expect(railway.code).toBe(1);
    expect(railway.output).toContain('hardcoded port 3000');
    expect(railway.output).not.toContain('9999');
    write('tools/other.js', 'anUnknownServer.listen(8080);');
    expect((await run('scan', '--platform=vercel')).output).toContain('tools/other.js');
  });
});
