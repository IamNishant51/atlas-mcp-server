/**
 * Real package data from npm and the lockfile, shared by the dependency
 * analysis and the dashboard. Nothing here is estimated: when a source is
 * unavailable the functions return null and the caller reports that.
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { join } from 'path';

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface AuditEntry {
  name: string;
  severity: Severity;
  isDirect: boolean;
  titles: string[];
  urls: string[];
  range: string;
  /** Version to install, or true when `npm audit fix` is enough */
  fix: string | boolean;
}

export interface OutdatedEntry {
  current?: string;
  wanted: string;
  latest: string;
}

/** Longest time to wait for an npm command that talks to the registry */
const NPM_TIMEOUT_MS = 45000;

/**
 * Run an npm command that prints JSON. npm exits non-zero when it finds
 * something, so stdout is parsed whatever the exit code.
 */
function runNpmJson(projectPath: string, args: string[]): Promise<any | null> {
  return new Promise(resolve => {
    execFile(
      'npm',
      args,
      {
        cwd: projectPath,
        encoding: 'utf-8',
        timeout: NPM_TIMEOUT_MS,
        maxBuffer: 64 * 1024 * 1024,
        // npm is a .cmd script on Windows. The arguments are constants, so
        // no caller-supplied text reaches the shell.
        shell: process.platform === 'win32',
      },
      (error, stdout) => {
        const code = (error as { code?: unknown } | null)?.code;
        if (error && typeof code !== 'number') return resolve(null);
        try {
          resolve(JSON.parse(stdout.trim() || '{}'));
        } catch {
          resolve(null);
        }
      }
    );
  });
}

function toSeverity(value: unknown): Severity {
  if (value === 'critical' || value === 'high') return value;
  return value === 'moderate' ? 'medium' : 'low';
}

/** Known vulnerabilities from `npm audit`, or null if the audit could not run */
export async function npmAudit(projectPath: string): Promise<AuditEntry[] | null> {
  const report = await runNpmJson(projectPath, ['audit', '--json']);
  if (!report?.vulnerabilities) return null;

  return Object.entries<any>(report.vulnerabilities).map(([name, vuln]) => {
    const advisories = (vuln.via as any[]).filter(via => typeof via === 'object');
    const parents = (vuln.via as any[]).filter(via => typeof via === 'string');
    const fix = vuln.fixAvailable;
    return {
      name,
      severity: toSeverity(vuln.severity),
      isDirect: Boolean(vuln.isDirect),
      titles: advisories.length > 0
        ? advisories.map(a => String(a.title))
        : [`Depends on vulnerable ${parents.join(', ')}`],
      urls: advisories.map(a => String(a.url)),
      range: String(vuln.range),
      fix: typeof fix === 'object' && fix ? `${fix.name}@${fix.version}` : Boolean(fix),
    };
  });
}

/** Outdated packages from `npm outdated`, or null if it could not run */
export async function npmOutdated(projectPath: string): Promise<Record<string, OutdatedEntry> | null> {
  const report = await runNpmJson(projectPath, ['outdated', '--json']);
  if (!report || report.error) return null;

  const result: Record<string, OutdatedEntry> = {};
  for (const [name, value] of Object.entries<any>(report)) {
    // npm returns a list when a package is installed in several places
    const entry = Array.isArray(value) ? value[0] : value;
    if (entry?.latest) {
      result[name] = { current: entry.current, wanted: entry.wanted, latest: entry.latest };
    }
  }
  return result;
}

/** Total size of a directory in bytes, or null if it does not exist */
export async function directorySize(dir: string, skip: string[] = []): Promise<number | null> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const sizes = await Promise.all(entries.map(async entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return skip.includes(entry.name) ? 0 : (await directorySize(path, skip)) ?? 0;
    }
    if (!entry.isFile()) return 0;
    return fs.stat(path).then(s => s.size, () => 0);
  }));
  return sizes.reduce((sum, size) => sum + size, 0);
}
