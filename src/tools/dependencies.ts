/**
 * Atlas Server - Dependency Analysis and Management Tool
 * 
 * Comprehensive dependency management and analysis:
 * - Dependency graph visualization
 * - Circular dependency detection
 * - Unused dependency identification
 * - Security vulnerability scanning
 * - Version compatibility checking
 * - License compliance verification
 * - Bundle size impact analysis
 * - Upgrade path recommendations
 * 
 * @module dependencies
 * @author Nishant Unavane
 * @version 1.0.0
 */

import { promises as fs } from 'fs';
import { join, resolve } from 'path';
import { directorySize, npmAudit, npmOutdated } from '../common/npm-info.js';
import { logger, createTimer } from '../utils.js';
import { z } from 'zod';

// ============================================================================
// Types
// ============================================================================

export interface DependencyAnalysisOptions {
  projectPath: string;
  checkSecurity?: boolean;
  checkLicenses?: boolean;
  findUnused?: boolean;
  analyzeBundleSize?: boolean;
  suggestUpgrades?: boolean;
}

export interface DependencyAnalysisResult {
  projectPath: string;
  dependencies: DependencyInfo[];
  devDependencies: DependencyInfo[];
  graph: DependencyGraph;
  issues: DependencyIssue[];
  recommendations: Recommendation[];
  statistics: DependencyStatistics;
  executionTimeMs: number;
  warnings: string[];
}

export interface DependencyInfo {
  name: string;
  currentVersion: string;
  latestVersion?: string;
  type: 'dependency' | 'devDependency' | 'peerDependency';
  size?: number; // in bytes
  license?: string;
  isUsed: boolean;
  directDependents: string[]; // Which files import this
  transitiveCount: number; // Number of transitive dependencies
  vulnerabilities?: Vulnerability[];
  updateAvailable?: boolean;
  majorVersionBehind?: number;
}

export interface Vulnerability {
  severity: 'critical' | 'high' | 'medium' | 'low';
  title: string;
  description: string;
  fixedIn?: string;
  cve?: string;
}

export interface DependencyGraph {
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  circularDependencies: string[][];
  maxDepth: number;
  totalNodes: number;
}

export interface DependencyNode {
  id: string;
  name: string;
  version: string;
  depth: number;
}

export interface DependencyEdge {
  from: string;
  to: string;
}

export interface DependencyIssue {
  type: IssueType;
  severity: 'critical' | 'high' | 'medium' | 'low';
  dependency: string;
  description: string;
  solution?: string;
}

export type IssueType =
  | 'circular-dependency'
  | 'unused-dependency'
  | 'security-vulnerability'
  | 'license-incompatible'
  | 'version-conflict'
  | 'outdated-major'
  | 'deprecated-package'
  | 'large-bundle-impact';

export interface Recommendation {
  priority: number; // 1-10
  category: 'security' | 'performance' | 'maintenance' | 'cost';
  action: string;
  reason: string;
  estimatedImpact: string;
}

export interface DependencyStatistics {
  totalDependencies: number;
  directDependencies: number;
  transitiveDependencies: number;
  unusedCount: number;
  outdatedCount: number;
  vulnerableCount: number;
  totalBundleSize: number;
  licenseBreakdown: Record<string, number>;
}

// ============================================================================
// Validation Schema
// ============================================================================

const DependencyAnalysisOptionsSchema = z.object({
  projectPath: z.string().min(1),
  checkSecurity: z.boolean().optional(),
  checkLicenses: z.boolean().optional(),
  findUnused: z.boolean().optional(),
  analyzeBundleSize: z.boolean().optional(),
  suggestUpgrades: z.boolean().optional(),
});

// ============================================================================
// Package.json Parsing
// ============================================================================

/**
 * Read and parse package.json
 */
