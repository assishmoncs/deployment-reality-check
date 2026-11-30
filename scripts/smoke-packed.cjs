'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run this check with npm run test:package');

function run(command, args, cwd, exitCode = 0) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, exitCode, result.stdout + '\n' + result.stderr);
  return result.stdout;
}

function runNpm(args, cwd, exitCode = 0) {
  return run(process.execPath, [npm, ...args], cwd, exitCode);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drc-packed-'));
try {
  const [archive] = JSON.parse(
    runNpm(['pack', '--json', '--pack-destination', root], process.cwd()),
  );
  const consumer = path.join(root, 'consumer');
  fs.mkdirSync(consumer);
  fs.writeFileSync(
    path.join(consumer, 'package.json'),
    '{"name":"packed-drc-consumer","private":true}',
  );
  runNpm(['install', '--no-audit', '--no-fund', path.join(root, archive.filename)], consumer);

  const source = path.join(consumer, 'app.jsx');
  const scan = [
    'exec',
    '--offline',
    '--',
    'drc',
    'scan',
    '.',
    '--platform',
    'vercel',
    '--service',
    '.',
  ];
  fs.writeFileSync(source, 'export const ready = true;\n');
  runNpm([...scan, '--fail-on-incomplete'], consumer);

  const knownFinding = 'fetch("http://localhost:3000");\n';
  fs.writeFileSync(source, knownFinding);
  runNpm(scan, consumer, 1);
  // Model the example PR workflow with a reviewed base commit and a changed working tree.
  run('git', ['init', '--quiet'], consumer);
  const reviewed = path.join(consumer, 'reviewed.json');
  fs.writeFileSync(reviewed, runNpm([...scan, '--format', 'baseline'], consumer));
  run('git', ['add', 'reviewed.json'], consumer);
  run(
    'git',
    [
      '-c',
      'user.name=DRC package smoke test',
      '-c',
      'user.email=drc-smoke@example.invalid',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'core.hooksPath=' + path.join(root, 'unused-hooks'),
      'commit',
      '--quiet',
      '-m',
      'Record the reviewed baseline',
    ],
    consumer,
  );
  const baseSha = run('git', ['rev-parse', 'HEAD'], consumer).trim();
  fs.writeFileSync(reviewed, '{}');
  const baselineFile = path.join(root, 'reviewed.json');
  fs.writeFileSync(baselineFile, run('git', ['show', baseSha + ':reviewed.json'], consumer));
  const compare = [...scan, '--baseline', baselineFile, '--format', 'json'];
  fs.writeFileSync(source, '\n' + knownFinding);
  assert.equal(JSON.parse(runNpm(compare, consumer)).baseline.new, 0);
  fs.appendFileSync(source, knownFinding);
  const report = JSON.parse(runNpm(compare, consumer, 1));
  assert.equal(report.baseline.new, 1);
  assert.equal(
    report.findings.find((finding) => finding.baselineState === 'new').severity,
    'critical',
  );
  console.log('Installed CLI passed the healthy, broken, and baseline checks.');
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
