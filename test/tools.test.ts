import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { TOOLS, selectTools } from '../src/tool-definitions.js';
import { applyResolutions, parseConflictMarkers } from '../src/tools/smart-merge-resolver.js';
import { connect, project } from './helpers.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' });

test('every tool and input is described, in plain text', () => {
  const check = (schema: any, where: string) => {
    assert.ok(schema.description?.length >= 10, `${where} has no description`);
    checkInputs(schema.items ?? schema, where);
  };
  const checkInputs = (schema: any, where: string) => {
    for (const [name, input] of Object.entries(schema.properties ?? {})) check(input, `${where}.${name}`);
    for (const name of schema.required ?? []) assert.ok(schema.properties[name], `${where}.${name} is required but missing`);
  };
  assert.equal(new Set(TOOLS.map(tool => tool.name)).size, 38);
  for (const tool of TOOLS) {
    checkInputs(tool.inputSchema, tool.name);
    assert.ok(tool.description.length > 80 && tool.description.length < 700, `${tool.name}: ${tool.description.length} characters`);
    assert.doesNotMatch(tool.description, /\p{Extended_Pictographic}|[A-Z]{8,}|\n/u);
    // A tool named as an alternative must exist
    for (const [name] of tool.description.matchAll(/atlas_[a-z_]+/g)) assert.ok(TOOLS.some(other => other.name === name), name);
  }
});

test('ATLAS_TOOLS limits the tools', async () => {
  assert.equal(selectTools().tools.length, 38);
  assert.equal(selectTools('core').tools.length, 12);
  assert.deepEqual(selectTools('review, atlas_git').tools.map(tool => tool.name), ['atlas_review', 'atlas_git']);
  assert.deepEqual(selectTools('reviw').unknown, ['atlas_reviw']);
  assert.equal(selectTools('reviw').tools.length, 38);

  const { client, call } = await connect({ env: { ATLAS_TOOLS: 'core' } });
  try {
    assert.equal((await client.listTools()).tools.length, 12);
    await assert.rejects(call('atlas_think', {}), /Unknown tool/);
  } finally {
    await client.close();
  }
});

test('merge: replaces only the resolved conflict and keeps every other line', () => {
  const content = [
    'first', '', '<<<<<<< HEAD', 'a', '', 'b', '=======', 'c', '>>>>>>> a-very-long-branch-name', '', 'middle',
    '<<<<<<< HEAD', 'x', '||||||| base', 'original', '=======', '$& y', '>>>>>>> b', 'last', '',
  ].join('\n');
  const conflicts = parseConflictMarkers(content, 'f.ts');
  assert.deepEqual(conflicts.map(c => [c.oursCode, c.baseCode, c.theirsCode]), [['a\n\nb', undefined, 'c'], ['x', 'original', '$& y']]);
  const second = applyResolutions(content, [{ conflict: conflicts[1]!, code: conflicts[1]!.theirsCode }]);
  assert.equal(second, content.replace(/<<<<<<< HEAD\nx[^]*>>>>>>> b/, () => '$& y'));
  const both = applyResolutions(content, conflicts.map(conflict => ({ conflict, code: conflict.oursCode })));
  assert.equal(both, 'first\n\na\n\nb\n\nmiddle\nx\nlast\n');
});

test('merge: writes only with autoResolve, and only inside the project', async () => {
  const conflicted = 'keep\n\n<<<<<<< HEAD\n=======\nadded();\n>>>>>>> feature-branch\n\nend\n';
  const dir = await project({ 'a.js': conflicted });
  const { client, call } = await connect();
  try {
    const args = { projectPath: dir, conflictedFiles: ['a.js', '../outside.js'] };
    const proposed = await call('atlas_smart_merge', args);
    assert.equal(proposed.summary.totalConflicts, 1);
    assert.equal(await readFile(join(dir, 'a.js'), 'utf-8'), conflicted);
    await call('atlas_smart_merge', { ...args, autoResolve: true });
    assert.equal(await readFile(join(dir, 'a.js'), 'utf-8'), 'keep\n\nadded();\n\nend\n');
  } finally {
    await client.close();
  }
});