async function readPackageJson(projectPath: string): Promise<{
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  name: string;
  version: string;
}> {
  try {
    const pkgPath = join(projectPath, 'package.json');
    const content = await fs.readFile(pkgPath, 'utf-8');
    const pkg = JSON.parse(content);
    
    return {
      dependencies: pkg.dependencies || {},
      devDependencies: pkg.devDependencies || {},
      peerDependencies: pkg.peerDependencies || {},
      name: pkg.name || 'unknown',
      version: pkg.version || '0.0.0',
    };
  } catch (error) {
    throw new Error(`Failed to read package.json: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}

/**
 * Read package-lock.json for dependency tree
 */
async function readPackageLock(projectPath: string): Promise<any> {
  try {
    const lockPath = join(projectPath, 'package-lock.json');
    const content = await fs.readFile(lockPath, 'utf-8');
    return JSON.parse(content);
  } catch (error) {
    logger.warn('No package-lock.json found - dependency tree will be incomplete');
    return null;
  }
}

// ============================================================================
// Dependency Graph Building
// ============================================================================

/**
 * Build dependency graph from package-lock.json
 */
function buildDependencyGraph(packageLock: any): DependencyGraph {
  const packages: Record<string, any> = packageLock?.packages ?? {};
  const nodes: DependencyNode[] = [];
  const edges: DependencyEdge[] = [];
  const idOf = (path: string) =>
    `${path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)}@${packages[path].version}`;

  // Find the copy of a package that Node would load from a given location
  const resolveFrom = (from: string, name: string): string | undefined => {
    for (let base = from; ; ) {
      const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
      if (packages[candidate]) return candidate;
      if (!base) return undefined;
      const parent = base.lastIndexOf('/node_modules/');
      base = parent === -1 ? '' : base.slice(0, parent);
    }
  };

  const root = packages[''] ?? {};
  const seen = new Set<string>();
  let level = Object.keys({ ...root.dependencies, ...root.devDependencies })
    .map(name => resolveFrom('', name))
    .filter((path): path is string => path !== undefined);

  // Breadth first, so depth is the shortest distance from the project
  for (let depth = 0; level.length > 0; depth++) {
    const next: string[] = [];
    for (const path of level) {
      if (seen.has(path)) continue;
      seen.add(path);
      const id = idOf(path);
      nodes.push({ id, name: id.slice(0, id.lastIndexOf('@')), version: packages[path].version, depth });
      for (const name of Object.keys({ ...packages[path].dependencies, ...packages[path].optionalDependencies })) {
        const target = resolveFrom(path, name);
        if (!target) continue;
        edges.push({ from: id, to: idOf(target) });
        next.push(target);
      }
    }
    level = next;
  }

  return {
    nodes,
    edges,
    circularDependencies: detectCircularDependencies(edges),
    maxDepth: nodes.reduce((max, n) => Math.max(max, n.depth), 0),
    totalNodes: nodes.length,
  };
}

/**
 * Detect circular dependencies using DFS
 */
function detectCircularDependencies(edges: DependencyEdge[]): string[][] {
  const adjList = new Map<string, string[]>();
  
  // Build adjacency list
  for (const edge of edges) {
    if (!adjList.has(edge.from)) {
      adjList.set(edge.from, []);
    }
    adjList.get(edge.from)!.push(edge.to);
  }
  
  const circular: string[][] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  
  function dfs(node: string, path: string[]): void {
    if (visiting.has(node)) {
      // Found cycle
      const cycleStart = path.indexOf(node);
      if (cycleStart !== -1) {
        circular.push(path.slice(cycleStart));
      }
      return;
    }
    
    if (visited.has(node)) return;
    
    visiting.add(node);
    path.push(node);
    
    const neighbors = adjList.get(node) || [];
    for (const neighbor of neighbors) {
      dfs(neighbor, [...path]);
    }
    
    visiting.delete(node);
    visited.add(node);
  }
  
  for (const node of adjList.keys()) {
    if (!visited.has(node)) {
      dfs(node, []);
    }
  }
  
  return circular;
}

// ============================================================================
// Usage Detection
// ============================================================================

/**
 * Find which dependencies are actually used in the codebase (OPTIMIZED)
 */
async function detectUsedDependencies(projectPath: string, dependencies: string[]): Promise<Set<string>> {
  const used = new Set<string>();
  
  if (dependencies.length === 0) {
    return used;
  }
  
  try {
    const sourceFiles = await findSourceFiles(projectPath);
    
    // Read files in parallel batches to improve performance
    const BATCH_SIZE = 10;
    const depPatterns = createDependencyPatterns(dependencies);
    
    for (let i = 0; i < sourceFiles.length; i += BATCH_SIZE) {
      const batch = sourceFiles.slice(i, i + BATCH_SIZE);
      const contents = await Promise.all(
        batch.map(file => fs.readFile(file, 'utf-8').catch(() => ''))
      );
      
      // Check each file content against dependency patterns
      for (const content of contents) {
        for (const [dep, patterns] of depPatterns.entries()) {
          if (!used.has(dep) && patterns.some(p => p.test(content))) {
            used.add(dep);
          }
        }
      }
    }
  } catch (error) {
    logger.warn({ error }, 'Failed to detect used dependencies');
  }
  
  return used;
}

/**
 * Create dependency regex patterns once (performance optimization)
 */
function createDependencyPatterns(dependencies: string[]): Map<string, RegExp[]> {
  const patterns = new Map<string, RegExp[]>();
  
  for (const dep of dependencies) {
    const escaped = dep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // import x from 'dep', import 'dep', import('dep'), require('dep'),
    // export from 'dep', and the same for paths inside the package
    patterns.set(dep, [
      new RegExp(`(?:\\bfrom|\\bimport|\\bimport\\s*\\(|\\brequire\\s*\\()\\s*['"]${escaped}(?:/[^'"]*)?['"]`),
    ]);
  }
  
  return patterns;
}

/**
 * Find all source files in project (optimized with parallel scanning)
 */
async function findSourceFiles(projectPath: string): Promise<string[]> {
  const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.next']);
  const SOURCE_EXTENSIONS = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
  const files: string[] = [];
  
  async function scan(dir: string, depth: number = 0): Promise<void> {
    // Limit recursion depth to prevent excessive scanning
    if (depth > 10) return;
    
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      
      // Separate directories and files for parallel processing
      const dirs: string[] = [];
      
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        
        if (entry.isDirectory()) {
          if (!EXCLUDED_DIRS.has(entry.name)) {
            dirs.push(fullPath);
          }
        } else if (entry.isFile() && SOURCE_EXTENSIONS.test(entry.name)) {
          files.push(fullPath);
        }
      }
      
      // Scan subdirectories in parallel
      if (dirs.length > 0) {
        await Promise.all(dirs.map(d => scan(d, depth + 1)));
      }
    } catch (error) {
      // Skip directories we can't read
    }
  }
  
  await scan(projectPath);
  return files;
}

/**
 * License of an installed package, from the lockfile or its package.json
 */
async function getPackageLicense(projectPath: string, name: string, locked: any): Promise<string> {
  if (typeof locked?.license === 'string') return locked.license;
  try {
    const pkg = JSON.parse(await fs.readFile(join(projectPath, 'node_modules', name, 'package.json'), 'utf-8'));
    const license = pkg.license ?? pkg.licenses?.[0];
    return (typeof license === 'object' ? license?.type : license) || 'Unknown';
  } catch {
    return 'Unknown';
  }
}

// ============================================================================
// Main Analysis Function
// ============================================================================

/**
 * Comprehensive dependency analysis
 */
export async function analyzeDependencies(options: DependencyAnalysisOptions): Promise<DependencyAnalysisResult> {
  const timer = createTimer();
  
  const {
    projectPath,
    checkSecurity = true,
    checkLicenses = true,
    findUnused = true,
    analyzeBundleSize = true,
    suggestUpgrades = true,
  } = DependencyAnalysisOptionsSchema.parse(options);

  logger.info({ projectPath }, 'Starting dependency analysis');

  const warnings: string[] = [];
  const issues: DependencyIssue[] = [];
  const recommendations: Recommendation[] = [];
  
  // Read package.json and package-lock.json
  const pkg = await readPackageJson(projectPath);
  const packageLock = await readPackageLock(projectPath);
  
  // These talk to the npm registry, so run them together
  const [audit, outdated] = await Promise.all([
    checkSecurity && packageLock ? npmAudit(projectPath) : null,
    suggestUpgrades ? npmOutdated(projectPath) : null,
  ]);
  if (!packageLock) warnings.push('No package-lock.json found: the dependency graph and vulnerability check were skipped');
  else if (checkSecurity && !audit) warnings.push('npm audit could not run, so vulnerabilities were not checked');
  if (suggestUpgrades && !outdated) warnings.push('npm outdated could not run, so newer versions were not checked');

  const allDeps = {
    ...pkg.dependencies,
    ...pkg.devDependencies,
  };
  
  // Build dependency graph
  const graph = packageLock ? buildDependencyGraph(packageLock) : {
    nodes: [],
    edges: [],
    circularDependencies: [],
    maxDepth: 0,
    totalNodes: 0,
  };
  
  // Detect circular dependencies
  if (graph.circularDependencies.length > 0) {
    for (const cycle of graph.circularDependencies) {
      issues.push({
        type: 'circular-dependency',
        severity: 'medium',
        dependency: cycle[0] || 'unknown',
        description: `Circular dependency detected: ${cycle.join(' → ')}`,
        solution: 'Refactor to break the circular dependency',
      });
    }
  }
  
  // Find unused dependencies
  const usedDeps = findUnused ? await detectUsedDependencies(projectPath, Object.keys(allDeps)) : new Set(Object.keys(allDeps));
  
  // Analyze each dependency
  const dependencies: DependencyInfo[] = [];
  const devDependencies: DependencyInfo[] = [];
  
  const analyze = async (name: string, range: string, type: 'dependency' | 'devDependency'): Promise<DependencyInfo> => {
    const locked = packageLock?.packages?.[`node_modules/${name}`];
    const vulnerable = audit?.find(entry => entry.name === name);
    const latest = outdated?.[name]?.latest;
    const currentVersion: string = locked?.version ?? range;
    const majorsBehind = latest ? major(latest) - major(currentVersion) : 0;
    return {
      name,
      currentVersion,
      latestVersion: latest,
      type,
      size: analyzeBundleSize
        ? (await directorySize(join(projectPath, 'node_modules', name), ['node_modules'])) ?? undefined
        : undefined,
      license: checkLicenses ? await getPackageLicense(projectPath, name, locked) : undefined,
      isUsed: usedDeps.has(name),
      directDependents: [],
      transitiveCount: Object.keys(locked?.dependencies ?? {}).length,
      vulnerabilities: vulnerable?.titles.map((title, i) => ({
        severity: vulnerable.severity,
        title,
        description: vulnerable.urls[i] ?? title,
        fixedIn: typeof vulnerable.fix === 'string' ? vulnerable.fix : undefined,
      })) ?? [],
      updateAvailable: outdated ? latest !== undefined && latest !== currentVersion : undefined,
      majorVersionBehind: majorsBehind > 0 ? majorsBehind : undefined,
    };
  };

  dependencies.push(...await Promise.all(
    Object.entries(pkg.dependencies).map(([name, range]) => analyze(name, range, 'dependency'))
  ));
  devDependencies.push(...await Promise.all(
    Object.entries(pkg.devDependencies).map(([name, range]) => analyze(name, range, 'devDependency'))
  ));

  // Dev dependencies are often command line tools that are never imported,
  // so only production dependencies are reported as unused
  const unused = dependencies.filter(d => !d.isUsed);
  for (const { name } of unused) {
    issues.push({
      type: 'unused-dependency',
      severity: 'low',
      dependency: name,
      description: `${name} is not imported anywhere in the codebase`,
      solution: `Check that nothing else needs it, then remove it with: npm uninstall ${name}`,
    });
  }

  for (const entry of audit ?? []) {
    issues.push({
      type: 'security-vulnerability',
      severity: entry.severity,
      dependency: entry.name,
      description: [...entry.titles, ...entry.urls].join('; '),
      solution: typeof entry.fix === 'string'
        ? `Install ${entry.fix} (may be a breaking change)`
        : entry.fix ? 'Run: npm audit fix' : 'No fix available',
    });
  }

  for (const dep of [...dependencies, ...devDependencies]) {
    if (dep.majorVersionBehind) {
      issues.push({
        type: 'outdated-major',
        severity: 'low',
        dependency: dep.name,
        description: `${dep.name} ${dep.currentVersion} is ${dep.majorVersionBehind} major version(s) behind ${dep.latestVersion}`,
        solution: `Review the changelog, then run: npm install ${dep.name}@${dep.latestVersion}`,
      });
    }
  }

  // Statistics
  const statistics: DependencyStatistics = {
    totalDependencies: dependencies.length + devDependencies.length,
    directDependencies: dependencies.length + devDependencies.length,
    transitiveDependencies: Math.max(0, graph.totalNodes - dependencies.length - devDependencies.length),
    unusedCount: findUnused ? unused.length : 0,
    outdatedCount: [...dependencies, ...devDependencies].filter(d => d.updateAvailable).length,
    vulnerableCount: issues.filter(i => i.type === 'security-vulnerability').length,
    totalBundleSize: [...dependencies, ...devDependencies].reduce((sum, d) => sum + (d.size || 0), 0),
    licenseBreakdown: {},
  };
  
  // License breakdown
  for (const dep of [...dependencies, ...devDependencies]) {
    if (dep.license) {
      statistics.licenseBreakdown[dep.license] = (statistics.licenseBreakdown[dep.license] || 0) + 1;
    }
  }
  
  if (graph.nodes.length > MAX_GRAPH_ITEMS || graph.edges.length > MAX_GRAPH_ITEMS) {
    warnings.push(`Only the first ${MAX_GRAPH_ITEMS} graph nodes and edges are included`);
  }

  // Generate recommendations
  if (statistics.unusedCount > 0) {
    recommendations.push({
      priority: 7,
      category: 'maintenance',
      action: `Remove ${statistics.unusedCount} unused dependencies`,
      reason: 'Reduces bundle size and attack surface',
      estimatedImpact: 'Smaller bundle, faster installs',
    });
  }
  
  if (statistics.vulnerableCount > 0) {
    recommendations.push({
      priority: 10,
      category: 'security',
      action: `Update ${statistics.vulnerableCount} vulnerable packages`,
      reason: 'npm audit reports known vulnerabilities',
      estimatedImpact: 'Eliminates known attack vectors',
    });
  }
  
  if (graph.circularDependencies.length > 0) {
    recommendations.push({
      priority: 6,
      category: 'maintenance',
      action: `Resolve ${graph.circularDependencies.length} circular dependencies`,
      reason: 'Can cause bundle issues and memory leaks',
      estimatedImpact: 'Improved build reliability',
    });
  }

  const executionTimeMs = timer.elapsed();
  logger.info({ 
    totalDeps: statistics.totalDependencies,
    unused: statistics.unusedCount,
    vulnerabilities: statistics.vulnerableCount,
    executionTimeMs 
  }, 'Dependency analysis completed');

  return {
    projectPath,
    dependencies,
    devDependencies,
    graph: {
      ...graph,
      // Large projects have thousands of edges, too many to be useful here
      nodes: graph.nodes.slice(0, MAX_GRAPH_ITEMS),
      edges: graph.edges.slice(0, MAX_GRAPH_ITEMS),
    },
    issues,
    recommendations: recommendations.sort((a, b) => b.priority - a.priority),
    statistics,
    executionTimeMs,
    warnings,
  };
}

/** Most graph nodes and edges to return */
const MAX_GRAPH_ITEMS = 200;

/** Major version number, or 0 when there is none */
function major(version: string): number {
  return parseInt(version.match(/\d+/)?.[0] ?? '0', 10);
}

// ============================================================================
// Export
// ============================================================================

export default analyzeDependencies;
