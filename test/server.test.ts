import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { connect } from './helpers.js';

test('the README lists exactly the tools the server registers', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  await client.close();
  const readme = await readFile('README.md', 'utf-8');
  const documented = [...readme.matchAll(/^\| `(atlas_\w+)`/gm)].map(match => match[1]);
  assert.deepEqual(documented.sort(), tools.map(tool => tool.name).sort());
});

test("uses the client's model when the client supports sampling", async () => {
  const { client, call } = await connect({
    sampling: () => '{"overallConfidence": 88, "reliabilityLevel": "high"}',
  });
  const providers = await call('atlas_providers');
  const score = await call('atlas_confidence_scorer', { suggestion: 'x' });
  await client.close();
  assert.equal(providers.currentModel, 'client-sampling');
  assert.equal(score.overallConfidence, 88);
});

test('works without a model, and says when a tool needs one', async () => {
  const { client, call } = await connect();
  const providers = await call('atlas_providers');
  const score = await call('atlas_confidence_scorer', { suggestion: 'x' });
  const ranked = await call('atlas_context_prioritizer', { task: 'provider', projectPath: process.cwd() });
  const review = await call('atlas_review', { code: 'eval(x)', language: 'javascript' });
  await client.close();
  assert.equal(providers.fallbackMode, true);
  assert.match(score.error, /needs a model/);
  assert.ok(ranked.prioritizedFiles.length > 0);
  assert.equal(typeof review.overallScore, 'number');
});

test('falls back to static analysis when the model replies with the wrong shape', async () => {
  const { client, call } = await connect({ sampling: () => '{"unexpected": true}' });
  const code = 'function add(a, b) { return a + b; }';
  const intent = await call('atlas_intent', { message: 'refactor the login page' });
  const plan = await call('atlas_decompose', { task: 'add login' });
  const tests = await call('atlas_test', { code });
  const docs = await call('atlas_docs', { code });
  const explained = await call('atlas_explain', { code });
  const debugged = await call('atlas_debug', { error: 'TypeError: x is undefined' });
  await client.close();
  assert.equal(intent.primaryIntent, 'refactoring');
  assert.ok(plan.tasks.length > 0);
  assert.match(tests.tests.code, /describe/);
  assert.match(docs.documentedCode, /function add/);
  assert.ok(explained.explanation.summary);
  assert.ok(debugged.analysis.rootCause);
});
