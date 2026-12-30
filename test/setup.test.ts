import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { project } from './helpers.js';

const setup = (home: string) => spawnSync(process.execPath, ['--import', 'tsx', resolve('src/setup.ts')], {
  env: { PATH: process.env['PATH'], HOME: home, XDG_CONFIG_HOME: join(home, '.config') },
  encoding: 'utf-8',
});

test('setup writes the files each editor reads', { skip: process.platform !== 'linux' }, async () => {
  const commented = '{\n  // mine\n  "mcpServers": {}\n}';
  const home = await project({
    '.cursor/mcp.json': '{"mcpServers":{"other":{"command":"x"}}}',
    '.config/Code/User/settings.json': '{}',
    '.codeium/windsurf/mcp_config.json': commented,
  });
  const result = setup(home);
  const cursor = JSON.parse(await readFile(join(home, '.cursor/mcp.json'), 'utf-8'));
  const vscode = JSON.parse(await readFile(join(home, '.config/Code/User/mcp.json'), 'utf-8'));
  assert.deepEqual(Object.keys(cursor.mcpServers), ['other', 'atlas']);
  assert.equal(vscode.servers.atlas.type, 'stdio');
  // A file it cannot parse is left alone, and reported
  assert.equal(await readFile(join(home, '.codeium/windsurf/mcp_config.json'), 'utf-8'), commented);
  assert.equal(result.status, 1);
  assert.match(setup(home).stdout, /Cursor: already configured/);
});
