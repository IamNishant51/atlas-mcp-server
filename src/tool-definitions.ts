/**
 * What the MCP client's model sees of each tool. It picks tools from these
 * texts alone, so each description says what the tool does, when to use it
 * instead of a similar one, what it changes, and what it returns.
 *
 * Every input listed here must have an effect. test/server.test.ts checks
 * that all of them are described.
 */

type Schema = Record<string, unknown>;

const text = (description: string): Schema => ({ type: 'string', description });
const num = (description: string, limits: Schema = {}): Schema => ({ type: 'number', description, ...limits });
const flag = (description: string, defaultValue: boolean): Schema => ({ type: 'boolean', description, default: defaultValue });
const list = (description: string): Schema => ({ type: 'array', items: { type: 'string' }, description });
const oneOf = (values: string[], description: string, defaultValue?: string): Schema => ({
  type: 'string', enum: values, description, ...(defaultValue ? { default: defaultValue } : {}),
});
const someOf = (values: string[], description: string): Schema => ({
  type: 'array', items: { type: 'string', enum: values }, description,
});
const object = (properties: Record<string, Schema>, required: string[], description?: string): Schema => ({
  type: 'object', properties, required, ...(description ? { description } : {}),
});

const code = (purpose: string) => text(`Source code to ${purpose}. Pass the code itself, not a file path.`);
const language = text('Programming language of the code, such as "typescript" or "python".');
const projectPath = text('Absolute path to the project root.');

/** Hints for the client. Tools change nothing unless they say otherwise. */
interface Effects { writes?: boolean; destructive?: boolean; network?: boolean }

function tool(
  name: string, title: string, description: string,
  properties: Record<string, Schema>, required: string[] = [], effects: Effects = {},
) {
  return {
    name,
    title,
    description,
    inputSchema: { type: 'object' as const, properties, required },
    annotations: {
      title,
      readOnlyHint: !effects.writes,
      ...(effects.writes ? { destructiveHint: effects.destructive ?? false } : {}),
      openWorldHint: effects.network ?? false,
    },
  };
}

