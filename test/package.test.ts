import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { connect, project } from './helpers.js';

// The bundle runs from a directory without node_modules, as it does once installed
let dir: string;
let dist: string;
before(async () => {
  dir = await project({ 'package.json': '{"type":"module"}', '.env': 'ATLAS_TEST=1\n' });
  dist = join(dir, 'dist');
  execFileSync(process.execPath, ['scripts/build.mjs', dist]);
});

// Answers like the OpenAI and Anthropic APIs
const requests: string[] = [];
const text = '{"primaryIntent":"testing","confidence":0.9,"keywords":[],"requiresClarification":false}';
const api = createServer((request, response) => {
  requests.push(request.url!);
  request.resume();
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(request.url!.includes('messages')
    ? { content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } }
    : { choices: [{ message: { role: 'assistant', content: text } }] }));
});
before(() => new Promise<void>(done => api.listen(0, '127.0.0.1', done)));
after(() => { api.closeAllConnections(); api.close(); });

test('the bundle has every tool, and includes the licenses of what it bundles', async () => {
  // dir has a .env file: loading it must not print to stdout, which carries the protocol
  const { client, call } = await connect({ server: join(dist, 'mcp.js'), cwd: dir });
  const errors: Error[] = [];
  client.onerror = error => errors.push(error);
  const { tools } = await client.listTools();
  const review = await call('atlas_review', { code: 'eval(x)', language: 'javascript' }).finally(() => client.close());
  assert.equal(tools.length, 38);
  assert.equal(client.getServerVersion()?.version, JSON.parse(await readFile('package.json', 'utf-8')).version);
  assert.ok('overallScore' in review);
  assert.deepEqual(errors, []);
  assert.match(await readFile(join(dist, 'THIRD_PARTY_LICENSES.txt'), 'utf-8'), /@modelcontextprotocol\/sdk/);
});

test('the bundle can use OpenAI and Anthropic', async () => {
  const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  for (const [env, path] of [
    [{ OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `${url}/v1` }, '/v1/chat/completions'],
    [{ ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: url }, '/v1/messages'],
  ] as const) {
    requests.length = 0;
    const { client, call } = await connect({ server: join(dist, 'mcp.js'), env });
    const intent = await call('atlas_intent', { message: 'refactor the login page' }).finally(() => client.close());
    assert.ok(requests.includes(path), `${path} was not called: ${requests}`);
    assert.equal(intent.primaryIntent, 'testing');
  }
});

test('the server exits when its client goes away', () => {
  // Standard input is closed from the start. Throws if the timeout is reached.
  execFileSync(process.execPath, [join(dist, 'mcp.js')], {
    input: '', timeout: 10_000, env: { PATH: process.env['PATH'], OLLAMA_BASE_URL: 'http://127.0.0.1:9' },
  });
});

test('the bundled HTTP server and setup command start', async () => {
  const setup = execFileSync(process.execPath, [join(dist, 'setup.js')], {
    env: { PATH: process.env['PATH'], HOME: dir, USERPROFILE: dir }, encoding: 'utf-8',
  });
  assert.ok(setup.length > 0);

  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [join(dist, 'server.js')], {
    cwd: dir, stdio: 'ignore',
    env: { PATH: process.env['PATH'], HOST: '127.0.0.1', PORT: String(port), OLLAMA_BASE_URL: 'http://127.0.0.1:9' },
  });
  try {
    let info: { name: string } | undefined;
    for (let attempt = 0; attempt < 50 && !info; attempt++) {
      info = await fetch(`http://127.0.0.1:${port}/api/info`).then(r => r.json(), () => undefined) as typeof info;
      if (!info) await new Promise(done => setTimeout(done, 100));
    }
    assert.equal(info?.name, 'atlas-server');
  } finally {
    server.kill();
  }
});

test('the MCP Registry entry matches the package', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf-8'));
  const entry = JSON.parse(await readFile('server.json', 'utf-8'));
  assert.equal(entry.name, pkg.mcpName);
  assert.equal(entry.version, pkg.version);
  assert.equal(entry.packages[0].identifier, pkg.name);
  assert.equal(entry.packages[0].version, pkg.version);
  assert.ok(entry.description.length <= 100);
});
