#!/usr/bin/env node
/**
 * Atlas MCP Server - Model Context Protocol Implementation
 * 
 * This server exposes Atlas tools via the MCP protocol for IDE integration.
 * Compatible with: Cursor, GitHub Copilot, Claude Desktop, Windsurf, etc.
 * 
 * Architecture:
 * - Tool definitions are separated from handlers for maintainability
 * - Lazy loading of tool handlers to improve startup time
 * - Provider caching with TTL to reduce redundant API calls
 * - Unified error handling with detailed error codes
 * 
 * Usage:
 *   npx atlas-mcp-server
 *   # or
 *   npm run start:mcp
 * 
 * Environment Variables:
 *   LLM_PROVIDER=auto|ollama|openai|anthropic
 *   OLLAMA_BASE_URL=http://localhost:11434
 *   OLLAMA_MODEL=auto (or specific model name)
 *   OPENAI_API_KEY=sk-...
 *   ANTHROPIC_API_KEY=sk-ant-...
 * 
 * @module mcp
 * @author Nishant Unavane
 * @version 1.0.18
 */

import './env.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import { logger, createTimer, safeStringify, LRUCache, VERSION } from './utils.js';
import { selectTools } from './tool-definitions.js';
import { getActiveProvider, checkProviders, isNoLLMMode, setMcpServerInstance } from './providers/index.js';

// ============================================================================
// Provider Caching with LRU Cache Pattern
// ============================================================================

/** Provider cache TTL in milliseconds */
const PROVIDER_CACHE_TTL_MS = 60000;

/** Cached provider with timestamp */
interface CachedProviderEntry {
  provider: Awaited<ReturnType<typeof getActiveProvider>>;
  cachedAt: number;
}

/** Singleton provider cache */
let providerCache: CachedProviderEntry | null = null;

/**
 * Get cached provider with TTL-based invalidation
 * Reduces redundant provider checks during high-frequency tool calls
 */
async function getCachedProvider(): Promise<Awaited<ReturnType<typeof getActiveProvider>>> {
  const now = Date.now();
  
  // Return cached if still valid
  if (providerCache && (now - providerCache.cachedAt) < PROVIDER_CACHE_TTL_MS) {
    return providerCache.provider;
  }
  
  // Refresh cache
  const provider = await getActiveProvider();
  providerCache = { provider, cachedAt: now };
  return provider;
}

/**
 * Invalidate provider cache (useful after configuration changes)
 */
export function invalidateProviderCache(): void {
  providerCache = null;
}
import { analyzeIntent } from './tools/intent.js';
import { buildContext, analyzeProject } from './tools/context.js';
import { getFileHistory, getGitContext } from './tools/git.js';
import { decomposeTask } from './tools/decompose.js';
import { generateVariants } from './tools/variants.js';
import { critiqueVariants } from './tools/critique.js';
import { optimizeVariant } from './tools/optimize.js';
import { executePipeline } from './pipeline.js';
import { scanSecurity } from './tools/security.js';
import { generateTests } from './tools/testgen.js';
import { generateDocumentation } from './tools/docs.js';
import { explainCode } from './tools/explain.js';
import { analyzeError } from './tools/debug.js';
import { processThought, startSession } from './tools/think.js';
import { designUI, generateComponentFromDesign } from './tools/ui-ux-designer.js';
import { analyzePerformance } from './tools/frontend-performance-doctor.js';
import { analyzeCSS } from './tools/css-architecture-wizard.js';
import { generateAnimation, getAnimationPresets } from './tools/animation-studio.js';
import { generateAPIIntegration } from './tools/api-integration-helper.js';
import type { PipelineContext, SolutionVariant, Critique, CodeSnippet } from './types.js';

// Next-gen revolutionary tools
import performSurgery from './tools/codebase-surgeon.js';
import predictBugs from './tools/bug-oracle.js';
import whisperCode from './tools/code-whisperer.js';
import quantifyTechDebt from './tools/tech-debt-quantifier.js';
import searchCode from './tools/semantic-search.js';
import resolveMergeConflicts from './tools/smart-merge-resolver.js';

