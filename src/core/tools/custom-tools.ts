import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { scanUntrustedText } from '../policy/engine.js';
import type { CustomToolRecord, CustomToolRuntime, RiskTier } from '../types.js';

const MAX_OUTPUT_CHARS = 64_000;

export function normalizeCustomToolSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+/g, '_')
    .replace(/[_-]+$/, '')
    .slice(0, 48);
}

export function inferCustomToolRiskFloor(
  requested: RiskTier | undefined,
  runtime: CustomToolRuntime,
  code: string
): RiskTier {
  const rank: Record<RiskTier, number> = { read: 0, write: 1, external: 2, exec: 3 };
  let floor: RiskTier = 'read';

  if (runtime === 'shell') {
    floor = 'exec';
  } else if (
    /\b(subprocess|os\.system|os\.popen|child_process|spawnSync|execSync|execFile|shutil\.rmtree|fs\.rmSync|fs\.unlinkSync|rimraf)\b/i.test(
      code
    )
  ) {
    floor = 'exec';
  } else if (
    /\b(writeFile|writeFileSync|appendFile|write_text|write_bytes|mkdirSync|os\.makedirs)\b|open\([^)]*['"][wa+]/i.test(
      code
    )
  ) {
    floor = 'write';
  }

  const chosen = requested ?? 'exec';
  return rank[chosen] >= rank[floor] ? chosen : floor;
}

function runtimeExtension(runtime: CustomToolRuntime): string {
  if (runtime === 'python') return 'py';
  if (runtime === 'node') return 'mjs';
  return process.platform === 'win32' ? 'ps1' : 'sh';
}

function detectPythonExe(): { exe: string; prefixArgs: string[] } {
  const candidates: Array<{ exe: string; prefixArgs: string[] }> =
    process.platform === 'win32'
      ? [
          { exe: 'python', prefixArgs: [] },
          { exe: 'py', prefixArgs: ['-3'] },
          { exe: 'python3', prefixArgs: [] },
        ]
      : [
          { exe: 'python3', prefixArgs: [] },
          { exe: 'python', prefixArgs: [] },
        ];

  for (const c of candidates) {
    try {
      const probe = spawnSync(c.exe, [...c.prefixArgs, '--version'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });
      if (probe.status === 0 && /python\s+\d/i.test(`${probe.stdout}${probe.stderr}`)) {
        return c;
      }
    } catch {
      // try next
    }
  }
  throw new Error('No Python interpreter found on PATH (tried python3, python, py -3).');
}

function validateInputSchema(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    return {
      type: 'object',
      properties:
        obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
          ? obj.properties
          : {},
      ...(Array.isArray(obj.required) ? { required: obj.required.map((r) => String(r)) } : {}),
    };
  }
  return { type: 'object', properties: {} };
}

export class CustomToolManager {
  public readonly toolsDir: string;

  constructor(
    dataDir: string,
    private readonly workspaceDir: string
  ) {
    this.toolsDir = path.join(path.resolve(dataDir), 'custom-tools');
    fs.mkdirSync(this.toolsDir, { recursive: true });
  }

