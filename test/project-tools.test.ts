import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { generateDashboard } from '../src/tools/dashboard.js';
import { analyzeDependencies } from '../src/tools/dependencies.js';
import { project } from './helpers.js';

const offline = { checkSecurity: false, suggestUpgrades: false };

test('dependencies: reads the graph, licenses and usage from the project', async () => {
  const dir = await project({
    'package.json': JSON.stringify({ dependencies: { a: '^1.0.0', unused: '^1.0.0' } }),
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { dependencies: { a: '^1.0.0', unused: '^1.0.0' } },
        'node_modules/a': { version: '1.2.0', license: 'ISC', dependencies: { b: '^2.0.0' } },
        'node_modules/b': { version: '2.0.0', license: 'MIT', dependencies: { a: '^1.0.0' } },
        'node_modules/unused': { version: '1.0.0', license: 'MIT' },
      },
    }),
    'index.js': "import 'a/config';",
  });
  const result = await analyzeDependencies({ projectPath: dir, ...offline });
  assert.equal(result.graph.totalNodes, 3);
  assert.equal(result.statistics.transitiveDependencies, 1);
  assert.equal(result.graph.circularDependencies.length, 1);
  assert.equal(result.dependencies[0]!.license, 'ISC');
  assert.equal(result.dependencies[0]!.currentVersion, '1.2.0');
  assert.deepEqual(
    result.issues.filter(i => i.type === 'unused-dependency').map(i => i.dependency),
    ['unused']
  );
});

test('dashboard: measures the project and does not invent missing data', async () => {
  const dir = await project({
    'a.js': 'if (x && y) {}\n',
    'coverage/lcov.info': 'LF:4\nLH:3\nend_of_record\n',
  });
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  git('init', '-q');
  git('add', 'a.js');
  git('commit', '-qm', 'one');

  const { metrics, htmlPath } = await generateDashboard({ projectPath: dir, title: '<script>x</script>' });
  assert.equal(metrics.complexity?.files, 1);
  assert.equal(metrics.complexity?.averagePerFile, 3);
  assert.deepEqual(metrics.coverage, { lines: 75, branches: null, functions: null, source: 'coverage/lcov.info' });
  assert.equal(metrics.git?.totalCommits, 1);
  assert.equal(metrics.git?.recent.linesAdded, 1);
  assert.equal(metrics.dependencies, null);
  assert.equal(metrics.security, null);
  const html = await readFile(htmlPath, 'utf-8');
  assert.ok(!html.includes('<script>'));
});
