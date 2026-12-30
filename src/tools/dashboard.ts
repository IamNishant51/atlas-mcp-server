/**
 * Atlas Server - Project Metrics Dashboard
 *
 * Writes a static HTML page with metrics measured from the project. A section
 * whose data is not available says so; no value is made up.
 *
 * @module dashboard
 * @author Nishant Unavane
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { join, resolve } from 'path';
import { promisify } from 'util';
import { logger, createTimer } from '../utils.js';
import { directorySize, npmAudit, npmOutdated } from '../common/npm-info.js';

const execFileAsync = promisify(execFile);

// ============================================================================
// Types
// ============================================================================

export interface DashboardOptions {
  projectPath: string;
  outputPath?: string;

  // Sections, all included by default
  includeComplexity?: boolean;
  includeCoverage?: boolean;
  includeDependencies?: boolean;
  includeSecurity?: boolean;
  includePerformance?: boolean;
  includeGitStats?: boolean;

  title?: string;
  theme?: 'light' | 'dark' | 'auto';
  refreshInterval?: number; // Reload the page every N seconds
}

/** Metrics per section. Null means the data was not available. */
export interface ProjectMetrics {
  timestamp: string;
  complexity: ComplexityMetrics | null;
  coverage: CoverageMetrics | null;
  dependencies: DependencyMetrics | null;
  security: SecurityMetrics | null;
  buildOutput: BuildOutputMetrics | null;
  git: GitMetrics | null;
}

export interface ComplexityMetrics {
  files: number;
  lines: number;
  averagePerFile: number;
  highest: { file: string; complexity: number };
  filesAboveThreshold: number;
}

export interface CoverageMetrics {
  lines: number;
  branches: number | null;
  functions: number | null;
  source: string;
}

export interface DependencyMetrics {
  direct: number;
  /** Null without a package-lock.json */
  installed: number | null;
  /** Null if npm outdated could not run */
  outdated: number | null;
}

export interface SecurityMetrics {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface BuildOutputMetrics {
  directory: string;
  bytes: number;
}

export interface GitMetrics {
  totalCommits: number;
  contributors: number;
  branches: number;
  /** Changes in the last 30 days */
  recent: { commits: number; filesChanged: number; linesAdded: number; linesDeleted: number };
}

export interface DashboardResult {
  htmlPath: string;
  htmlContent: string;
  metrics: ProjectMetrics;
  executionTimeMs: number;
}

// ============================================================================
// Collecting metrics
// ============================================================================

const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', '__pycache__']);
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py|java|go|rs|rb|c|cc|cpp|cs|php)$/;
const BRANCH_POINT = /\b(?:if|elif|for|while|case|catch|except)\b|&&|\|\||\?(?![.?:])/g;
const COMPLEXITY_THRESHOLD = 50;

async function listSourceFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(async entry => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) return [];
      return listSourceFiles(join(dir, entry.name), `${name}/`);
    }
    return entry.isFile() && SOURCE_FILE.test(entry.name) ? [name] : [];
  }));
  return nested.flat();
}

/** Branch points per file. An approximation: strings and comments are counted too. */
async function collectComplexity(projectPath: string): Promise<ComplexityMetrics | null> {
  const files = await listSourceFiles(projectPath);
  if (files.length === 0) return null;

  let lines = 0;
  let total = 0;
  let filesAboveThreshold = 0;
  let highest = { file: '', complexity: 0 };
  for (const file of files) {
    const content = await fs.readFile(join(projectPath, file), 'utf-8').catch(() => '');
    const complexity = 1 + (content.match(BRANCH_POINT)?.length ?? 0);
    lines += content.split('\n').length;
    total += complexity;
    if (complexity > COMPLEXITY_THRESHOLD) filesAboveThreshold++;
    if (complexity > highest.complexity) highest = { file, complexity };
  }
  return { files: files.length, lines, averagePerFile: total / files.length, highest, filesAboveThreshold };
}