// AI Enhancement tools (dream tools)
import { handleMemoryBank } from './tools/memory-bank.js';
import { handleSelfValidator } from './tools/self-validator.js';
import { handleContextPrioritizer } from './tools/context-prioritizer.js';
import { handleErrorPredictor } from './tools/error-predictor.js';
import { handlePatternLearner } from './tools/pattern-learner.js';
import { handleExecutionSandbox } from './tools/execution-sandbox.js';
import { handleConfidenceScorer } from './tools/confidence-scorer.js';

// ============================================================================
// Helper Functions for MCP Tool Adapters
// ============================================================================

/** Longest part of a requested file to return */
const MAX_FILE_LINES = 400;

/**
 * Build a minimal PipelineContext from MCP tool inputs
 */
async function buildMinimalContext(
  query: string,
  repoPath?: string,
  additionalContext?: string
): Promise<PipelineContext> {
  // Analyze intent from the query
  const intent = await analyzeIntent(query);
  
  // Get project info if path provided
  let projectInfo = undefined;
  let codeSnippets: CodeSnippet[] = [];
  
  if (repoPath) {
    try {
      projectInfo = await analyzeProject(repoPath);
    } catch {
      // Project analysis failed, continue without it
    }
  }
  
  // Add additional context as a code snippet if provided
  if (additionalContext) {
    codeSnippets.push({
      content: additionalContext,
      filePath: 'context',
      language: 'text',
      lineRange: { start: 1, end: 1 },
      relevance: 1.0,
    });
  }
  
  return {
    intent,
    codeSnippets,
    projectInfo,
    gitContext: undefined,
  };
}

/**
 * Read files the caller asked for. Files outside the project are refused.
 */
async function readProjectFiles(projectPath: string, files: string[]): Promise<CodeSnippet[]> {
  const root = path.resolve(projectPath);
  return Promise.all(files.map(async file => {
    const absolute = path.resolve(root, file);
    const relative = path.relative(root, absolute);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new McpError(ErrorCode.InvalidParams, `Not a file in the project: ${file}`);
    }
    const lines = (await readFile(absolute, 'utf-8')).split('\n');
    const shown = lines.slice(0, MAX_FILE_LINES);
    return {
      content: shown.join('\n') + (lines.length > shown.length ? `\n[${lines.length - shown.length} more lines]` : ''),
      filePath: relative,
      language: path.extname(relative).slice(1) || 'text',
      lineRange: { start: 1, end: shown.length },
      relevance: 1.0,
    };
  }));
}

/**
 * Create a SolutionVariant from user-provided code
 */
function createVariantFromCode(code: string, language?: string, focus?: string[]): SolutionVariant {
  return {
    id: 'user-input',
    label: 'A',
    content: code,
    approach: language ? `User-provided ${language} code` : 'User-provided code',
    tradeoffs: {
      pros: ['Direct user input'],
      cons: ['May need optimization'],
    },
    useCase: focus?.length ? `Pay most attention to: ${focus.join(', ')}` : 'User-provided code for analysis',
  };
}

/**
 * Create a Critique structure from user feedback
 */
function createCritiqueFromFeedback(variantId: string, feedback?: string): Critique {
  return {
    variantId,
    qualityScore: 50,
    assessment: {
      correctness: 50,
      performance: 50,
      maintainability: 50,
      security: 50,
      bestPractices: 50,
    },
    issues: feedback 
      ? [{ 
        severity: 'major' as const, 
          category: 'correctness' as const, 
          description: feedback,
        }] 
      : [],
    suggestions: feedback ? [feedback] : [],
    isViable: true,
  };
}

// ============================================================================
// Tool Handlers
// ============================================================================