export const TOOLS = [
  // Reviewing and debugging
  tool('atlas_review', 'Review code',
    'Reviews a piece of code and grades it on quality, security, performance, architecture and documentation. Returns findings with severity and suggestions. Use this for a general code review or a pull request. For security alone use atlas_security; to find risky files across a project use atlas_bug_oracle.',
    {
      code: code('review'),
      language,
      filePath: text('Path of the file the code comes from, for context. The file is not read.'),
      checkQuality: flag('Check readability and structure.', true),
      checkSecurity: flag('Check for security problems.', true),
      checkPerformance: flag('Check for performance problems.', true),
      checkArchitecture: flag('Check design and coupling.', true),
      checkTests: flag('Check how well the code is tested. Useful when the code includes its tests.', false),
      checkDocumentation: flag('Check comments and documentation.', true),
      framework: text('Framework in use, such as "react" or "express".'),
      teamStandards: text('Team coding rules to check against, as plain text.'),
      pullRequestContext: text('What the pull request is meant to do.'),
      changedFiles: list('Paths of the other files changed in the pull request, for context.'),
    }, ['code', 'language']),

  tool('atlas_security', 'Scan code for vulnerabilities',
    'Scans a piece of code for security vulnerabilities such as injection, XSS, hardcoded secrets and weak cryptography. Returns each finding with severity, CWE ID and a fix, plus a risk score. Use this when security is the question. It checks your own code; for vulnerable npm packages use atlas_dependencies.',
    {
      code: code('scan'),
      language,
      context: text('What the code is for, such as "login handler". Used when a model is available.'),
    }, ['code']),

  tool('atlas_critique', 'Score code',
    'Gives a piece of code a score from 0 to 100 for correctness, performance, maintainability, security and best practices, with a short list of issues. Use this for a quick score, for example to compare two versions. For detailed findings use atlas_review.',
    {
      code: code('score'),
      language,
      focus: someOf(['correctness', 'performance', 'maintainability', 'security', 'readability'], 'Areas to pay most attention to. Used when a model is available.'),
    }, ['code']),

  tool('atlas_debug', 'Explain an error',
    'Explains an error that has already happened. Parses the message or stack trace and returns the likely root cause and suggested fixes. Provide error, stackTrace or both. To look for errors before running code use atlas_error_predictor.',
    {
      error: text('The error message. Required unless stackTrace is given.'),
      stackTrace: text('The full stack trace. Required unless error is given.'),
      code: text('The code that raised the error.'),
      context: text('When the error happens and what was tried.'),
      language,
      framework: text('Framework in use, such as "react" or "express".'),
    }),

  tool('atlas_error_predictor', 'Predict runtime errors',
    'Lists errors a piece of code could raise when it runs, such as null references, race conditions and unhandled edge cases, before they happen. Needs a model; without one it returns an error. To explain an error you already have use atlas_debug.',
    {
      code: code('examine'),
      language,
      context: text('How the code is used, such as expected inputs.'),
      checkFor: someOf(['null-refs', 'type-errors', 'race-conditions', 'edge-cases', 'runtime-errors', 'async-issues'], 'Kinds of error to look for. All of them if omitted.'),
    }, ['code']),

  tool('atlas_profiler', 'Estimate code complexity',
    'Estimates the time and space complexity of a piece of code by reading it, and points out hotspots and possible memory leaks. It does not run the code, so there are no measured timings. Use this for algorithms and backend code. For React, Vue or other UI components use atlas_performance_doctor.',
    {
      code: code('analyze'),
      language,
      filePath: text('Path of the file the code comes from, for context. The file is not read.'),
      analyzeTime: flag('Estimate time complexity.', true),
      analyzeSpace: flag('Estimate space complexity.', true),
      detectLeaks: flag('Look for possible memory leaks.', true),
      identifyHotspots: flag('Point out the slowest parts.', true),
      generateBenchmark: flag('Also return benchmark code you can run yourself.', false),
      inputSizes: { type: 'array', items: { type: 'number' }, description: 'Input sizes to estimate for. Default: 10, 100, 1000 and 10000.' },
      expectedInputSize: oneOf(['small', 'medium', 'large', 'huge'], 'How large real inputs are.', 'medium'),
      constraints: list('Performance requirements, such as "under 100 ms".'),
    }, ['code', 'language']),

  tool('atlas_bug_oracle', 'Rank files by bug risk',
    'Ranks the files of a project by how likely they are to contain bugs, based on complexity, coupling, known bug patterns and how often git shows them changing. Returns a risk score and reasons per file. The scores are heuristics, not measurements. Use this to decide where to review or test first; then use atlas_review on those files.',
    {
      projectPath,
      targetFiles: list('Files to analyze, relative to the project root. All source files if omitted.'),
      includeGitHistory: flag('Use git history in the score.', true),
      customPatterns: {
        type: 'array',
        items: object({
          name: text('Short name for the pattern.'),
          regex: text('JavaScript regular expression that matches the problem.'),
          severity: oneOf(['critical', 'high', 'medium', 'low'], 'How serious a match is.'),
          description: text('What a match means.'),
        }, ['name', 'regex', 'severity', 'description']),
        description: 'Extra patterns to search for, in addition to the built-in ones.',
      },
    }, ['projectPath']),

  tool('atlas_tech_debt_quantifier', 'Estimate technical debt',
    'Lists technical debt in a project, such as long functions, missing types and TODO comments, with estimated hours and cost to fix. Returns the most worthwhile items first, plus totals. The figures are rough estimates. Use this to plan or justify cleanup work; to find likely bugs use atlas_bug_oracle.',
    {
      projectPath,
      targetFiles: list('Files to analyze, relative to the project root. All source files if omitted.'),
      hourlyRate: num('Cost of one developer hour, used for the cost estimates.', { default: 100 }),
      teamSize: num('Number of developers, used to estimate the effect on the team.', { default: 5 }),
      includeProjections: flag('Estimate how the debt grows if nothing is done.', true),
    }, ['projectPath']),

  tool('atlas_self_validator', 'Check a code suggestion',
    'Checks code that you have just written for syntax, logic, security and edge case problems before you show it to the user. Returns the problems found and whether the code is ready. Needs a model; without one it returns an error. To review code the user already has use atlas_review.',
    {
      code: code('check'),
      language,
      context: text('What the code is supposed to do.'),
      checkTypes: someOf(['syntax', 'logic', 'security', 'performance', 'edge-cases', 'best-practices'], 'Checks to run. All of them if omitted.'),
    }, ['code']),

  tool('atlas_confidence_scorer', 'Rate a suggestion',
    'Rates how reliable a suggestion or answer is, from 0 to 100, with reasons. It does not look for individual bugs; use atlas_self_validator for that. Pass test or run results if you have them, because they change the score. Needs a model; without one it returns an error.',
    {
      suggestion: text('The code, fix or answer to rate.'),
      context: text('The problem the suggestion is meant to solve.'),
      language,
      verificationData: object({
        testsPassed: { type: 'boolean', description: 'Whether tests passed with the suggestion applied.' },
        validationScore: num('Score from another check, from 0 to 100.', { minimum: 0, maximum: 100 }),
        executionSuccessful: { type: 'boolean', description: 'Whether the code ran without errors.' },
      }, [], 'Results of checks already done on the suggestion.'),
    }, ['suggestion']),

  // Understanding a project
  tool('atlas_context', 'Summarize a project',
    'Collects an overview of a project: languages, frameworks, dependencies, structure, git state and code related to a question. Use this once at the start of work on an unfamiliar project. To find specific code use atlas_semantic_search; to choose which files to open for a task use atlas_context_prioritizer.',
    {
      projectPath,
      query: text('What you want to know or do. Selects which code is included.'),
      filePaths: list('Files to include in full, relative to the project root. Long files are cut off.'),
    }, ['projectPath']),

  tool('atlas_context_prioritizer', 'Choose files for a task',
    'Ranks the files of a project by how relevant they are to a task, with a reason for each. Returns file paths, not their contents. Use this before starting a change, to decide what to read. To search for particular code use atlas_semantic_search.',
    {
      task: text('The task or problem, in plain language.'),
      projectPath,
      currentFile: text('The file being worked on. It is ranked higher.'),
      maxFiles: num('Maximum number of files to return.', { default: 10 }),
      includeTests: flag('Include test files.', true),
    }, ['task', 'projectPath']),

  tool('atlas_semantic_search', 'Search code by meaning',
    'Searches a project for code that is similar to a description or snippet, and returns matching snippets with file, line range and similarity. Use this when you know what the code does but not its name. For an exact name or string a plain text search is faster and more accurate.',
    {
      projectPath,
      query: text('A description such as "retry a failed request", or a code snippet.'),
      queryType: oneOf(['natural-language', 'code-snippet', 'pattern', 'behavior'], 'What the query is. With natural-language, a model turns the query into sample code first, if one is available.', 'natural-language'),
      filters: object({
        fileTypes: list('File extensions to search, such as ".ts". Common source files if omitted.'),
        directories: list('Directories to search, relative to the project root.'),
        excludeTests: flag('Skip files named .test. or .spec.', false),
        minSimilarity: num('Lowest similarity to return, from 0 to 1.', { default: 0.3, minimum: 0, maximum: 1 }),
      }, [], 'Limits on what is searched.'),
      maxResults: num('Maximum number of results.', { default: 20 }),
    }, ['projectPath', 'query']),

  tool('atlas_git', 'Read git state',
    'Reads the git state of a repository: current branch, recent commits, uncommitted changes and remote URL. With filePath it also returns the commits that changed that file. It only reads; it never commits, switches branches or fetches.',
    {
      repoPath: text('Absolute path to the git repository.'),
      maxCommits: num('Maximum number of commits to return.', { default: 50, minimum: 1, maximum: 1000 }),
      filePath: text('File to get the history of, relative to the repository root.'),
    }, ['repoPath']),

  tool('atlas_explain', 'Explain code',
    'Explains in plain language what a piece of code does, with its complexity and the design patterns it uses. It does not judge the code; for problems and improvements use atlas_review.',
    {
      code: code('explain'),
      level: oneOf(['beginner', 'intermediate', 'expert'], 'Who the explanation is for.', 'intermediate'),
      type: oneOf(['overview', 'detailed', 'line-by-line', 'algorithm'], 'Kind of explanation.', 'overview'),
      language,
      focusArea: text('Part or aspect to concentrate on, such as "error handling".'),
      includeComplexity: flag('Include time and space complexity.', true),
      includePatterns: flag('Include design patterns found.', true),
    }, ['code']),

  tool('atlas_dependencies', 'Audit npm dependencies',
    'Checks the npm dependencies of a project for known vulnerabilities, newer versions, licenses, unused packages, circular dependencies and installed size. Uses the lockfile, npm audit and npm outdated, so it contacts the npm registry. It changes nothing. JavaScript and TypeScript projects only.',
    {
      projectPath,
      checkSecurity: flag('Run npm audit. Needs a package-lock.json.', true),
      suggestUpgrades: flag('Run npm outdated to find newer versions.', true),
      checkLicenses: flag('Report package licenses.', true),
      findUnused: flag('Find packages that no source file imports.', true),
      analyzeBundleSize: flag('Report installed package sizes. Needs node_modules.', true),
    }, ['projectPath'], { network: true }),

  tool('atlas_dashboard', 'Write a project dashboard',
    'Writes one HTML file with charts and figures about a project: complexity, test coverage, dependencies, known vulnerabilities, build size and git activity. Overwrites the file if it exists, and returns its path and the figures. Contacts the npm registry. Use this when the user wants something to look at or share; for dependency details in the chat use atlas_dependencies.',
    {
      projectPath,
      outputPath: text('Path of the HTML file to write. Default: atlas-dashboard.html in the project root.'),
      includeComplexity: flag('Include code complexity.', true),
      includeCoverage: flag('Include test coverage, read from an existing report in coverage/. Tests are not run.', true),
      includeDependencies: flag('Include dependency counts.', true),
      includeSecurity: flag('Include known vulnerabilities from npm audit.', true),
      includePerformance: flag('Include the size of the build output.', true),
      includeGitStats: flag('Include git activity.', true),
      title: text('Title shown on the page.'),
      theme: oneOf(['light', 'dark', 'auto'], 'Color theme. "auto" follows the reader\'s system.'),
      refreshInterval: num('Reload the page every this many seconds. Off if omitted.'),
    }, ['projectPath'], { writes: true, network: true }),

  // Writing and changing code
  tool('atlas_refactor', 'Refactor code',
    'Returns a refactored version of one piece of code, with the changes made and metrics before and after. It does not edit files. Without a model it makes only basic changes. To fix specific review feedback use atlas_optimize; to plan a change across files use atlas_codebase_surgeon.',
    {
      code: code('refactor'),
      language,
      filePath: text('Path of the file the code comes from, for context. The file is not read.'),
      targets: someOf(['complexity', 'duplication', 'naming', 'structure', 'performance', 'solid', 'patterns', 'types', 'async', 'functional', 'deadcode'], 'What to improve. Common refactorings if omitted.'),
      maxComplexity: num('Highest cyclomatic complexity to aim for.', { default: 10, minimum: 1, maximum: 50 }),
      enforceSOLID: flag('Follow SOLID principles strictly.', true),
      preserveBehavior: flag('Keep behavior exactly the same.', true),
      addTypes: flag('Add missing type annotations.', true),
      modernize: flag('Use newer language features.', true),
      projectContext: text('Anything about the project that affects the result, such as conventions.'),
      dependencies: list('Libraries the refactored code may use.'),
    }, ['code', 'language']),

  tool('atlas_optimize', 'Apply feedback to code',
    'Rewrites a piece of code to fix the problems you describe, and lists the changes. Pass review findings in critique. It does not edit files. Without a model it returns the code unchanged with instructions. For general cleanup without specific feedback use atlas_refactor.',
    {
      code: code('improve'),
      critique: text('The problems to fix, such as findings from atlas_review or atlas_critique.'),
      language,
      preserveApi: flag('Keep function names, parameters and exports unchanged.', true),
    }, ['code']),

  tool('atlas_codebase_surgeon', 'Plan a change across files',
    'Plans a change that affects several JavaScript or TypeScript files, and shows which files depend on them. It never edits files: it returns the files and lines to change. Operations: "rename" finds every mention of a symbol, "eliminate-dead-code" finds unused functions and classes, "split-file" proposes how to divide a file, and "apply-design-pattern" rewrites a snippet (needs a model). For one piece of code use atlas_refactor.',
    {
      projectPath,
      operation: object({
        type: oneOf(['rename', 'eliminate-dead-code', 'split-file', 'apply-design-pattern'], 'The change to plan.'),
        currentName: text('For rename: the current name of the symbol. Required for that operation.'),
        newName: text('For rename: the new name. Required for that operation.'),
        filePath: text('For split-file: the file to divide, relative to the project root. Required for that operation.'),
        pattern: text('For apply-design-pattern: the pattern, such as "factory", "strategy" or "observer". Required for that operation.'),
        targetCode: text('For apply-design-pattern: the code to rewrite. Required for that operation.'),
      }, ['type'], 'The change to plan. Which other fields are needed depends on type.'),
    }, ['projectPath', 'operation']),

  tool('atlas_code_whisperer', 'Complete code in place',
    'Suggests code for one position in a file, matching the style and patterns of the project. Returns suggestions; it does not edit the file. Use this to continue or fill in existing code. For several complete solutions to a task use atlas_variants. Without a model the suggestions are simple templates.',
    {
      projectPath,
      currentFile: text('Path of the file being edited.'),
      prefix: text('The code before the cursor.'),
      suffix: text('The code after the cursor.'),
      intent: text('What the code should do, in plain language.'),
      mode: oneOf(['complete', 'generate', 'transform', 'explain', 'fix'], '"complete" continues the code, "generate" writes new code, "transform" rewrites the code before the cursor, "explain" describes it in comments, and "fix" corrects it.'),
      context: object({
        errorMessages: list('Errors the code currently gives. Most useful with mode "fix".'),
      }, [], 'More information about the current state of the code.'),
      options: object({
        creativityLevel: oneOf(['conservative', 'balanced', 'creative'], '"creative" also returns an alternative.', 'balanced'),
        includeExplanation: flag('Explain each suggestion.', false),
      }, [], 'How suggestions are made.'),
    }, ['projectPath', 'currentFile', 'prefix', 'mode']),

  tool('atlas_test', 'Generate tests',
    'Writes tests for a piece of code, including edge cases, for Jest, Vitest, Mocha or Pytest. Returns the test code and suggestions for more coverage. It does not save or run the tests; to run a snippet use atlas_execution_sandbox. Without a model the tests are templates to fill in.',
    {
      code: code('test'),
      language,
      framework: oneOf(['jest', 'vitest', 'mocha', 'pytest', 'auto'], 'Test framework. "auto" chooses from the code.', 'auto'),
      testType: oneOf(['unit', 'integration', 'e2e', 'snapshot', 'property'], 'Kind of test.', 'unit'),
      functionName: text('Function to concentrate on. Used when a model is available.'),
      context: text('How the code is meant to behave. Used when a model is available.'),
    }, ['code']),

  tool('atlas_docs', 'Generate documentation',
    'Adds documentation comments to a piece of code, and returns the commented code with API documentation. It does not edit files. To understand code rather than document it use atlas_explain.',
    {
      code: code('document'),
      language,
      style: oneOf(['jsdoc', 'tsdoc', 'pydoc', 'godoc', 'rustdoc', 'auto'], 'Comment style. "auto" chooses by language.', 'auto'),
      format: oneOf(['markdown', 'html', 'json', 'plain'], 'Only "markdown" also returns separate API documentation.', 'markdown'),
      includeExamples: flag('Include usage examples.', true),
      includeTypes: flag('Include type information.', true),
      verbose: flag('Write longer documentation.', false),
    }, ['code']),

  tool('atlas_execution_sandbox', 'Run a code snippet',
    'Runs a short JavaScript, TypeScript or Python program in a temporary directory with a time limit, and returns its output, errors and exit code. This is not a security sandbox: the code runs with the user\'s permissions and can read their files and use the network. Only run code you trust. API keys given to this server are not passed on. TypeScript needs Node.js 22.6 or newer.',
    {
      code: text('The complete program to run. Print results to see them.'),
      language: oneOf(['javascript', 'typescript', 'python'], 'Language of the program.'),
      timeout: num('Time limit in milliseconds.', { default: 5000, maximum: 30000 }),
      input: text('Text given to the program on standard input.'),
      expectation: text('Text the output should contain. The result says whether it does.'),
    }, ['code', 'language'], { writes: true, destructive: true, network: true }),

  tool('atlas_smart_merge', 'Resolve merge conflicts',
    'Proposes a resolution for each git merge conflict in a repository, with a confidence from 0 to 1. By default it only proposes. With autoResolve it overwrites the conflicted files with the resolutions it is confident in, and leaves the other conflicts in place. It never stages or commits.',
    {
      projectPath: text('Absolute path to the git repository root.'),
      conflictedFiles: list('Files to resolve, relative to the root. Found through git if omitted.'),
      autoResolve: flag('Write confident resolutions to the files.', false),
      confidenceThreshold: num('Lowest confidence that autoResolve writes, from 0 to 1.', { default: 0.7, minimum: 0, maximum: 1 }),
    }, ['projectPath'], { writes: true, destructive: true }),

  // Planning
  tool('atlas_intent', 'Classify a request',
    'Classifies a request, for example as code generation, debugging or refactoring, and extracts keywords and named files or functions. Returns whether the request needs clarification. Use this for an unclear request; to split a clear one into steps use atlas_decompose.',
    { message: text('The request to classify, in the user\'s words.') }, ['message']),

  tool('atlas_decompose', 'Split a task into steps',
    'Splits a task into up to ten ordered subtasks with their type, complexity and dependencies. Returns a plan, not code. For alternative solutions use atlas_variants.',
    {
      task: text('The task to split, in plain language.'),
      context: text('Facts about the project or limits that affect the plan.'),
    }, ['task']),

  tool('atlas_variants', 'Compare solutions',
    'Writes several different solutions to one coding task, with the pros and cons of each and a recommendation. Use this when there is a real choice of approach. Without a model it returns an outline, not working code.',
    {
      task: text('The coding task, in plain language.'),
      context: text('Existing code or limits the solutions must fit.'),
      numVariants: num('How many solutions to write.', { default: 3, minimum: 1, maximum: 5 }),
      language,
    }, ['task']),

  tool('atlas_pipeline', 'Run the full pipeline',
    'Takes a request through every stage in one call: classify, collect context, read git, split into tasks, write several solutions, score them and improve the best. Returns the final code. It makes many model calls, so it is slow, and it does not edit files. Use a single tool when you need only one stage. Without a model it returns an outline.',
    {
      message: text('What to build or change, in plain language.'),
      projectPath,
    }, ['message', 'projectPath']),

  tool('atlas_think', 'Record reasoning steps',
    'Records one step of reasoning at a time and keeps track of branches, hypotheses and confidence. Call it once per step, and set nextThoughtNeeded to false on the last step to get a conclusion. Use this for problems where you may need to go back or compare approaches. Steps are kept in memory only.',
    {
      thought: text('This step of the reasoning.'),
      thoughtNumber: num('Number of this step, starting at 1.', { minimum: 1 }),
      totalThoughts: num('Expected number of steps. You can change it later.', { minimum: 1 }),
      nextThoughtNeeded: { type: 'boolean', description: 'Whether another step follows.' },
      problemContext: text('The problem being solved. Give it with step 1 to start a new session.'),
      thoughtType: oneOf(['analysis', 'hypothesis', 'verification', 'revision', 'synthesis', 'conclusion', 'question', 'exploration', 'backtrack', 'insight'], 'Kind of step.'),
      confidence: num('Confidence in this step, from 0 to 1.', { default: 0.5, minimum: 0, maximum: 1 }),
      hypothesis: text('The hypothesis, when thoughtType is "hypothesis".'),
      verificationResult: oneOf(['confirmed', 'refuted', 'partial', 'inconclusive'], 'The outcome, when thoughtType is "verification".'),
      branchFromThought: num('Step to branch from. Give branchId as well.'),
      branchId: text('Name for the branch, such as "approach-a".'),
      mergeBranches: list('Names of the branches to combine in this step.'),
      isDeadEnd: flag('Mark this line of reasoning as abandoned.', false),
      keyInsight: text('A finding to include in the conclusion.'),
    }, ['thought', 'thoughtNumber', 'totalThoughts', 'nextThoughtNeeded']),

  // Frontend
  tool('atlas_ui_ux_designer', 'Suggest UI designs',
    'Suggests several designs for a UI component, with features, difficulty, an implementation guide and responsive and accessibility advice. Returns design ideas, not a finished component, and does not search the web. Without a model the ideas come from built-in templates.',
    {
      requirements: text('What the interface must do and how it should feel, in at least 10 characters.'),
      componentType: oneOf(['button', 'card', 'form', 'navbar', 'hero', 'dashboard', 'modal', 'sidebar', 'footer', 'custom'], 'Kind of component.', 'custom'),
      framework: oneOf(['react', 'vue', 'html', 'svelte', 'angular'], 'Framework for the implementation guide.', 'react'),
      colorScheme: oneOf(['light', 'dark', 'auto'], 'Color scheme. Used when a model is available.'),
      inspiration: list('Styles to follow, such as "minimalist". Used when a model is available.'),
      targetAudience: text('Who will use the interface. Used when a model is available.'),
      constraints: list('Limits, such as "no animations". Used when a model is available.'),
    }, ['requirements']),

  tool('atlas_performance_doctor', 'Check frontend performance',
    'Checks UI component code for performance problems such as unnecessary re-renders, large imports, repeated requests, memory leaks and unoptimized images. Returns a score, issues and example fixes. It reads the code and does not load the page. For algorithms and backend code use atlas_profiler.',
    {
      code: code('check'),
      framework: oneOf(['react', 'vue', 'angular', 'svelte', 'next', 'nuxt'], 'Framework the code uses.'),
      analysisType: oneOf(['full', 'render', 'bundle', 'network', 'quick'], '"render" covers rendering, memory and animation, "bundle" covers imports, "network" covers requests, images and fonts, and "quick" returns only critical and high severity issues.', 'full'),
      includeFixedCode: flag('Include example code for the fixes.', true),
    }, ['code', 'framework']),

  tool('atlas_css_wizard', 'Analyze CSS',
    'Analyzes a stylesheet for specificity conflicts, duplicates and unused classes, and returns refactored CSS and design tokens. It can also convert the CSS to another approach, such as Tailwind or CSS Modules. It does not edit files. For animations use atlas_animation_studio.',
    {
      css: text('The CSS to analyze. Pass the CSS itself, not a file path.'),
      html: text('HTML that uses the CSS. Needed to find unused classes.'),
      targetMethodology: oneOf(['bem', 'css-modules', 'tailwind', 'styled-components', 'emotion'], 'Convert the CSS to this approach. No conversion if omitted.'),
      generateTokens: flag('Return design tokens for colors, spacing and type.', true),
      framework: oneOf(['react', 'vue', 'angular', 'svelte'], 'Framework to show converted code for.'),
    }, ['css']),

  tool('atlas_animation_studio', 'Generate an animation',
    'Generates code for one UI animation in CSS, Framer Motion, GSAP, React Spring or Anime.js, with usage instructions. Returns code from built-in templates; it does not edit files.',
    {
      type: oneOf(['entrance', 'exit', 'hover', 'loading', 'scroll', 'gesture', 'transition', 'micro-interaction'], 'When the animation plays.'),
      element: text('The element to animate, such as "button" or "card".'),
      library: oneOf(['css', 'framer-motion', 'gsap', 'react-spring', 'anime-js'], 'Library to generate code for.'),
      style: oneOf(['smooth', 'bouncy', 'elastic', 'sharp', 'natural', 'playful'], 'How the movement feels.', 'smooth'),
      duration: num('Length in milliseconds.', { default: 300, minimum: 100, maximum: 5000 }),
      includeReducedMotion: flag('Include advice on respecting prefers-reduced-motion.', true),
    }, ['type', 'element', 'library']),

  tool('atlas_api_helper', 'Generate an API client',
    'Generates TypeScript code for calling an HTTP API from example responses: types, a client, data fetching hooks, Zod schemas and mocks. It works only from the examples you pass, and never calls the API.',
    {
      endpoints: {
        type: 'array',
        items: object({
          method: oneOf(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], 'HTTP method.'),
          path: text('Path after the base URL, such as "/users/:id".'),
          description: text('What the endpoint does.'),
          requestBody: { type: 'object', description: 'Example request body, as JSON.' },
          responseBody: { type: 'object', description: 'Example response body, as JSON. Types are taken from its values.' },
        }, ['method', 'path', 'responseBody']),
        description: 'The endpoints to generate code for.',
      },
      baseUrl: text('Base URL of the API, such as "https://api.example.com".'),
      library: oneOf(['react-query', 'tanstack-query', 'swr', 'axios', 'fetch'], 'Library for the data fetching code.'),
      generateTypes: flag('Generate TypeScript types.', true),
      generateMocks: flag('Generate mock data and MSW handlers.', true),
      generateZodSchemas: flag('Generate Zod schemas.', true),
      authType: oneOf(['bearer', 'api-key', 'basic', 'oauth2', 'none'], 'How the client authenticates.', 'bearer'),
    }, ['endpoints', 'baseUrl', 'library']),

  // Memory and status
  tool('atlas_memory_bank', 'Store and recall notes',
    'Stores notes that last between sessions, and finds them again, in .atlas/memory-bank.json in the directory the server runs in. Use it for decisions and facts about a project. Do not store secrets: the file is plain text. "clear" deletes every note and cannot be undone. For code style use atlas_pattern_learner.',
    {
      action: oneOf(['store', 'retrieve', 'search', 'list', 'clear'], '"store" saves a note, replacing one with the same key; "retrieve" gets one by key; "search" finds notes by words; "list" shows them without their text; "clear" deletes all.'),
      key: text('Name of the note. Required for store and retrieve.'),
      value: text('Text of the note. Required for store.'),
      context: text('What the note is about, such as a project name. For store.'),
      tags: list('Labels for the note. For store.'),
      importance: num('Importance from 1 to 10. For store.', { default: 5, minimum: 1, maximum: 10 }),
      query: text('Words to look for. Required for search.'),
      limit: num('Maximum number of notes to return. For search and list.', { default: 10 }),
    }, ['action'], { writes: true, destructive: true }),

  tool('atlas_pattern_learner', 'Learn code style',
    'Learns the coding style of a project from its files, and applies it to new code. Run "learn" first: it writes the style to .atlas/learned-patterns.json in the project, which the other actions read. Needs a model; without one it returns an error. For general notes use atlas_memory_bank.',
    {
      action: oneOf(['learn', 'apply', 'suggest', 'report'], '"learn" studies the project, "apply" rewrites code to match, "suggest" lists where code differs, and "report" shows what was learned.'),
      projectPath,
      code: text('The code to rewrite or compare. Required for apply and suggest.'),
      language,
      aspects: someOf(['naming', 'formatting', 'error-handling', 'async-patterns', 'architecture', 'testing'], 'Parts of the style to use. Default: naming, formatting, error-handling and async-patterns.'),
    }, ['action', 'projectPath'], { writes: true }),

  tool('atlas_providers', 'Show the active model',
    'Shows which AI model Atlas is using and which providers are available: Anthropic, OpenAI, Ollama or the client\'s own model. Takes no input. Use this to check that Atlas is connected, or to find out why a tool says it needs a model.',
    {}, [], { network: true }),
];