test('codebase changes are planned with real locations, and nothing is written', async () => {
  const files = {
    'a.ts': 'export function used() {}\nexport function unused() {}\nfunction $odd() {}\nclass Thing {}\nnew Thing();\n',
    'b.ts': "import { used } from './a.js';\nused();\n",
  };
  const dir = await project(files);
  const { client, call } = await connect();
  try {
    const run = (operation: object) => call('atlas_codebase_surgeon', { projectPath: dir, operation });
    const rename = await run({ type: 'rename', currentName: 'used', newName: 'renamed' });
    assert.deepEqual(rename.plan.map((c: any) => [c.filePath, c.lines.map((l: any) => l.line)]), [[join(dir, 'a.ts'), [1]], [join(dir, 'b.ts'), [1, 2]]]);
    const dead = await run({ type: 'eliminate-dead-code' });
    assert.ok(dead.plan[0].symbols.includes('unused') && !dead.plan[0].symbols.includes('used') && !dead.plan[0].symbols.includes('Thing'));
    assert.deepEqual(dead.blastRadius.indirectlyAffectedFiles, [join(dir, 'b.ts')]);
    const split = await run({ type: 'split-file', filePath: 'a.ts' });
    assert.equal(split.plan.length, 2);
    await assert.rejects(run({ type: 'rename' }), /currentName/);
    await assert.rejects(run({ type: 'merge-files' }), /operation.type/);
    assert.equal(await readFile(join(dir, 'a.ts'), 'utf-8'), files['a.ts']);
  } finally {
    await client.close();
  }
});

test('inputs that select files are honored', async () => {
  const retry = 'export async function retry(fn) {\n  for (let i = 0; i < 3; i++) {\n    try { return await fn(); } catch (error) { console.log(error); }\n  }\n}\n';
  const dir = await project({ 'src/net/retry.js': retry, 'other/retry.js': retry, 'src/data.bin': retry, 'package.json': '{}' });
  git(dir, 'init', '-q');
  git(dir, 'add', 'package.json');
  git(dir, 'commit', '-qm', 'one');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'two');
  const { client, call } = await connect();
  try {
    const context = await call('atlas_context', { projectPath: dir, filePaths: ['src/net/retry.js'] });
    assert.equal(context.codeSnippets[0].filePath, join('src', 'net', 'retry.js'));
    await assert.rejects(call('atlas_context', { projectPath: dir, filePaths: ['../../etc/passwd'] }), /Not a file in the project/);
    const history = await call('atlas_git', { repoPath: dir, filePath: 'package.json' });
    assert.deepEqual([history.recentCommits.length, history.fileHistory.length], [2, 1]);
    const search = async (filters: object) => {
      const found = await call('atlas_semantic_search', { projectPath: dir, query: retry, queryType: 'code-snippet', filters });
      return [...new Set(found.results.map((r: any) => r.filePath))].sort();
    };
    assert.deepEqual(await search({}), [join('other', 'retry.js'), join('src', 'net', 'retry.js')]);
    assert.deepEqual(await search({ directories: ['src/net'] }), [join('src', 'net', 'retry.js')]);
  } finally {
    await client.close();
  }
});

test('inputs that guide the model reach it', async () => {
  const prompts: string[] = [];
  const { client, call } = await connect({ sampling: prompt => { prompts.push(prompt); return 'no'; } });
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['atlas_critique', { code: 'x', focus: ['security'], language: 'go' }, /go code[^]*Pay most attention to: security/],
    ['atlas_optimize', { code: 'x', critique: 'slow' }, /exports unchanged/],
    ['atlas_variants', { task: 'add login', language: 'rust' }, /language: rust/],
    ['atlas_test', { code: 'function f() {}', functionName: 'f', context: 'adds numbers' }, /function: f[^]*adds numbers/],
    ['atlas_docs', { code: 'x', verbose: true }, /verbose/],
    ['atlas_refactor', { code: 'x', language: 'js', modernize: false, projectContext: 'legacy app' }, /legacy app[^]*Keep the current language level/],
    ['atlas_review', { code: 'x', language: 'js', changedFiles: ['a.js'] }, /a\.js/],
    ['atlas_ui_ux_designer', { requirements: 'a signup form', constraints: ['no animations'] }, /no animations/],
    ['atlas_code_whisperer', { projectPath: '/nonexistent', currentFile: 'a.js', prefix: 'x', mode: 'fix', context: { errorMessages: ['x is undefined'] } }, /Correct the code[^]*x is undefined/],
  ];
  try {
    for (const [name, args, expected] of cases) {
      prompts.length = 0;
      await call(name, args);
      assert.match(prompts.join('\n'), expected, name);
    }
  } finally {
    await client.close();
  }
});
