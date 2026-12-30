# Atlas MCP Server

[![npm](https://img.shields.io/npm/v/atlas-pipeline-mcp)](https://www.npmjs.com/package/atlas-pipeline-mcp)
[![license](https://img.shields.io/npm/l/atlas-pipeline-mcp)](LICENSE)

Code review, security checks, dependency audits and debugging inside your AI editor. Atlas is an [MCP](https://modelcontextprotocol.io) server with 38 tools that runs locally in Cursor, VS Code, Claude Desktop, Claude Code, Windsurf and other MCP clients.

- **No API key needed.** Atlas uses your editor's own model if the editor allows it. Most tools also work with no model at all, using static analysis. Ollama, OpenAI and Anthropic are supported too.
- **Small.** One 2.6 MB package with no dependencies to download.
- **Real data.** Dependency checks use `npm audit` and your lockfile.

> **Upgrade if you are on 1.0.28 or earlier.** Those versions have a command injection vulnerability in `atlas_bug_oracle` (GHSA-w3gh-28jp-2hmv).

## Install

You need Node.js 20 or newer. To add Atlas to every supported editor on your machine (Cursor, VS Code, Windsurf and Claude Desktop), run:

```bash
npx -y -p atlas-pipeline-mcp atlas-mcp-setup
```

Or install it in Cursor with one click:

[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=atlas&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImF0bGFzLXBpcGVsaW5lLW1jcCJdfQ%3D%3D)

Or add it yourself. There is nothing to install separately; your client starts Atlas through `npx`. The package has no dependencies to download.

**Cursor** (`~/.cursor/mcp.json`), **Windsurf** (`~/.codeium/windsurf/mcp_config.json`) and **Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "atlas": {
      "command": "npx",
      "args": ["-y", "atlas-pipeline-mcp"]
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "atlas": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "atlas-pipeline-mcp"]
    }
  }
}
```

**Claude Code**:

```bash
claude mcp add --transport stdio atlas -- npx -y atlas-pipeline-mcp
```

Restart the client, then ask it to run `atlas_providers`. If it answers, Atlas is connected.

## Choosing a model

Atlas looks for a model in this order: Anthropic, OpenAI, Ollama, then your client's own model if the client supports MCP sampling. It uses the first one available, so with a client that supports sampling you don't need an API key. To configure a provider, add an `env` block to the server entry:

```json
"env": {
  "OLLAMA_BASE_URL": "http://localhost:11434",
  "OLLAMA_MODEL": "llama3.2"
}
```

| Variable | Purpose |
| --- | --- |
| `LLM_PROVIDER` | `auto` (default), `anthropic`, `openai`, `ollama` or `none` |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Anthropic credentials and model |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI credentials and model |
| `OPENAI_BASE_URL` | Use an OpenAI-compatible API instead |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | Ollama address (default `http://localhost:11434`) and model. Without a model, Atlas uses the first one installed |
| `ATLAS_TOOLS` | Which tools to load: `all` (default), `core`, or names separated by commas. See [Loading fewer tools](#loading-fewer-tools) |
| `LOG_LEVEL` | Set to `info` or `debug` to log to stderr. Off by default |

If you use Anthropic or OpenAI, set the model yourself rather than relying on the built-in default, which may be out of date. The code and prompts you pass to a tool are sent to whichever provider is active. Use Ollama or `LLM_PROVIDER=none` to keep them on your machine.

Without a model, results come from pattern matching and are more basic. The four tools marked * below need a model.

## Tools

You don't normally call these by name. Ask for what you want ("review this file", "why does this stack trace happen") and the assistant picks a tool.

### Loading fewer tools

All 38 tools are loaded by default. A shorter list takes up less of the model's context and makes it easier for the assistant to pick the right tool. To load only the 12 most useful ones, add this to the server entry:

```json
"env": {
  "ATLAS_TOOLS": "core"
}
```

`core` is `atlas_review`, `atlas_security`, `atlas_debug`, `atlas_explain`, `atlas_test`, `atlas_refactor`, `atlas_dependencies`, `atlas_dashboard`, `atlas_semantic_search`, `atlas_git`, `atlas_bug_oracle` and `atlas_providers`. You can also name the tools you want, and add to the core set: `core,think,css_wizard`.

### Planning

| Tool | What it does |
| --- | --- |
| `atlas_pipeline` | Runs a request through every stage: intent, context, git, decompose, variants, critique, optimize |
| `atlas_intent` | Works out what a request is asking for |
| `atlas_decompose` | Splits a task into subtasks with dependencies |
| `atlas_variants` | Proposes several solutions with their trade-offs |
| `atlas_think` | Step-by-step reasoning with branches and revisions |

### Understanding a project

| Tool | What it does |
| --- | --- |
| `atlas_context` | Collects relevant files, dependencies and project structure |
| `atlas_git` | Summarises recent commits, branches and file history |
| `atlas_semantic_search` | Finds code from a description or snippet |
| `atlas_context_prioritizer` | Ranks the files that matter for a task |
| `atlas_explain` | Explains a piece of code at a chosen level of detail |
| `atlas_dependencies` | Checks npm dependencies for known vulnerabilities, newer versions, licenses, and unused or circular packages |
| `atlas_dashboard` | Writes an HTML dashboard of complexity, coverage, dependencies, vulnerabilities and git activity |

### Reviewing and debugging

| Tool | What it does |
| --- | --- |
| `atlas_review` | Reviews code and grades it by category |
| `atlas_critique` | Scores code and lists specific issues |
| `atlas_security` | Looks for injection, XSS, hardcoded secrets and weak crypto |
| `atlas_debug` | Parses an error or stack trace and suggests causes and fixes |
| `atlas_profiler` | Estimates time and space complexity and points out hotspots |
| `atlas_bug_oracle` | Ranks files by bug risk using complexity, coupling and git churn |
| `atlas_tech_debt_quantifier` | Lists technical debt with estimated hours and cost |
| `atlas_error_predictor` * | Lists likely runtime errors and edge cases |
| `atlas_self_validator` * | Checks a code suggestion before it is presented |
| `atlas_confidence_scorer` * | Rates how reliable a suggestion is |

### Writing and changing code

| Tool | What it does |
| --- | --- |
| `atlas_refactor` | Suggests a refactored version of a piece of code |
| `atlas_optimize` | Improves code based on critique feedback |
| `atlas_codebase_surgeon` | Plans changes across files, such as renames and dead code removal. It never edits files |
| `atlas_code_whisperer` | Completes, generates or fixes code at a cursor position |
| `atlas_test` | Generates tests for Jest, Vitest, Mocha or Pytest |
| `atlas_docs` | Generates JSDoc, TSDoc, PyDoc, GoDoc or RustDoc comments |
| `atlas_smart_merge` | Suggests merge conflict resolutions, and applies them if `autoResolve` is set |

### Frontend

| Tool | What it does |
| --- | --- |
| `atlas_ui_ux_designer` | Suggests component designs with an implementation guide |
| `atlas_performance_doctor` | Looks for re-render, bundle size and memory problems in components |
| `atlas_css_wizard` | Finds specificity problems, extracts design tokens and converts between CSS approaches |
| `atlas_animation_studio` | Generates animations for CSS, Framer Motion, GSAP, React Spring or Anime.js |
| `atlas_api_helper` | Generates types, hooks, mocks and Zod schemas from endpoint definitions |

### Memory and utilities

| Tool | What it does |
| --- | --- |
| `atlas_memory_bank` | Stores notes between sessions in `.atlas/memory-bank.json` |
| `atlas_pattern_learner` * | Learns a project's coding style and saves it in `.atlas/` |
| `atlas_execution_sandbox` | Runs a JavaScript, TypeScript or Python snippet and returns its output (see [limitations](#known-limitations)) |
| `atlas_providers` | Shows which model providers are available |

## Known limitations

- `atlas_execution_sandbox` is not a security boundary. Snippets run as your user and can read your files. They are stopped after a timeout and don't receive the server's API keys. TypeScript snippets need Node.js 22.6 or newer.
- `atlas_dependencies` and `atlas_dashboard` use `npm audit` and `npm outdated`, which contact the npm registry and need a `package-lock.json` to check for vulnerabilities.
- `atlas_dashboard` shows test coverage only if your project already has a report in `coverage/`. It doesn't run your tests.
- Scores, risk percentages and cost estimates are heuristics. Use them to decide where to look first.

## HTTP server

The repository also includes a small HTTP server that exposes the pipeline and reports the status of Ollama:

```bash
git clone https://github.com/IamNishant51/atlas-mcp-server.git
cd atlas-mcp-server
npm install
npm run build
HOST=127.0.0.1 npm start
```

| Endpoint | Description |
| --- | --- |
| `POST /api/pipeline` | Full pipeline. Body: `{ "query": "...", "repoPath": "..." }` |
| `POST /api/pipeline/light` | Shorter, faster pipeline |
| `GET /api/models` | Installed Ollama models |
| `GET /api/info` | Server information |
| `GET /health` | Health check |

The server has no authentication and listens on all interfaces unless you set `HOST`, so don't expose it to a network you don't trust. See [`.env.example`](https://github.com/IamNishant51/atlas-mcp-server/blob/main/.env.example) for the other settings.

## Development

```bash
npm install
npm run dev:mcp     # run the MCP server from source
npm run typecheck
npm test
npm run build
```

Tools live in `src/tools`. Their descriptions and inputs are in `src/tool-definitions.ts`, and `src/mcp.ts` connects the two. Bug reports and pull requests are welcome on [GitHub](https://github.com/IamNishant51/atlas-mcp-server/issues).

## License

[MIT](LICENSE). Made by [Nishant Unavane](https://nishantunavane.qzz.io).