async function handleTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const timer = createTimer();
  logger.info({ tool: name, args }, 'MCP tool invoked');

  // Tools check for no-model mode synchronously, so detection must be finished.
  // A failure here is reported by the tools that need the provider.
  await getActiveProvider().catch(() => undefined);

  try {
    switch (name) {
      case 'atlas_intent': {
        const message = z.string().parse(args['message']);
        // analyzeIntent takes just the query string
        const result = await analyzeIntent(message);
        return result;
      }

      case 'atlas_context': {
        const projectPath = z.string().parse(args['projectPath']);
        const query = args['query'] as string | undefined;
        // First analyze intent, then build context
        const intent = await analyzeIntent(query ?? 'analyze project context');
        const gitContext = await getGitContext(projectPath);
        const result = await buildContext(intent, projectPath, gitContext ?? undefined);
        const files = await readProjectFiles(projectPath, z.array(z.string()).optional().parse(args['filePaths']) ?? []);
        return { ...result, codeSnippets: [...files, ...result.codeSnippets] };
      }

      case 'atlas_git': {
        const repoPath = z.string().parse(args['repoPath']);
        const maxCommits = (args['maxCommits'] as number) ?? 50;
        // getGitContext takes repoPath and commitLimit number
        const result = await getGitContext(repoPath, maxCommits);
        const filePath = z.string().optional().parse(args['filePath']);
        if (!result) throw new McpError(ErrorCode.InvalidParams, `Not a git repository: ${repoPath}`);
        return filePath ? { ...result, fileHistory: await getFileHistory(repoPath, filePath, maxCommits) } : result;
      }

      case 'atlas_decompose': {
        const task = z.string().parse(args['task']);
        const contextStr = args['context'] as string | undefined;
        // Build minimal context for decomposeTask
        const context = await buildMinimalContext(task, undefined, contextStr);
        const result = await decomposeTask(context);
        return result;
      }

      case 'atlas_variants': {
        const task = z.string().parse(args['task']);
        const contextStr = args['context'] as string | undefined;
        const numVariants = (args['numVariants'] as number) ?? 3;
        const language = args['language'] as string | undefined;
        // Build context and decomposition for generateVariants
        const context = await buildMinimalContext(
          task, undefined, [language && `Programming language: ${language}`, contextStr].filter(Boolean).join('\n') || undefined);
        const decomposition = await decomposeTask(context);
        const result = await generateVariants(context, decomposition, numVariants);
        return result;
      }

      case 'atlas_critique': {
        const code = z.string().parse(args['code']);
        const language = args['language'] as string | undefined;
        // Build a proper SolutionVariant structure for critiqueVariants
        const variants: SolutionVariant[] = [createVariantFromCode(code, language, z.array(z.string()).optional().parse(args['focus']))];
        const result = await critiqueVariants(variants);
        return result;
      }

      case 'atlas_optimize': {
        const code = z.string().parse(args['code']);
        const critiqueStr = args['critique'] as string | undefined;
        const language = args['language'] as string | undefined;
        // Build proper structures for optimizeVariant
        const variant = createVariantFromCode(code, language);
        const critique = createCritiqueFromFeedback(variant.id, critiqueStr);
        if (args['preserveApi'] !== false) {
          critique.suggestions = [...critique.suggestions, 'Keep function names, parameters and exports unchanged'];
        }
        const result = await optimizeVariant(variant, critique);
        return result;
      }

      case 'atlas_pipeline': {
        const message = z.string().parse(args['message']);
        const projectPath = z.string().parse(args['projectPath']);
        // executePipeline takes a PipelineRequest with repoPath (not projectPath)
        const result = await executePipeline({
          query: message,
          repoPath: projectPath,
        });
        return result;
      }

      case 'atlas_security': {
        const code = z.string().parse(args['code']);
        const language = args['language'] as string | undefined;
        const context = args['context'] as string | undefined;
        const result = await scanSecurity(code, language, context);
        return result;
      }

      case 'atlas_test': {
        const code = z.string().parse(args['code']);
        const language = args['language'] as string | undefined;
        const framework = (args['framework'] as 'jest' | 'vitest' | 'pytest' | 'mocha' | 'auto') ?? 'auto';
        const testType = (args['testType'] as 'unit' | 'integration' | 'e2e' | 'snapshot' | 'property') ?? 'unit';
        const result = await generateTests(code, {
          language,
          framework,
          testType,
          functionName: args['functionName'] as string | undefined,
          context: args['context'] as string | undefined,
        });
        return result;
      }

      case 'atlas_docs': {
        const code = z.string().parse(args['code']);
        const language = args['language'] as string | undefined;
        const style = (args['style'] as 'jsdoc' | 'tsdoc' | 'pydoc' | 'godoc' | 'rustdoc' | 'auto') ?? 'auto';
        const includeExamples = (args['includeExamples'] as boolean) ?? true;
        const result = await generateDocumentation(code, {
          language,
          style,
          format: args['format'] as 'markdown' | 'html' | 'json' | 'plain' | undefined,
          includeExamples,
          includeTypes: args['includeTypes'] as boolean | undefined,
          verbose: args['verbose'] as boolean | undefined,
        });
        return result;
      }

      case 'atlas_explain': {
        const code = z.string().parse(args['code']);
        const level = (args['level'] as 'beginner' | 'intermediate' | 'expert') ?? 'intermediate';
        const type = (args['type'] as 'overview' | 'detailed' | 'line-by-line' | 'algorithm') ?? 'overview';
        const language = args['language'] as string | undefined;
        const focusArea = args['focusArea'] as string | undefined;
        const includeComplexity = (args['includeComplexity'] as boolean) ?? true;
        const includePatterns = (args['includePatterns'] as boolean) ?? true;
        const result = await explainCode(code, {
          level,
          type,
          language,
          focusArea,
          includeComplexity,
          includePatterns,
        });
        return result;
      }

      case 'atlas_debug': {
        const error = args['error'] as string | undefined;
        const stackTrace = args['stackTrace'] as string | undefined;
        const code = args['code'] as string | undefined;
        const context = args['context'] as string | undefined;
        const language = args['language'] as string | undefined;
        const framework = args['framework'] as string | undefined;
        
        if (!error && !stackTrace) {
          throw new McpError(ErrorCode.InvalidParams, 'Either error or stackTrace is required');
        }
        
        const result = await analyzeError({
          error,
          stackTrace,
          code,
          context,
          language,
          framework,
        });
        return result;
      }

      case 'atlas_think': {
        const thought = z.string().parse(args['thought']);
        const thoughtNumber = z.number().parse(args['thoughtNumber']);
        const totalThoughts = z.number().parse(args['totalThoughts']);
        const nextThoughtNeeded = z.boolean().parse(args['nextThoughtNeeded']);
        
        // Start session if problemContext is provided
        const problemContext = args['problemContext'] as string | undefined;
        if (problemContext && thoughtNumber === 1) {
          startSession(problemContext);
        }
        
        const result = await processThought({
          thought,
          thoughtNumber,
          totalThoughts,
          nextThoughtNeeded,
          branchFromThought: args['branchFromThought'] as number | undefined,
          branchId: args['branchId'] as string | undefined,
          mergeBranches: args['mergeBranches'] as string[] | undefined,
          thoughtType: args['thoughtType'] as any,
          confidence: args['confidence'] as number | undefined,
          hypothesis: args['hypothesis'] as string | undefined,
          verificationResult: args['verificationResult'] as any,
          isDeadEnd: args['isDeadEnd'] as boolean | undefined,
          keyInsight: args['keyInsight'] as string | undefined,
          problemContext,
        });
        return result;
      }

      case 'atlas_providers': {
        const status = await checkProviders();
        const provider = await getActiveProvider();
        const fallbackMode = isNoLLMMode();
        return {
          ...status,
          currentProvider: provider.type,
          currentModel: provider.model,
          fallbackMode,
          message: fallbackMode
            ? 'No model available. Tools use static analysis only.'
            : provider.type === 'auto'
              ? "Using the MCP client's own model."
              : 'LLM provider active and ready.',
        };
      }

      case 'atlas_refactor': {
        const { default: refactorCode } = await import('./tools/refactor.js');
        const result = await refactorCode({
          code: z.string().parse(args['code']),
          language: z.string().parse(args['language']),
          filePath: args['filePath'] as string | undefined,
          targets: args['targets'] as any[] | undefined,
          maxComplexity: args['maxComplexity'] as number | undefined,
          enforceSOLID: args['enforceSOLID'] as boolean | undefined,
          preserveBehavior: args['preserveBehavior'] as boolean | undefined,
          addTypes: args['addTypes'] as boolean | undefined,
          modernize: args['modernize'] as boolean | undefined,
          projectContext: args['projectContext'] as string | undefined,
          dependencies: args['dependencies'] as string[] | undefined,
        });
        return result;
      }

      case 'atlas_profiler': {
        const { default: profileCode } = await import('./tools/profiler.js');
        const result = await profileCode({
          code: z.string().parse(args['code']),
          language: z.string().parse(args['language']),
          filePath: args['filePath'] as string | undefined,
          analyzeTime: args['analyzeTime'] as boolean | undefined,
          analyzeSpace: args['analyzeSpace'] as boolean | undefined,
          detectLeaks: args['detectLeaks'] as boolean | undefined,
          identifyHotspots: args['identifyHotspots'] as boolean | undefined,
          generateBenchmark: args['generateBenchmark'] as boolean | undefined,
          inputSizes: args['inputSizes'] as number[] | undefined,
          expectedInputSize: args['expectedInputSize'] as any,
          constraints: args['constraints'] as string[] | undefined,
        });
        return result;
      }

      case 'atlas_dependencies': {
        const { default: analyzeDependencies } = await import('./tools/dependencies.js');
        const result = await analyzeDependencies({
          projectPath: z.string().parse(args['projectPath']),
          checkSecurity: args['checkSecurity'] as boolean | undefined,
          checkLicenses: args['checkLicenses'] as boolean | undefined,
          findUnused: args['findUnused'] as boolean | undefined,
          analyzeBundleSize: args['analyzeBundleSize'] as boolean | undefined,
          suggestUpgrades: args['suggestUpgrades'] as boolean | undefined,
        });
        return result;
      }

      case 'atlas_review': {
        const { default: reviewCode } = await import('./tools/review.js');
        const result = await reviewCode({
          code: z.string().parse(args['code']),
          language: z.string().parse(args['language']),
          filePath: args['filePath'] as string | undefined,
          checkQuality: args['checkQuality'] as boolean | undefined,
          checkSecurity: args['checkSecurity'] as boolean | undefined,
          checkPerformance: args['checkPerformance'] as boolean | undefined,
          checkArchitecture: args['checkArchitecture'] as boolean | undefined,
          checkTests: args['checkTests'] as boolean | undefined,
          checkDocumentation: args['checkDocumentation'] as boolean | undefined,
          framework: args['framework'] as string | undefined,
          teamStandards: args['teamStandards'] as string | undefined,
          pullRequestContext: args['pullRequestContext'] as string | undefined,
          changedFiles: args['changedFiles'] as string[] | undefined,
        });
        return result;
      }

      case 'atlas_dashboard': {
        const { default: generateDashboard } = await import('./tools/dashboard.js');
        const result = await generateDashboard({
          projectPath: z.string().parse(args['projectPath']),
          outputPath: args['outputPath'] as string | undefined,
          includeComplexity: args['includeComplexity'] as boolean | undefined,
          includeCoverage: args['includeCoverage'] as boolean | undefined,
          includeDependencies: args['includeDependencies'] as boolean | undefined,
          includeSecurity: args['includeSecurity'] as boolean | undefined,
          includePerformance: args['includePerformance'] as boolean | undefined,
          includeGitStats: args['includeGitStats'] as boolean | undefined,
          title: args['title'] as string | undefined,
          theme: args['theme'] as any,
          refreshInterval: args['refreshInterval'] as number | undefined,
        });
        return result;
      }

      case 'atlas_ui_ux_designer': {
        const result = await designUI({
          requirements: z.string().parse(args['requirements']),
          componentType: args['componentType'] as any,
          framework: args['framework'] as any,
          colorScheme: args['colorScheme'] as any,
          inspiration: args['inspiration'] as string[] | undefined,
          targetAudience: args['targetAudience'] as string | undefined,
          constraints: args['constraints'] as string[] | undefined,
        });
        return result;
      }

      case 'atlas_performance_doctor': {
        const result = await analyzePerformance({
          code: z.string().parse(args['code']),
          framework: z.enum(['react', 'vue', 'angular', 'svelte', 'next', 'nuxt']).parse(args['framework']),
          analysisType: args['analysisType'] as any,
          includeFixedCode: args['includeFixedCode'] as boolean | undefined,
        });
        return result;
      }

      case 'atlas_css_wizard': {
        const result = await analyzeCSS({
          css: z.string().parse(args['css']),
          html: args['html'] as string | undefined,
          targetMethodology: args['targetMethodology'] as any,
          generateTokens: args['generateTokens'] as boolean | undefined,
          framework: args['framework'] as any,
        });
        return result;
      }

      case 'atlas_animation_studio': {
        const result = await generateAnimation({
          type: z.enum(['entrance', 'exit', 'hover', 'loading', 'scroll', 'gesture', 'transition', 'micro-interaction']).parse(args['type']),
          element: z.string().parse(args['element']),
          style: args['style'] as any,
          duration: args['duration'] as number | undefined,
          library: z.enum(['css', 'framer-motion', 'gsap', 'react-spring', 'anime-js']).parse(args['library']),
          framework: args['framework'] as any,
          includeReducedMotion: args['includeReducedMotion'] as boolean | undefined,
        });
        return result;
      }

      case 'atlas_api_helper': {
        const result = await generateAPIIntegration({
          endpoints: z.array(z.object({
            method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
            path: z.string(),
            description: z.string().optional(),
            requestBody: z.record(z.string(), z.any()).optional(),
            responseBody: z.record(z.string(), z.any()),
          })).parse(args['endpoints']),
          baseUrl: z.string().parse(args['baseUrl']),
          library: z.enum(['react-query', 'swr', 'axios', 'fetch', 'tanstack-query']).parse(args['library']),
          generateTypes: args['generateTypes'] as boolean | undefined,
          generateMocks: args['generateMocks'] as boolean | undefined,
          generateZodSchemas: args['generateZodSchemas'] as boolean | undefined,
          authType: args['authType'] as any,
          framework: args['framework'] as any,
        });
        return result;
      }

      // ========================================================================
      // Project-wide tools
      // ========================================================================

      case 'atlas_codebase_surgeon': {
        const result = await performSurgery({
          projectPath: z.string().parse(args['projectPath']),
          operation: args['operation'] as any,
        });
        return result;
      }

      case 'atlas_bug_oracle': {
        const result = await predictBugs({
          projectPath: z.string().parse(args['projectPath']),
          targetFiles: args['targetFiles'] as string[] | undefined,
          analysisDepth: args['analysisDepth'] as any,
          includeGitHistory: args['includeGitHistory'] as boolean | undefined,
          customPatterns: args['customPatterns'] as any,
        });
        return result;
      }

      case 'atlas_code_whisperer': {
        const result = await whisperCode({
          projectPath: z.string().parse(args['projectPath']),
          currentFile: z.string().parse(args['currentFile']),
          prefix: z.string().parse(args['prefix']),
          suffix: args['suffix'] as string | undefined,
          intent: args['intent'] as string | undefined,
          mode: z.enum(['complete', 'generate', 'transform', 'explain', 'fix']).parse(args['mode']),
          context: args['context'] as any,
          options: args['options'] as any,
        });
        return result;
      }

      case 'atlas_tech_debt_quantifier': {
        const result = await quantifyTechDebt({
          projectPath: z.string().parse(args['projectPath']),
          teamSize: args['teamSize'] as number | undefined,
          hourlyRate: args['hourlyRate'] as number | undefined,
          targetFiles: args['targetFiles'] as string[] | undefined,
          includeProjections: args['includeProjections'] as boolean | undefined,
        });
        return result;
      }

      case 'atlas_semantic_search': {
        const result = await searchCode({
          projectPath: z.string().parse(args['projectPath']),
          query: z.string().parse(args['query']),
          queryType: args['queryType'] as any,
          filters: args['filters'] as any,
          maxResults: args['maxResults'] as number | undefined,
        });
        return result;
      }

      case 'atlas_smart_merge': {
        const result = await resolveMergeConflicts({
          projectPath: z.string().parse(args['projectPath']),
          conflictedFiles: args['conflictedFiles'] as string[] | undefined,
          autoResolve: args['autoResolve'] as boolean | undefined,
          confidenceThreshold: args['confidenceThreshold'] as number | undefined,
        });
        return result;
      }

      // AI Enhancement Tools
      case 'atlas_memory_bank': {
        const result = await handleMemoryBank(args);
        return result;
      }

      case 'atlas_self_validator': {
        const result = await handleSelfValidator(args);
        return result;
      }

      case 'atlas_context_prioritizer': {
        const result = await handleContextPrioritizer(args);
        return result;
      }

      case 'atlas_error_predictor': {
        const result = await handleErrorPredictor(args);
        return result;
      }

      case 'atlas_pattern_learner': {
        const result = await handlePatternLearner(args);
        return result;
      }

      case 'atlas_execution_sandbox': {
        const result = await handleExecutionSandbox(args);
        return result;
      }

      case 'atlas_confidence_scorer': {
        const result = await handleConfidenceScorer(args);
        return result;
      }

      default:
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }
  } finally {
    logger.info({ tool: name, durationMs: timer.elapsed() }, 'MCP tool completed');
  }
}