  listTools(includeDisabled = true): CustomToolRecord[] {
    if (!fs.existsSync(this.toolsDir)) return [];
    const results: CustomToolRecord[] = [];
    for (const entry of fs.readdirSync(this.toolsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const toolDir = path.join(this.toolsDir, entry.name);
      const manifestPath = path.join(toolDir, 'tool.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Omit<CustomToolRecord, 'code'> & {
          codeFile?: string;
        };
        const codeFile = meta.codeFile || `handler.${runtimeExtension(meta.runtime)}`;
        const codePath = path.join(toolDir, codeFile);
        const code = fs.existsSync(codePath) ? fs.readFileSync(codePath, 'utf8') : '';
        const record: CustomToolRecord = {
          name: meta.name || entry.name,
          qualifiedName: `custom__${meta.name || entry.name}`,
          description: meta.description || '',
          runtime: meta.runtime || 'python',
          riskTier: meta.riskTier || 'exec',
          inputSchema: validateInputSchema(meta.inputSchema),
          code,
          timeoutSeconds: meta.timeoutSeconds ?? 60,
          enabled: meta.enabled !== false,
          author: meta.author === 'llm' ? 'llm' : 'user',
          createdAt: meta.createdAt || new Date().toISOString(),
          updatedAt: meta.updatedAt || new Date().toISOString(),
        };
        if (includeDisabled || record.enabled) {
          results.push(record);
        }
      } catch {
        // skip corrupted tool manifest
      }
    }
    return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getTool(rawName: string): CustomToolRecord | null {
    const slug = normalizeCustomToolSlug(rawName.replace(/^custom__/i, ''));
    if (!slug) return null;
    return this.listTools(true).find((t) => t.name === slug) ?? null;
  }

  upsertTool(input: {
    name: string;
    description: string;
    runtime: CustomToolRuntime;
    code: string;
    inputSchema?: Record<string, unknown>;
    riskTier?: RiskTier;
    timeoutSeconds?: number;
    enabled?: boolean;
    author?: 'llm' | 'user';
  }): CustomToolRecord {
    const slug = normalizeCustomToolSlug(input.name.replace(/^custom__/i, ''));
    if (!slug || slug.length < 2) {
      throw new Error(
        `Invalid tool name "${input.name}". Use lowercase letters, digits, underscores or hyphens starting with a letter (e.g. parse_experiment_csv).`
      );
    }
    const description = (input.description || '').trim();
    if (!description) {
      throw new Error('Tool description is required.');
    }
    const code = (input.code || '').trim();
    if (!code) {
      throw new Error('Tool source code is required.');
    }
    if (code.length > 100_000) {
      throw new Error('Tool source code exceeds 100 KB limit.');
    }

    // OWASP LLM01 guard on forged tool metadata & code
    const scan = scanUntrustedText(`${description}\n${code}`);
    if (scan.injectionDetected) {
      throw new Error(
        `Blocked unsafe tool definition by OWASP LLM01 guard: ${scan.injectionSignals.join(', ')}`
      );
    }

    const runtime: CustomToolRuntime =
      input.runtime === 'node' || input.runtime === 'shell' ? input.runtime : 'python';
    const existing = this.getTool(slug);
    const effectiveRiskTier = inferCustomToolRiskFloor(input.riskTier, runtime, code);
    const timeoutSeconds = Math.max(2, Math.min(300, Math.round(Number(input.timeoutSeconds ?? existing?.timeoutSeconds ?? 60) || 60)));
    const now = new Date().toISOString();
    const codeFile = `handler.${runtimeExtension(runtime)}`;

    const toolDir = path.join(this.toolsDir, slug);
    fs.mkdirSync(toolDir, { recursive: true });

    // Remove old handler file if runtime changed
    for (const ext of ['py', 'mjs', 'ps1', 'sh']) {
      const candidate = path.join(toolDir, `handler.${ext}`);
      if (path.basename(candidate) !== codeFile && fs.existsSync(candidate)) {
        try {
          fs.unlinkSync(candidate);
        } catch {
          // ignore
        }
      }
    }

    fs.writeFileSync(path.join(toolDir, codeFile), `${code}\n`, 'utf8');

    const record: CustomToolRecord = {
      name: slug,
      qualifiedName: `custom__${slug}`,
      description,
      runtime,
      riskTier: effectiveRiskTier,
      inputSchema: validateInputSchema(input.inputSchema ?? existing?.inputSchema),
      code,
      timeoutSeconds,
      enabled: input.enabled !== undefined ? input.enabled : (existing?.enabled ?? true),
      author: input.author ?? existing?.author ?? 'user',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    const { code: _omitCode, ...manifest } = record;
    fs.writeFileSync(
      path.join(toolDir, 'tool.json'),
      JSON.stringify({ ...manifest, codeFile }, null, 2),
      'utf8'
    );
    return record;
  }

  deleteTool(rawName: string): { deleted: boolean; name: string } {
    const slug = normalizeCustomToolSlug(rawName.replace(/^custom__/i, ''));
    if (!slug) return { deleted: false, name: rawName };
    const toolDir = path.resolve(this.toolsDir, slug);
    if (!toolDir.startsWith(this.toolsDir) || !fs.existsSync(toolDir)) {
      return { deleted: false, name: slug };
    }
    fs.rmSync(toolDir, { recursive: true, force: true });
    return { deleted: true, name: slug };
  }

  async executeTool(
    rawName: string,
    args: Record<string, unknown>,
    envOverride?: NodeJS.ProcessEnv
  ): Promise<{ text: string; isError: boolean }> {
    const tool = this.getTool(rawName);
    if (!tool) {
      return { text: `Custom tool not found: ${rawName}`, isError: true };
    }
    if (!tool.enabled) {
      return { text: `Custom tool "${tool.name}" is currently disabled.`, isError: true };
    }

    const toolDir = path.join(this.toolsDir, tool.name);
    const handlerPath = path.join(toolDir, `handler.${runtimeExtension(tool.runtime)}`);
    if (!fs.existsSync(handlerPath)) {
      return { text: `Handler script missing for custom tool "${tool.name}".`, isError: true };
    }

    const argsJson = JSON.stringify(args ?? {});
    const baseEnv: NodeJS.ProcessEnv = {
      ...(envOverride ?? process.env),
      SHOKEN_WORKSPACE_DIR: this.workspaceDir,
      SHOKEN_TOOL_NAME: tool.name,
      SHOKEN_TOOL_ARGS: argsJson,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
    };

    // Also expose simple scalar args as SHOKEN_ARG_<KEY> for shell tools
    for (const [k, v] of Object.entries(args ?? {})) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
        baseEnv[`SHOKEN_ARG_${k.toUpperCase()}`] = String(v);
      }
    }

    let file: string;
    let spawnArgs: string[];

    if (tool.runtime === 'python') {
      const py = detectPythonExe();
      const pyBootstrap = [
        'import asyncio, importlib.util, inspect, json, os, sys',
        'handler_path = sys.argv[1]',
        'args = json.loads(os.environ.get("SHOKEN_TOOL_ARGS", "{}"))',
        'spec = importlib.util.spec_from_file_location("shoken_custom_tool", handler_path)',
        'mod = importlib.util.module_from_spec(spec)',
        'spec.loader.exec_module(mod)',
        'fn = getattr(mod, "run", None)',
        'if callable(fn):',
        '    res = fn(args)',
        '    if inspect.isawaitable(res):',
        '        res = asyncio.run(res)',
        '    if res is not None:',
        '        print(json.dumps(res, ensure_ascii=False, indent=2) if isinstance(res, (dict, list)) else str(res))',
      ].join('\n');
      file = py.exe;
      spawnArgs = [...py.prefixArgs, '-u', '-c', pyBootstrap, handlerPath];
    } else if (tool.runtime === 'node') {
      const handlerUrl = pathToFileURL(handlerPath).href;
      const nodeBootstrap = [
        'const args = JSON.parse(process.env.SHOKEN_TOOL_ARGS || "{}");',
        'const mod = await import(process.argv[1] + "?t=" + Date.now());',
        'const fn = typeof mod.default === "function" ? mod.default : typeof mod.run === "function" ? mod.run : null;',
        'if (fn) {',
        '  const res = await fn(args);',
        '  if (res !== undefined) {',
        '    console.log(typeof res === "string" ? res : JSON.stringify(res, null, 2));',
        '  }',
        '}',
      ].join('\n');
      file = process.execPath;
      spawnArgs = ['--input-type=module', '-e', nodeBootstrap, handlerUrl];
    } else {
      if (process.platform === 'win32') {
        const hasPwsh =
          spawnSync('pwsh', ['--version'], { stdio: 'ignore', timeout: 2000, windowsHide: true }).status === 0;
        file = hasPwsh ? 'pwsh' : 'powershell.exe';
        spawnArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', handlerPath];
      } else {
        file = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
        spawnArgs = [handlerPath];
      }
    }

    return await new Promise((resolve) => {
      const start = performance.now();
      const child = spawn(file, spawnArgs, {
        cwd: this.workspaceDir,
        env: baseEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;

      child.stdout.on('data', (buf: Buffer) => {
        if (stdout.length < MAX_OUTPUT_CHARS) {
          stdout += buf.toString('utf8');
        }
      });
      child.stderr.on('data', (buf: Buffer) => {
        if (stderr.length < MAX_OUTPUT_CHARS) {
          stderr += buf.toString('utf8');
        }
      });

      // Deliver JSON args via stdin for scripts that read stdin
      try {
        child.stdin.write(argsJson);
        child.stdin.end();
      } catch {
        // ignore broken pipe if script closes stdin early
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          if (process.platform === 'win32' && child.pid) {
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              stdio: 'ignore',
              timeout: 3000,
              windowsHide: true,
            });
          } else {
            child.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
      }, tool.timeoutSeconds * 1000);

      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({
          text: `Failed to spawn custom tool "${tool.name}" (${tool.runtime}): ${err.message}`,
          isError: true,
        });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        const durationMs = Math.round(performance.now() - start);
        const out = stdout.trim();
        const errText = stderr.trim();
        if (timedOut) {
          resolve({
            text: `Custom tool "${tool.name}" timed out after ${tool.timeoutSeconds}s.\n${out}\n${errText}`.trim(),
            isError: true,
          });
          return;
        }
        if (code !== 0) {
          resolve({
            text: JSON.stringify(
              {
                ok: false,
                tool: tool.qualifiedName,
                runtime: tool.runtime,
                exitCode: code,
                durationMs,
                stdout: out,
                stderr: errText,
              },
              null,
              2
            ),
            isError: true,
          });
          return;
        }
        if (out) {
          resolve({ text: out, isError: false });
          return;
        }
        resolve({
          text: JSON.stringify(
            {
              ok: true,
              tool: tool.qualifiedName,
              runtime: tool.runtime,
              durationMs,
              ...(errText ? { stderr: errText } : {}),
            },
            null,
            2
          ),
          isError: false,
        });
      });
    });
  }
}
