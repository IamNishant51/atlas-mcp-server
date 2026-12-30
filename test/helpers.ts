import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CreateMessageRequestSchema } from '@modelcontextprotocol/sdk/types.js';

/** Create a temporary directory holding the given files */
export async function project(files: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'atlas-test-'));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
}

/** Start the server, from source unless given a file, and connect to it, optionally offering sampling */
export async function connect(options: { sampling?: (prompt: string) => string; env?: Record<string, string>; server?: string; cwd?: string } = {}) {
  const { sampling } = options;
  const client = new Client({ name: 'test', version: '1' }, { capabilities: sampling ? { sampling: {} } : {} });
  if (sampling) {
    client.setRequestHandler(CreateMessageRequestSchema, async request => {
      const content = request.params.messages[0]!.content as { text: string };
      return { model: 'test-model', role: 'assistant', content: { type: 'text', text: sampling(content.text) } };
    });
  }
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: options.server ? [options.server] : ['--import', 'tsx', resolve('src/mcp.ts')],
    cwd: options.cwd,
    // Nothing listens on this port, so a local Ollama cannot affect the tests
    env: { PATH: process.env['PATH']!, OLLAMA_BASE_URL: 'http://127.0.0.1:9', ...options.env },
    stderr: 'ignore',
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return JSON.parse((result.content as { text: string }[])[0]!.text);
  };
  return { client, call };
}