// ============================================================================
// MCP Server Setup
// ============================================================================

async function main(): Promise<void> {
  const server = new Server(
    {
      name: 'atlas-mcp-server',
      version: VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  // Register the server instance for Sampling capabilities
  setMcpServerInstance(server);

  const { tools, unknown } = selectTools(process.env['ATLAS_TOOLS']);
  if (unknown.length > 0) {
    console.error(`ATLAS_TOOLS: unknown tools ignored: ${unknown.join(', ')}`);
  }

  // List available tools
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools };
  });

  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    if (!tools.some(tool => tool.name === name)) {
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }

    try {
      const result = await handleTool(name, (args ?? {}) as Record<string, unknown>);
      return {
        content: [
          {
            type: 'text' as const,
            text: typeof result === 'string' ? result : safeStringify(result),
          },
        ],
      };
    } catch (error) {
      if (error instanceof McpError) throw error;
      
      const message = error instanceof Error ? error.message : 'Unknown error';
      throw new McpError(ErrorCode.InternalError, message);
    }
  });

  // Detect the model once the client is connected, because whether the client
  // offers its own model (sampling) is part of the handshake
  server.oninitialized = () => {
    getActiveProvider().then(
      provider => logger.info({ provider: provider.type, model: provider.model }, 'LLM provider initialized'),
      error => logger.warn({ error }, 'Configured LLM provider is not available')
    );
  };

  // Start the server with stdio transport
  const transport = new StdioServerTransport();
  await server.connect(transport);

  logger.info('Atlas MCP Server started (stdio transport)');
}

main().catch((error) => {
  logger.error({ error }, 'Failed to start Atlas MCP Server');
  process.exit(1);
});