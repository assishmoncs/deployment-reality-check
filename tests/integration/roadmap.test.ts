import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli';
import { RuleEngine } from '../../src/core/rule-engine';
import { getAllRules } from '../../src/core/rule-registry';
import { discoverProject } from '../../src/discovery';
import { applyApprovedPatches } from '../../src/remediation/patch-applier';
import { generateFixPlan } from '../../src/remediation/patch-generator';
import { describeScanCoverage } from '../../src/reporting/coverage';

describe('Deployment readiness roadmap', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'drc-roadmap-'));
  });
  afterEach(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );

  function write(file: string, content: string) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }

  async function cli(command: string, ...flags: string[]) {
    const messages: string[] = [];
    const code = await runCli([command, root, '--no-color', '--non-interactive', ...flags], {
      stdout: (message) => messages.push(message),
      stderr: (message) => messages.push(message),
    });
    return { code, output: messages.join('\n') };
  }

  it('reports traversal limits and relevant read failures without treating ignored files as partial', async () => {
    write('node_modules/pkg/file.js', 'not valid JS');
    write('app.js', 'export const healthy = true;');
    expect((await cli('scan', '--platform', 'railway', '--fail-on-incomplete')).code).toBe(0);
    write('static.png', 'x'.repeat(1024 * 1024 + 1));
    expect((await cli('scan', '--platform', 'railway', '--fail-on-incomplete')).code).toBe(0);
    write('z/deep/source.js', 'export {};');
    const useLimits = discoverProject(root, { maxFiles: 1, maxDepth: 0 });
    expect(describeScanCoverage(useLimits, 'railway').skipped.map(({ code }) => code)).toContain(
      'max_files_limit',
    );
    const useDepth = discoverProject(root, { maxDepth: 0 });
    expect(describeScanCoverage(useDepth, 'railway').skipped.map(({ code }) => code)).toContain(
      'max_depth_exceeded',
    );
    write('large.ts', ' '.repeat(1024 * 1024 + 1));
    write('binary.js', '\0');
    const args = ['--platform', 'railway', '--fail-on', 'none'];
    expect((await cli('scan', ...args)).code).toBe(0);
    const terminal = await cli('scan', ...args, '--fail-on-incomplete');
    const json = await cli('scan', ...args, '--fail-on-incomplete', '--format', 'json');
    const sarif = await cli('scan', ...args, '--fail-on-incomplete', '--format', 'sarif');
    expect([terminal.code, json.code, sarif.code]).toEqual([1, 1, 1]);
    expect(terminal.output).toContain('Scan coverage: partial');
    const report = JSON.parse(json.output);
    expect(report.coverage.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: 'large.ts', code: 'oversized' }),
        expect.objectContaining({ file: 'binary.js', code: 'read_error' }),
      ]),
    );
    expect(JSON.parse(sarif.output).runs[0].properties.coverage).toEqual(report.coverage);
  });

  it('uses a stable service boundary and workspace-relative report paths', async () => {
    for (const app of ['web', 'api', 'shared']) {
      write(
        'apps/' + app + '/package.json',
        JSON.stringify({ name: app === 'api' ? '@demo/api' : 'shared' }),
      );
      write('apps/' + app + '/src/index.ts', 'export const billing = process.env.BILLING_URL;');
      write('apps/' + app + '/.env.example', app === 'api' ? 'API_KEY=\n' : 'BILLING_URL=\n');
    }
    const flags = ['--platform', 'railway'];
    const byName = await cli('scan', ...flags, '--service', '@demo/api', '--format', 'json');
    const byPath = await cli('scan', ...flags, '--service', 'apps/api', '--format', 'json');
    expect(JSON.parse(byName.output)).toEqual(JSON.parse(byPath.output));
    expect(JSON.parse(byName.output).findings[0].file).toBe('apps/api/src/index.ts');
    const sarif = await cli('scan', ...flags, '--service', 'apps/api', '--format', 'sarif');
    expect(
      JSON.parse(sarif.output).runs[0].results[0].locations[0].physicalLocation.artifactLocation
        .uri,
    ).toBe('apps/api/src/index.ts');
    const dry = await cli('fix', ...flags, '--service', '@demo/api', '--dry-run');
    expect(dry.output).toContain('BILLING_URL=');
    expect(fs.readFileSync(path.join(root, 'apps/api/.env.example'), 'utf8')).toBe('API_KEY=\n');
    expect((await cli('fix', ...flags, '--service', 'shared', '--yes')).code).toBe(2);
    const fixed = await cli('fix', ...flags, '--service', '@demo/api', '--yes');
    expect(fixed.code, fixed.output).toBe(0);
    expect(fs.readFileSync(path.join(root, 'apps/api/.env.example'), 'utf8')).toContain(
      'BILLING_URL=',
    );
    expect(fs.readFileSync(path.join(root, 'apps/web/.env.example'), 'utf8')).toBe(
      'BILLING_URL=\n',
    );
    expect((await cli('verify', ...flags, '--service', '@demo/api')).output).toContain(
      'Service: apps/api',
    );
  });

  it('applies independent ranges while protecting the file from overlap and concurrent edits', async () => {
    const source =
      "/* 'http://localhost:3000' */ fetch('http://localhost:3000'); fetch('http://localhost:3000');\n";
    write('app.jsx', source);
    const file = path.join(root, 'app.jsx');
    const manifest = discoverProject(root);
    const engine = new RuleEngine(getAllRules());
    const plan = generateFixPlan(manifest, engine.evaluateProject(manifest, 'vercel'));
    expect(plan.patches).toHaveLength(2);
    expect(applyApprovedPatches(root, [plan.patches[0]!, plan.patches[0]!])[0]?.status).toBe(
      'conflict-aborted',
    );
    expect(fs.readFileSync(file, 'utf8')).toBe(source);
    write('app.jsx', source + '// user edit\n');
    expect(applyApprovedPatches(root, plan.patches)[0]?.status).toBe('conflict-aborted');
    expect(fs.readFileSync(file, 'utf8')).toBe(source + '// user edit\n');
    write('app.jsx', source);
    expect(applyApprovedPatches(root, [plan.patches[1]!])[0]?.status).toBe('applied');
    expect(fs.readFileSync(file, 'utf8')).toBe(
      "/* 'http://localhost:3000' */ fetch('http://localhost:3000'); fetch((process.env.API_BASE_URL || 'http://localhost:3000'));\n",
    );
    expect(applyApprovedPatches(root, [plan.patches[1]!])[0]?.status).toBe(
      'skipped-already-applied',
    );
    expect((await cli('fix', '--platform', 'vercel', '--yes')).code).toBe(0);
    expect((await cli('scan', '--platform', 'vercel')).code).toBe(0);
  });

  it('compares a reviewed baseline by occurrence and keeps incomplete coverage visible', async () => {
    const url = 'http://localhost:3000/sk_test_demoTokenWithEnoughCharacters';
    write('package.json', '{}');
    write('app.jsx', 'fetch(' + JSON.stringify(url) + ');');
    write('backend.js', 'fetch("http://localhost:5000");');
    const args = ['--platform', 'vercel', '--service', '.'];
    const capture = await cli('scan', ...args, '--format', 'baseline');
    expect(capture.code).toBe(0);
    expect(capture.output).not.toContain(url);
    const name = '.drc-baseline.json';
    write(name, capture.output);
    const compare = [...args, '--baseline', path.join(root, name), '--format', 'json'];
    write('app.jsx', '\n\nfetch(' + JSON.stringify(url) + ');');
    expect((await cli('scan', ...compare)).code).toBe(0);
    fs.unlinkSync(path.join(root, 'backend.js'));
    write('app.jsx', 'fetch(' + JSON.stringify(url) + '); fetch(' + JSON.stringify(url) + ');');
    const newFinding = await cli('scan', ...compare);
    expect(newFinding.code).toBe(1);
    expect(JSON.parse(newFinding.output).baseline).toEqual({ new: 1, unchanged: 1, resolved: 1 });
    expect(
      JSON.parse(newFinding.output).findings.map(
        (item: { baselineState: string }) => item.baselineState,
      ),
    ).toEqual(['unchanged', 'new']);
    write('oversized.js', ' '.repeat(1024 * 1024 + 1));
    const partial = await cli('scan', ...compare, '--fail-on', 'none');
    expect(partial.code).toBe(1);
    expect(JSON.parse(partial.output).coverage.partial).toBe(true);
    expect((await cli('scan', ...args, '--format', 'baseline')).code).toBe(1);
    write(name, '{}');
    expect((await cli('scan', ...compare)).code).toBe(2);
  });

  it('checks commands, listener and disk mount per Render Blueprint service', async () => {
    write(
      'render.yaml',
      [
        'services:',
        '- name: good',
        '  type: web',
        '  runtime: node',
        '  rootDir: apps/healthy',
        '  buildCommand: npm ci',
        '  startCommand: npm start',
        '  disk:',
        '    name: uploads',
        '    mountPath: /var/data',
        '    sizeGB: 1',
        '- name: bad',
        '  type: web',
        '  env: node',
        '  rootDir: apps/broken',
        '  buildCommand: npm run missing',
        '  startCommand: ""',
        '  disk:',
        '    name: uploads',
        '    mountPath: /var/data',
        '    sizeGB: 1',
      ].join('\n'),
    );
    for (const app of ['healthy', 'broken']) {
      write(
        'apps/' + app + '/package.json',
        JSON.stringify({ scripts: { start: 'node index.js' } }),
      );
    }
    write(
      'apps/healthy/index.js',
      "app.listen(Number(process.env.PORT), '0.0.0.0'); multer({ dest: '/var/data/uploads' });",
    );
    write(
      'apps/broken/index.js',
      "app.listen(3000, '127.0.0.1'); multer({ dest: '/var/data-other/uploads' }); const db = '/tmp/production.sqlite';",
    );
    const full = await cli('scan', '--format', 'json');
    expect(full.code, full.output).toBe(1);
    const report = JSON.parse(full.output);
    expect(report.platform).toBe('render');
    expect(report.findings.map((item: { ruleId: string }) => item.ruleId).sort()).toEqual([
      'DRC003',
      'DRC004',
      'DRC004',
      'DRC005',
      'DRC009',
    ]);
    expect(report.findings.every((item: { service: string }) => item.service === 'bad')).toBe(true);
    const good = await cli('scan', '--service', 'apps/healthy', '--format', 'json');
    expect(good.code, good.output).toBe(0);
    expect(JSON.parse(good.output).findings).toEqual([]);
    const bad = await cli('scan', '--service', 'apps/broken', '--format', 'json');
    expect(
      JSON.parse(bad.output)
        .findings.filter((item: { ruleId: string }) => item.ruleId === 'DRC004')
        .every((item: { file: string }) => item.file === 'render.yaml'),
    ).toBe(true);
    write('render.yaml', 'services:\n  - name: [broken');
    const invalid = await cli(
      'scan',
      '--service',
      'apps/broken',
      '--platform',
      'render',
      '--format',
      'json',
    );
    expect(invalid.code).toBe(1);
    expect(JSON.parse(invalid.output).parseErrors[0].file).toBe('render.yaml');
  });
});
