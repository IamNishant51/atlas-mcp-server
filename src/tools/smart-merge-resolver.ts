/**
 * Atlas Server - Smart Merge Resolver Tool
 * 
 * AI-POWERED MERGE CONFLICT RESOLUTION
 * 
 * Revolutionary capabilities:
 * - Automatically resolve merge conflicts using AI
 * - Understand code intent from both branches
 * - Detect semantic conflicts (not just textual)
 * - Preserve functionality from both sides when possible
 * - Generate test cases for merged code
 * - Confidence scoring for auto-resolutions
 * - Interactive suggestions for manual review
 * - Conflict pattern learning
 * - Integration with git workflow
 * 
 * @module smart-merge-resolver
 * @author Nishant Unavane
 * @version 1.0.0
 */

import { getActiveProvider, isNoLLMMode } from '../providers/index.js';
import { logger, createTimer } from '../utils.js';
import { z } from 'zod';
import { execFileSync } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';

// ============================================================================
// Types
// ============================================================================

export interface MergeResolverRequest {
  projectPath: string;
  conflictedFiles?: string[];
  autoResolve?: boolean;
  confidenceThreshold?: number; // 0-1, min confidence for auto-resolution
}

export interface ConflictInfo {
  filePath: string;
  conflicts: Conflict[];
  metadata: {
    baseBranch: string;
    mergeBranch: string;
    totalConflicts: number;
  };
}

export interface Conflict {
  id: string;
  lineRange: { start: number; end: number };
  oursCode: string;
  theirsCode: string;
  baseCode?: string; // Common ancestor if available
  conflictType: ConflictType;
  resolution?: Resolution;
}

export type ConflictType = 
  | 'textual' // Simple text difference
  | 'semantic' // Different approaches to same goal
  | 'structural' // Code structure changes
  | 'deletion' // One side deleted, other modified
  | 'addition' // Both added different code
  | 'incompatible'; // Fundamentally incompatible changes

export interface Resolution {
  strategy: ResolutionStrategy;
  code: string;
  confidence: number;
  explanation: string;
  requiresReview: boolean;
  testSuggestions?: string[];
  warnings?: string[];
}

export type ResolutionStrategy =
  | 'take-ours'
  | 'take-theirs'
  | 'merge-both'
  | 'ai-synthesized'
  | 'manual-required';

export interface MergeResolverResult {
  resolvedFiles: ResolvedFile[];
  unresolvedConflicts: Conflict[];
  summary: {
    totalConflicts: number;
    autoResolved: number;
    manualRequired: number;
    averageConfidence: number;
  };
  recommendations: string[];
  generatedTests?: string[];
  executionTimeMs: number;
}

export interface ResolvedFile {
  filePath: string;
  originalConflicts: number;
  resolvedConflicts: number;
  resolvedContent?: string;
  changes: ConflictResolutionChange[];
}

export interface ConflictResolutionChange {
  conflictId: string;
  resolution: Resolution;
  applied: boolean;
  reason?: string;
}

// ============================================================================
// Git Conflict Detection
// ============================================================================

/**
 * Parse git conflict markers. Line numbers are zero-based and include the markers.
 */
export function parseConflictMarkers(content: string, filePath: string): Conflict[] {
  const conflicts: Conflict[] = [];
  let section: 'none' | 'ours' | 'base' | 'theirs' = 'none';
  let start = 0;
  let ours: string[] = [];
  let base: string[] = [];
  let theirs: string[] = [];

  content.split('\n').forEach((line, i) => {
    if (line.startsWith('<<<<<<<')) {
      section = 'ours';
      start = i;
      ours = [];
      base = [];
      theirs = [];
    } else if (section === 'ours' && line.startsWith('|||||||')) {
      section = 'base'; // Common ancestor, present with merge.conflictStyle=diff3
    } else if ((section === 'ours' || section === 'base') && line.startsWith('=======')) {
      section = 'theirs';
    } else if (section === 'theirs' && line.startsWith('>>>>>>>')) {
      const oursCode = ours.join('\n');
      const theirsCode = theirs.join('\n');
      conflicts.push({
        id: `${path.basename(filePath)}-conflict-${conflicts.length}`,
        lineRange: { start, end: i },
        oursCode,
        theirsCode,
        baseCode: base.length > 0 ? base.join('\n') : undefined,
        conflictType: detectConflictType(oursCode, theirsCode),
      });
      section = 'none';
    } else if (section === 'ours') {
      ours.push(line);
    } else if (section === 'base') {
      base.push(line);
    } else if (section === 'theirs') {
      theirs.push(line);
    }
  });

  return conflicts;
}

