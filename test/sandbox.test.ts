import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleExecutionSandbox as run } from '../src/tools/execution-sandbox.js';

test('runs JavaScript, with input', async () => {
  const code = "process.stdin.on('data', d => console.log(String(d).toUpperCase()))";
  const result = await run({ code, language: 'javascript', input: 'hi', expectation: 'HI' });
  assert.equal(result.output, 'HI');
  assert.equal((result as any).meetsExpectation.matches, true);
});

const [major, minor] = process.versions.node.split('.').map(Number) as [number, number];
const hasTypeScript = major > 22 || (major === 22 && minor >= 6);

test('runs TypeScript', { skip: !hasTypeScript }, async () => {
  const result = await run({ code: 'const n: number = 2; console.log(n * 2)', language: 'typescript' });
  assert.equal(result.output, '4');
});

test('runs Python', async () => {
  assert.equal((await run({ code: 'print(1 + 1)', language: 'python' })).output, '2');
});

test('reports failures and timeouts', async () => {
  const failed = await run({ code: 'process.exit(3)', language: 'javascript' });
  assert.equal(failed.executed, false);
  assert.equal((failed as any).exitCode, 3);

  const looped = await run({ code: 'while (true) {}', language: 'javascript', timeout: 500 });
  assert.equal(looped.executed, false);
  assert.equal((looped as any).timedOut, true);
});

test('does not pass secrets to the snippet', async () => {
  process.env['OPENAI_API_KEY'] = 'secret';
  const result = await run({ code: 'console.log(process.env.OPENAI_API_KEY)', language: 'javascript' });
  delete process.env['OPENAI_API_KEY'];
  assert.equal(result.output, 'undefined');
});