/** Read an existing Istanbul or lcov report. Tests are not run. */
async function collectCoverage(projectPath: string): Promise<CoverageMetrics | null> {
  const summaryPath = 'coverage/coverage-summary.json';
  try {
    const { total } = JSON.parse(await fs.readFile(join(projectPath, summaryPath), 'utf-8'));
    const pct = (metric: { pct?: unknown } | undefined) => (typeof metric?.pct === 'number' ? metric.pct : null);
    const lines = pct(total.lines);
    if (lines !== null) {
      return { lines, branches: pct(total.branches), functions: pct(total.functions), source: summaryPath };
    }
  } catch {
    // Fall through to lcov
  }

  const lcovPath = 'coverage/lcov.info';
  const lcov = await fs.readFile(join(projectPath, lcovPath), 'utf-8').catch(() => '');
  const sum = (key: string) =>
    [...lcov.matchAll(new RegExp(`^${key}:(\\d+)`, 'gm'))].reduce((acc, match) => acc + Number(match[1]), 0);
  const percent = (hit: string, found: string) => {
    const count = sum(found);
    return count > 0 ? Math.round((sum(hit) / count) * 1000) / 10 : null;
  };
  const lines = percent('LH', 'LF');
  if (lines === null) return null;
  return { lines, branches: percent('BRH', 'BRF'), functions: percent('FNH', 'FNF'), source: lcovPath };
}

async function collectDependencies(projectPath: string): Promise<DependencyMetrics | null> {
  const readJson = async (file: string) =>
    JSON.parse(await fs.readFile(join(projectPath, file), 'utf-8'));
  const pkg = await readJson('package.json').catch(() => null);
  if (!pkg) return null;

  const [lock, outdated] = await Promise.all([
    readJson('package-lock.json').catch(() => null),
    npmOutdated(projectPath),
  ]);
  return {
    direct: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length,
    installed: lock?.packages ? Object.keys(lock.packages).filter(path => path.includes('node_modules/')).length : null,
    outdated: outdated ? Object.values(outdated).filter(entry => entry.current !== entry.latest).length : null,
  };
}

async function collectSecurity(projectPath: string): Promise<SecurityMetrics | null> {
  const audit = await npmAudit(projectPath);
  if (!audit) return null;
  const counts: SecurityMetrics = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const { severity } of audit) counts[severity]++;
  return counts;
}

async function collectBuildOutput(projectPath: string): Promise<BuildOutputMetrics | null> {
  for (const directory of ['dist', 'build', 'out', '.next']) {
    const bytes = await directorySize(join(projectPath, directory));
    if (bytes) return { directory, bytes };
  }
  return null;
}