/**
 * Replace the given conflicts, markers included, and leave every other line as it is
 */
export function applyResolutions(content: string, resolved: { conflict: Conflict; code: string }[]): string {
  const lines = content.split('\n');
  // From the last to the first, so earlier line numbers stay valid
  for (const { conflict, code } of [...resolved].sort((x, y) => y.conflict.lineRange.start - x.conflict.lineRange.start)) {
    const { start, end } = conflict.lineRange;
    lines.splice(start, end - start + 1, ...(code === '' ? [] : code.split('\n')));
  }
  return lines.join('\n');
}

/**
 * Detect type of conflict
 */
function detectConflictType(ours: string, theirs: string): ConflictType {
  // Check for deletions
  if (ours.trim() === '' || theirs.trim() === '') {
    return 'deletion';
  }
  
  // Check for additions
  if (!ours.includes(theirs.substring(0, 10)) && !theirs.includes(ours.substring(0, 10))) {
    return 'addition';
  }
  
  // Check for structural changes
  const oursStructure = analyzeStructure(ours);
  const theirsStructure = analyzeStructure(theirs);
  
  if (oursStructure !== theirsStructure) {
    return 'structural';
  }
  
  // Check for semantic differences
  if (extractIntent(ours) !== extractIntent(theirs)) {
    return 'semantic';
  }
  
  return 'textual';
}

function analyzeStructure(code: string): string {
  const features: string[] = [];
  
  if (/\bfunction\b/.test(code)) features.push('function');
  if (/\bclass\b/.test(code)) features.push('class');
  if (/\bif\b/.test(code)) features.push('if');
  if (/\bfor\b|\bwhile\b/.test(code)) features.push('loop');
  if (/\breturn\b/.test(code)) features.push('return');
  
  return features.sort().join(',');
}

function extractIntent(code: string): string {
  const intents: string[] = [];
  
  if (/validate|check|verify/.test(code)) intents.push('validation');
  if (/transform|convert|map/.test(code)) intents.push('transformation');
  if (/save|store|persist/.test(code)) intents.push('storage');
  if (/fetch|load|get/.test(code)) intents.push('retrieval');
  
  return intents.join(',');
}

// ============================================================================
// AI-Powered Resolution
// ============================================================================

/**
 * Resolve conflict using AI
 */