/** A smaller set for everyday work, chosen with ATLAS_TOOLS=core */
const CORE = [
  'atlas_review', 'atlas_security', 'atlas_debug', 'atlas_explain', 'atlas_test', 'atlas_refactor',
  'atlas_dependencies', 'atlas_dashboard', 'atlas_semantic_search', 'atlas_git', 'atlas_bug_oracle', 'atlas_providers',
];

/**
 * Tools to offer, from the ATLAS_TOOLS variable: "all" (default), "core", or
 * tool names separated by commas, with or without the "atlas_" prefix.
 */
export function selectTools(setting = 'all'): { tools: typeof TOOLS; unknown: string[] } {
  const names = setting.split(',').map(name => name.trim().toLowerCase()).filter(Boolean);
  if (names.length === 0 || names.includes('all')) return { tools: TOOLS, unknown: [] };

  const wanted = new Set(names.flatMap(name => (name === 'core' ? CORE : [name.startsWith('atlas_') ? name : `atlas_${name}`])));
  const tools = TOOLS.filter(({ name }) => wanted.has(name));
  const unknown = [...wanted].filter(name => !TOOLS.some(known => known.name === name));
  // A typing mistake should not leave the user without tools
  return { tools: tools.length > 0 ? tools : TOOLS, unknown };
}