async function collectGit(projectPath: string): Promise<GitMetrics | null> {
  const git = async (...args: string[]) =>
    (await execFileAsync('git', ['-C', projectPath, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
  const lines = (text: string) => (text ? text.split('\n') : []);

  try {
    const [total, authors, branches, recentCommits, numstat] = await Promise.all([
      git('rev-list', '--count', 'HEAD'),
      git('shortlog', '-sne', 'HEAD'),
      git('branch', '--list', '--format=%(refname)'),
      git('rev-list', '--count', '--since=30 days ago', 'HEAD'),
      git('log', '--since=30 days ago', '--numstat', '--format='),
    ]);
    const files = new Set<string>();
    let linesAdded = 0;
    let linesDeleted = 0;
    for (const row of lines(numstat)) {
      const [added, deleted, file] = row.split('\t');
      if (!file) continue;
      files.add(file);
      linesAdded += Number(added) || 0; // "-" for binary files
      linesDeleted += Number(deleted) || 0;
    }
    return {
      totalCommits: Number(total),
      contributors: lines(authors).length,
      branches: lines(branches).length,
      recent: { commits: Number(recentCommits), filesChanged: files.size, linesAdded, linesDeleted },
    };
  } catch {
    return null; // Not a git repository, or no commits yet
  }
}

// ============================================================================
// HTML
// ============================================================================

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
}

function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

function row(label: string, value: string | number, alert = false): string {
  return `
      <div class="metric-row">
        <span class="metric-label">${escapeHtml(label)}</span>
        <span class="metric-value${alert ? ' critical' : ''}">${escapeHtml(value)}</span>
      </div>`;
}

const large = (value: string | number) => `
      <div class="metric-large">${escapeHtml(value)}</div>`;

const note = (text: string) => `
      <p class="note">${escapeHtml(text)}</p>`;

function card(title: string, body: string): string {
  return `
    <div class="card">
      <div class="card-header"><div class="card-title">${escapeHtml(title)}</div></div>${body}
    </div>`;
}

function complexityCard(m: ComplexityMetrics | null): string {
  if (!m) return card('Complexity', note('No source files found.'));
  return card('Complexity', large(m.averagePerFile.toFixed(1)) + note('Average branch points per file') +
    row('Source files', m.files) +
    row('Lines', m.lines) +
    row(`Files above ${COMPLEXITY_THRESHOLD}`, m.filesAboveThreshold) +
    row('Highest', `${m.highest.file} (${m.highest.complexity})`));
}

function coverageCard(m: CoverageMetrics | null): string {
  if (!m) {
    return card('Test coverage', note('No coverage report found. Run your tests with coverage to create coverage/coverage-summary.json or coverage/lcov.info.'));
  }
  const percent = (value: number | null) => (value === null ? 'Not reported' : `${value}%`);
  return card('Test coverage', `
      <div class="score-circle" style="--score: ${m.lines}">
        <div class="score-inner">
          <div class="score-value">${m.lines}%</div>
          <div class="score-label">Lines</div>
        </div>
      </div>` + row('Branches', percent(m.branches)) + row('Functions', percent(m.functions)) + row('Source', m.source));
}

function dependenciesCard(m: DependencyMetrics | null): string {
  if (!m) return card('Dependencies', note('No package.json found.'));
  return card('Dependencies', large(m.direct) + note('Direct dependencies') +
    row('Installed in total', m.installed ?? 'No package-lock.json') +
    row('Outdated', m.outdated ?? 'Could not check'));
}

function securityCard(m: SecurityMetrics | null): string {
  if (!m) return card('Known vulnerabilities', note('npm audit could not run. It needs a package-lock.json and access to the npm registry.'));
  const cell = (level: keyof SecurityMetrics) => `
        <div class="security-item">
          <div class="security-count ${level}">${m[level]}</div>
          <div class="metric-label">${level[0]!.toUpperCase()}${level.slice(1)}</div>
        </div>`;
  return card('Known vulnerabilities', `
      <div class="security-grid">${cell('critical')}${cell('high')}${cell('medium')}${cell('low')}
      </div>` + note('Vulnerable packages reported by npm audit.'));
}

function buildOutputCard(m: BuildOutputMetrics | null): string {
  if (!m) return card('Build output', note('No dist, build, out or .next directory found.'));
  return card('Build output', large(formatBytes(m.bytes)) + row('Directory', m.directory));
}

function gitCard(m: GitMetrics | null): string {
  if (!m) return card('Git activity', note('Not a git repository.'));
  return card('Git activity', large(m.totalCommits) + note('Commits') +
    row('Contributors', m.contributors) +
    row('Local branches', m.branches) +
    row('Commits, last 30 days', m.recent.commits) +
    row('Files changed, last 30 days', m.recent.filesChanged) +
    row('Lines, last 30 days', `+${m.recent.linesAdded} / -${m.recent.linesDeleted}`));
}

function generateDashboardHTML(options: DashboardOptions, metrics: ProjectMetrics): string {
  const title = escapeHtml(options.title ?? 'Atlas Code Metrics Dashboard');
  const theme = ['light', 'dark', 'auto'].includes(options.theme ?? '') ? options.theme : 'dark';
  const refresh = Number(options.refreshInterval);
  const cards = [
    options.includeComplexity !== false && complexityCard(metrics.complexity),
    options.includeCoverage !== false && coverageCard(metrics.coverage),
    options.includeDependencies !== false && dependenciesCard(metrics.dependencies),
    options.includeSecurity !== false && securityCard(metrics.security),
    options.includePerformance !== false && buildOutputCard(metrics.buildOutput),
    options.includeGitStats !== false && gitCard(metrics.git),
  ].filter(Boolean);

  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">${refresh > 0 ? `
  <meta http-equiv="refresh" content="${refresh}">` : ''}
  <title>${title}</title>
  <style>
    :root {
      --bg-primary: #1a1a2e;
      --bg-secondary: #16213e;
      --bg-card: #0f3460;
      --text-primary: #e6e6e6;
      --text-secondary: #a0a0a0;
      --accent: #00d4ff;
      --success: #00ff88;
      --warning: #ffaa00;
      --danger: #ff4757;
      --border: #2a2a3e;
    }
    
    [data-theme="light"] {
      --bg-primary: #f5f5f5;
      --bg-secondary: #ffffff;
      --bg-card: #ffffff;
      --text-primary: #1a1a1a;
      --text-secondary: #666666;
      --accent: #0066cc;
      --success: #00aa44;
      --warning: #ff8800;
      --danger: #cc0000;
      --border: #e0e0e0;
    }
    
    @media (prefers-color-scheme: light) {
      [data-theme="auto"] {
        --bg-primary: #f5f5f5;
        --bg-secondary: #ffffff;
        --bg-card: #ffffff;
        --text-primary: #1a1a1a;
        --text-secondary: #666666;
        --accent: #0066cc;
        --success: #00aa44;
        --warning: #ff8800;
        --danger: #cc0000;
        --border: #e0e0e0;
      }
    }

    .note { color: var(--text-secondary); margin-top: 1rem; line-height: 1.5; }

    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }
    
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: var(--bg-primary);
      color: var(--text-primary);
      padding: 2rem;
    }
    
    .header {
      text-align: center;
      margin-bottom: 3rem;
    }
    
    .header h1 {
      font-size: 2.5rem;
      background: linear-gradient(135deg, var(--accent), var(--success));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      margin-bottom: 0.5rem;
    }
    
    .header .timestamp {
      color: var(--text-secondary);
      font-size: 0.9rem;
    }
    
    .dashboard {
      max-width: 1400px;
      margin: 0 auto;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
      gap: 1.5rem;
    }
    
    .card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 1.5rem;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    
    .card:hover {
      transform: translateY(-4px);
      box-shadow: 0 8px 24px rgba(0,212,255,0.15);
    }
    
    .card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 1rem;
    }
    
    .card-title {
      font-size: 1.2rem;
      font-weight: 600;
    }
    
    .metric-large {
      font-size: 3rem;
      font-weight: 700;
      margin: 1rem 0;
      background: linear-gradient(135deg, var(--accent), var(--success));
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    
    .metric-row {
      display: flex;
      justify-content: space-between;
      padding: 0.75rem 0;
      border-bottom: 1px solid var(--border);
    }
    
    .metric-row:last-child {
      border-bottom: none;
    }
    
    .metric-label {
      color: var(--text-secondary);
    }
    
    .metric-value {
      font-weight: 600;
    }
    
    .progress-bar {
      width: 100%;
      height: 8px;
      background: var(--bg-secondary);
      border-radius: 4px;
      overflow: hidden;
      margin: 0.5rem 0;
    }
    
    .progress-fill {
      height: 100%;
      background: linear-gradient(90deg, var(--accent), var(--success));
      transition: width 0.3s ease;
    }
    
    .security-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 1rem;
      margin-top: 1rem;
    }
    
    .security-item {
      text-align: center;
      padding: 1rem;
      background: var(--bg-secondary);
      border-radius: 8px;
    }
    
    .security-count {
      font-size: 2rem;
      font-weight: 700;
      margin-bottom: 0.25rem;
    }
    
    .critical { color: var(--danger); }
    .high { color: var(--warning); }
    .medium { color: var(--accent); }
    .low { color: var(--text-secondary); }
    
    .score-circle {
      width: 150px;
      height: 150px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 1rem auto;
      background: conic-gradient(
        var(--success) 0deg,
        var(--success) calc(var(--score) * 3.6deg),
        var(--bg-secondary) calc(var(--score) * 3.6deg),
        var(--bg-secondary) 360deg
      );
    }
    
    .score-inner {
      width: 120px;
      height: 120px;
      border-radius: 50%;
      background: var(--bg-card);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-direction: column;
    }
    
    .score-value {
      font-size: 2.5rem;
      font-weight: 700;
    }
    
    .score-label {
      font-size: 0.9rem;
      color: var(--text-secondary);
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>${title}</h1>
    <div class="timestamp">Generated on ${metrics.timestamp}</div>
  </div>

  <div class="dashboard">${cards.join('\n')}
  </div>
</body>
</html>
`;
}

// ============================================================================
// Main
// ============================================================================

/**
 * Measure a project and write the results to an HTML file
 */
export async function generateDashboard(options: DashboardOptions): Promise<DashboardResult> {
  const timer = createTimer();
  const projectPath = resolve(options.projectPath);
  const outputPath = options.outputPath ?? join(projectPath, 'atlas-dashboard.html');

  // Skip the work for sections that are turned off
  const when = <T>(flag: boolean | undefined, collect: (path: string) => Promise<T | null>) =>
    flag === false ? null : collect(projectPath);
  const [complexity, coverage, dependencies, security, buildOutput, git] = await Promise.all([
    when(options.includeComplexity, collectComplexity),
    when(options.includeCoverage, collectCoverage),
    when(options.includeDependencies, collectDependencies),
    when(options.includeSecurity, collectSecurity),
    when(options.includePerformance, collectBuildOutput),
    when(options.includeGitStats, collectGit),
  ]);
  const metrics: ProjectMetrics = {
    timestamp: new Date().toISOString(),
    complexity, coverage, dependencies, security, buildOutput, git,
  };

  const htmlContent = generateDashboardHTML(options, metrics);
  await fs.writeFile(outputPath, htmlContent, 'utf-8');

  const executionTimeMs = timer.elapsed();
  logger.info({ outputPath, executionTimeMs }, 'Dashboard generated successfully');
  return { htmlPath: outputPath, htmlContent, metrics, executionTimeMs };
}

export default generateDashboard;
