#!/usr/bin/env node
/**
 * Adds Atlas to the MCP configuration of the editors installed on this machine.
 */

import fs from 'fs';
import path from 'path';
import os from 'os';

interface Client {
  name: string;
  file: string;
  /** Top-level key that holds the servers */
  key: 'mcpServers' | 'servers';
}

const SERVER = { command: 'npx', args: ['-y', 'atlas-pipeline-mcp'] };

/** Directory where desktop apps keep their settings */
function appDataDir(home: string): string {
  if (process.platform === 'win32') return process.env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  return process.env['XDG_CONFIG_HOME'] ?? path.join(home, '.config');
}

function clients(): Client[] {
  const home = os.homedir();
  const appData = appDataDir(home);
  return [
    { name: 'Cursor', file: path.join(home, '.cursor', 'mcp.json'), key: 'mcpServers' },
    { name: 'Windsurf', file: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers' },
    { name: 'Claude Desktop', file: path.join(appData, 'Claude', 'claude_desktop_config.json'), key: 'mcpServers' },
    { name: 'VS Code', file: path.join(appData, 'Code', 'User', 'mcp.json'), key: 'servers' },
  ];
}

/** Add Atlas to one config file, keeping everything else in it */
function configure(client: Client): string {
  let config: Record<string, any> = {};
  const exists = fs.existsSync(client.file);

  if (exists) {
    const content = fs.readFileSync(client.file, 'utf8');
    if (content.trim()) {
      try {
        config = JSON.parse(content);
      } catch {
        // Comments are allowed in some of these files. Rewriting would lose them.
        throw new Error(`${client.file} is not plain JSON, so it was left unchanged. Add this under "${client.key}" yourself:\n    "atlas": ${JSON.stringify(SERVER)}`);
      }
    }
  }

  if (config[client.key]?.atlas) return `already configured in ${client.file}`;

  config[client.key] = {
    ...config[client.key],
    atlas: client.key === 'servers' ? { type: 'stdio', ...SERVER } : SERVER,
  };
  if (exists) fs.copyFileSync(client.file, `${client.file}.bak`);
  fs.writeFileSync(client.file, JSON.stringify(config, null, 2) + '\n');
  return `added to ${client.file}`;
}

function main(): void {
  // An editor is installed if its settings directory exists
  const installed = clients().filter(client => fs.existsSync(path.dirname(client.file)));

  if (installed.length === 0) {
    console.log('No supported editor found (Cursor, Windsurf, Claude Desktop, VS Code).');
    console.log('See https://github.com/IamNishant51/atlas-mcp-server#install for manual setup.');
    return;
  }

  for (const client of installed) {
    try {
      console.log(`${client.name}: ${configure(client)}`);
    } catch (error) {
      console.error(`${client.name}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
  console.log('\nRestart your editor to load Atlas.');
}

main();