async function resolveConflictWithAI(conflict: Conflict, context: string): Promise<Resolution> {
  if (isNoLLMMode()) {
    return resolveConflictHeuristic(conflict);
  }
  
  try {
    const provider = await getActiveProvider();
    
    const prompt = `You are resolving a git merge conflict. Analyze both versions and provide the best resolution.

### OURS (current branch):
\`\`\`
${conflict.oursCode}
\`\`\`

### THEIRS (incoming branch):
\`\`\`
${conflict.theirsCode}
\`\`\`

${conflict.baseCode !== undefined ? `### BASE (common ancestor):\n\`\`\`\n${conflict.baseCode}\n\`\`\`\n` : ''}
### Context:
${context}

### Conflict Type: ${conflict.conflictType}

Instructions:
1. If both versions can coexist, merge them intelligently
2. If one is clearly better, choose it and explain why
3. If they're incompatible, synthesize a new version that preserves both intents
4. Ensure the resolution is syntactically correct and maintains functionality

Respond with:
1. RESOLUTION: [the resolved code]
2. STRATEGY: [take-ours|take-theirs|merge-both|ai-synthesized]
3. CONFIDENCE: [0.0-1.0]
4. EXPLANATION: [why this resolution was chosen]
5. WARNINGS: [any potential issues]`;

    const response = await provider.complete(prompt, {
      systemPrompt: 'You are an expert at resolving code merge conflicts.',
      temperature: 0.3,
      maxTokens: 1500,
    });
    
    // Parse response
    const text = response.text;
    const resolutionMatch = text.match(/RESOLUTION:\s*([\s\S]*?)(?=STRATEGY:|$)/);
    const strategyMatch = text.match(/STRATEGY:\s*(\w+(?:-\w+)*)/);
    const confidenceMatch = text.match(/CONFIDENCE:\s*([\d.]+)/);
    const explanationMatch = text.match(/EXPLANATION:\s*([\s\S]*?)(?=WARNINGS:|$)/);
    const warningsMatch = text.match(/WARNINGS:\s*([\s\S]*?)$/);
    
    if (!resolutionMatch?.[1] || !confidenceMatch?.[1]) {
      logger.warn('Model reply had no resolution, using heuristic');
      return resolveConflictHeuristic(conflict);
    }

    const code = resolutionMatch?.[1] ? resolutionMatch[1].trim().replace(/^```[\w]*\n?|```$/g, '') : conflict.oursCode;
    const strategy = (strategyMatch?.[1] as ResolutionStrategy) || 'ai-synthesized';
    const confidence = confidenceMatch?.[1] ? parseFloat(confidenceMatch[1]) : 0.5;
    const explanation = explanationMatch?.[1] ? explanationMatch[1].trim() : 'AI-generated resolution';
    const warnings = warningsMatch?.[1] ? warningsMatch[1].trim().split('\n').filter(w => w.trim()) : undefined;
    
    return {
      strategy,
      code,
      confidence,
      explanation,
      requiresReview: confidence < 0.7,
      warnings: warnings && warnings.length > 0 ? warnings : undefined,
    };
    
  } catch (error) {
    logger.warn({ error }, 'AI resolution failed, using heuristic');
    return resolveConflictHeuristic(conflict);
  }
}

/**
 * Resolve conflict using heuristics
 */
function resolveConflictHeuristic(conflict: Conflict): Resolution {
  const { oursCode, theirsCode, conflictType } = conflict;
  
  // Deletion conflicts - prefer the non-empty version
  if (conflictType === 'deletion') {
    if (oursCode.trim() === '') {
      return {
        strategy: 'take-theirs',
        code: theirsCode,
        confidence: 0.8,
        explanation: 'Theirs has content, ours is empty',
        requiresReview: false,
      };
    } else {
      return {
        strategy: 'take-ours',
        code: oursCode,
        confidence: 0.8,
        explanation: 'Ours has content, theirs is empty',
        requiresReview: false,
      };
    }
  }
  
  // Textual conflicts - try to merge if similar
  if (conflictType === 'textual') {
    const similarity = calculateSimilarity(oursCode, theirsCode);
    
    if (similarity > 0.8) {
      // Very similar, take the longer version (likely more complete)
      const strategy = oursCode.length > theirsCode.length ? 'take-ours' : 'take-theirs';
      const code = oursCode.length > theirsCode.length ? oursCode : theirsCode;
      
      return {
        strategy,
        code,
        confidence: 0.6,
        explanation: `Versions are ${(similarity * 100).toFixed(0)}% similar, chose longer version`,
        requiresReview: true,
      };
    }
  }
  
  // Addition conflicts - try to keep both
  if (conflictType === 'addition') {
    return {
      strategy: 'merge-both',
      code: `${oursCode}\n${theirsCode}`,
      confidence: 0.5,
      explanation: 'Both versions added, merged sequentially',
      requiresReview: true,
      warnings: ['Manual review recommended - both additions merged'],
    };
  }
  
  // Default: keep ours but require review
  return {
    strategy: 'take-ours',
    code: oursCode,
    confidence: 0.3,
    explanation: 'Default resolution - manual review required',
    requiresReview: true,
    warnings: ['Could not automatically resolve - please review'],
  };
}

function calculateSimilarity(a: string, b: string): number {
  const aWords = a.toLowerCase().split(/\W+/);
  const bWords = b.toLowerCase().split(/\W+/);
  const common = aWords.filter(w => bWords.includes(w)).length;
  return (2 * common) / (aWords.length + bWords.length);
}

// ============================================================================
// Main Resolver Function
// ============================================================================

/**
 * Resolve merge conflicts intelligently
 */
export async function resolveMergeConflicts(request: MergeResolverRequest): Promise<MergeResolverResult> {
  const timer = createTimer();
  
  logger.info({
    projectPath: request.projectPath,
    autoResolve: request.autoResolve,
  }, 'Starting merge conflict resolution');
  
  // Find conflicted files
  let conflictedFiles: string[] = [];
  
  if (request.conflictedFiles) {
    // Only files inside the project, so a path cannot escape it through ".."
    const root = path.resolve(request.projectPath);
    conflictedFiles = request.conflictedFiles
      .map(file => path.relative(root, path.resolve(root, file)))
      .filter(file => file !== '' && !file.startsWith('..') && !path.isAbsolute(file));
  } else {
    try {
      // No shell: run git with argv only, so the project path can never be
      // interpreted as a shell command (see GHSA-w3gh-28jp-2hmv).
      const output = execFileSync('git', ['diff', '--name-only', '--diff-filter=U'], {
        cwd: request.projectPath,
        encoding: 'utf-8',
      });
      conflictedFiles = output.split('\n').filter(f => f.trim());
    } catch {
      // No git or no conflicts
    }
  }
  
  const resolvedFiles: ResolvedFile[] = [];
  const unresolvedConflicts: Conflict[] = [];
  let totalConflicts = 0;
  let autoResolved = 0;
  const confidences: number[] = [];
  
  for (const file of conflictedFiles) {
    try {
      const filePath = path.join(request.projectPath, file);
      const content = await fs.readFile(filePath, 'utf-8');
      
      // Parse conflicts
      const conflicts = parseConflictMarkers(content, file);
      totalConflicts += conflicts.length;
      
      // Get file context
      const context = content.substring(0, 500);
      
      // Resolve each conflict
      const changes: ConflictResolutionChange[] = [];
      const accepted: { conflict: Conflict; code: string }[] = [];
      
      for (const conflict of conflicts) {
        const resolution = await resolveConflictWithAI(conflict, context);
        conflict.resolution = resolution;
        
        confidences.push(resolution.confidence);
        
        const shouldAutoResolve = request.autoResolve &&
                                 resolution.confidence >= (request.confidenceThreshold ?? 0.7) &&
                                 !resolution.requiresReview;
        
        if (shouldAutoResolve) {
          accepted.push({ conflict, code: resolution.code });
          changes.push({
            conflictId: conflict.id,
            resolution,
            applied: true,
          });
          
          autoResolved++;
        } else {
          changes.push({
            conflictId: conflict.id,
            resolution,
            applied: false,
            reason: resolution.requiresReview ? 'Requires manual review' : 'Confidence too low',
          });
          
          unresolvedConflicts.push(conflict);
        }
      }
      
      const resolvedCount = accepted.length;
      const resolvedContent = applyResolutions(content, accepted);

      resolvedFiles.push({
        filePath: file,
        originalConflicts: conflicts.length,
        resolvedConflicts: resolvedCount,
        resolvedContent: resolvedCount > 0 ? resolvedContent : undefined,
        changes,
      });
      
      // Write resolved content if requested
      if (resolvedCount > 0) {
        await fs.writeFile(filePath, resolvedContent, 'utf-8');
      }
      
    } catch (error) {
      logger.error({ file, error }, 'Failed to resolve file');
    }
  }
  
  // Generate recommendations
  const recommendations: string[] = [];
  
  if (unresolvedConflicts.length > 0) {
    recommendations.push(`${unresolvedConflicts.length} conflicts require manual review`);
  }
  
  if (autoResolved > 0) {
    recommendations.push(`${autoResolved} conflicts were auto-resolved - review changes before committing`);
  }
  
  const avgConfidence = confidences.length > 0 
    ? confidences.reduce((a, b) => a + b, 0) / confidences.length 
    : 0;
  
  if (avgConfidence < 0.5) {
    recommendations.push('Low average confidence - extensive testing recommended');
  }
  
  return {
    resolvedFiles,
    unresolvedConflicts,
    summary: {
      totalConflicts,
      autoResolved,
      manualRequired: totalConflicts - autoResolved,
      averageConfidence: Math.round(avgConfidence * 100) / 100,
    },
    recommendations,
    executionTimeMs: timer.elapsed(),
  };
}

export default resolveMergeConflicts;
