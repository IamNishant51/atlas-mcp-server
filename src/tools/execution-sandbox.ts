import { z } from 'zod';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

export const executionSandboxTool = {
  name: 'atlas_execution_sandbox',
  description: 'Runs a JavaScript, TypeScript or Python snippet in a temporary directory with a timeout, and returns its output. Not a security sandbox: the code runs with the permissions of the current user.',
  inputSchema: {
    type: 'object',
    properties: {
      code: {
        type: 'string',
        description: 'Code to execute'
      },
      language: {
        type: 'string',
        enum: ['javascript', 'typescript', 'python'],
        description: 'Programming language'
      },
      timeout: {
        type: 'number',
        description: 'Execution timeout in milliseconds (default: 5000, max: 30000)'
      },
      input: {
        type: 'string',
        description: 'Input data for the code'
      },
      expectation: {
        type: 'string',
        description: 'Expected output or behavior'
      }
    },
    required: ['code', 'language']
  }
};

export async function handleExecutionSandbox(args: any) {
  const { code, language, timeout = 5000, input = '', expectation } = args;

  // Safety limits
  const maxTimeout = 30000;
  const actualTimeout = Math.min(timeout, maxTimeout);

  try {
    const result = await executeCode(code, language, actualTimeout, input);

    const analysis = {
      executed: result.success,
      exitCode: result.exitCode,
      output: result.stdout,
      errors: result.stderr,
      executionTime: result.executionTime,
      timedOut: result.timedOut,
      meetsExpectation: expectation ? checkExpectation(result.stdout, expectation) : null,
      recommendation: generateRecommendation(result, expectation)
    };

    return analysis;

  } catch (error: any) {
    return {
      executed: false,
      error: 'Execution failed',
      details: error.message,
      recommendation: 'The code could not be run. Check the language and that its runtime is installed.'
    };
  }
}

/** Most output kept from each stream */
const MAX_OUTPUT_CHARS = 100_000;

/**
 * Environment for the snippet. API keys and other secrets in the server's own
 * environment are deliberately not passed on.
 */
function snippetEnv(): NodeJS.ProcessEnv {
  const keep = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'LANG', 'LC_ALL', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'SystemRoot', 'PATHEXT'];
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'sandbox' };
  for (const name of keep) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env;
}

/** Flags that let this version of Node run TypeScript directly */
function typescriptFlags(): string[] {
  for (const flag of ['--experimental-transform-types', '--experimental-strip-types']) {
    if (process.allowedNodeEnvironmentFlags.has(flag)) return [flag, '--no-warnings'];
  }
  if ((process.features as { typescript?: unknown }).typescript) return [];
  throw new Error('Running TypeScript needs Node.js 22.6 or newer');
}

interface ExecutionResult {
  success: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  executionTime: number;
  timedOut: boolean;
}

async function executeCode(code: string, language: string, timeout: number, input: string): Promise<ExecutionResult> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-sandbox-'));

  try {
    const run = async (command: string, extension: string, flags: string[] = []) => {
      const filename = path.join(tempDir, `code.${extension}`);
      await fs.writeFile(filename, code);
      return runProcess(command, [...flags, filename], tempDir, timeout, input);
    };

    // Await here: the finally block deletes the directory the process runs in
    switch (language) {
      case 'javascript':
        return await run(process.execPath, 'js');
      case 'typescript':
        return await run(process.execPath, 'ts', typescriptFlags());
      case 'python':
        try {
          return await run(process.platform === 'win32' ? 'python' : 'python3', 'py');
        } catch (error: any) {
          if (error.code !== 'ENOENT') throw error;
          return await run(process.platform === 'win32' ? 'py' : 'python', 'py');
        }
      default:
        throw new Error(`Unsupported language: ${language}`);
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Run a process to completion. Rejects only if it could not be started. */
function runProcess(
  command: string,
  args: string[],
  cwd: string,
  timeout: number,
  input: string
): Promise<ExecutionResult> {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    const isWindows = process.platform === 'win32';
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    // Its own process group, so a timeout also stops anything it started
    const proc = spawn(command, args, { cwd, env: snippetEnv(), detached: !isWindows, windowsHide: true });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (isWindows || !proc.pid) proc.kill('SIGKILL');
        else process.kill(-proc.pid, 'SIGKILL');
      } catch {
        // Already exited
      }
    }, timeout);

    proc.stdout.on('data', data => { stdout = (stdout + data).slice(0, MAX_OUTPUT_CHARS); });
    proc.stderr.on('data', data => { stderr = (stderr + data).slice(0, MAX_OUTPUT_CHARS); });

    // Always close stdin, or a snippet that reads it would hang
    proc.stdin.on('error', () => undefined);
    proc.stdin.end(input);

    proc.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });

    proc.on('close', exitCode => {
      clearTimeout(timer);
      resolve({
        success: exitCode === 0 && !timedOut,
        exitCode,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        executionTime: Date.now() - startTime,
        timedOut,
      });
    });
  });
}

function checkExpectation(output: string, expectation: string): { matches: boolean; confidence: number } {
  const outputLower = output.toLowerCase();
  const expectationLower = expectation.toLowerCase();

  // Exact match
  if (output === expectation) {
    return { matches: true, confidence: 100 };
  }

  // Contains expected text
  if (outputLower.includes(expectationLower)) {
    return { matches: true, confidence: 80 };
  }

  // Numeric comparison
  const outputNum = parseFloat(output);
  const expectNum = parseFloat(expectation);
  if (!isNaN(outputNum) && !isNaN(expectNum)) {
    const diff = Math.abs(outputNum - expectNum);
    const tolerance = Math.abs(expectNum * 0.01); // 1% tolerance
    if (diff <= tolerance) {
      return { matches: true, confidence: 90 };
    }
  }

  return { matches: false, confidence: 0 };
}

function generateRecommendation(result: any, expectation?: string): string {
  if (result.timedOut) {
    return 'Code execution timed out. Check for infinite loops or expensive operations.';
  }

  if (!result.success) {
    return 'Code failed to execute. Fix errors before using.';
  }

  if (expectation) {
    const check = checkExpectation(result.stdout, expectation);
    if (!check.matches) {
      return 'Output does not match expectation. Verify logic.';
    }
    return `Code executed successfully and meets expectations (${check.confidence}% confidence).`;
  }

  return 'Code executed successfully.';
}
