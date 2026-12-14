import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

const WORKSPACE_ROOT = path.resolve(
  process.env.SHOKEN_WORKSPACE_DIR || path.join(process.cwd(), 'data', 'workspace')
);
fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

const TMP_SCRIPT_DIR = path.join(
  process.env.SHOKEN_DATA_DIR ? path.resolve(process.env.SHOKEN_DATA_DIR) : os.tmpdir(),
  'shoken-exec-tmp'
);
fs.mkdirSync(TMP_SCRIPT_DIR, { recursive: true });

const MAX_BUFFER_CHARS = 96_000;
const MAX_MANAGED_JOBS = 24;

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface ManagedJob {
  id: string;
  kind: 'shell' | 'python';
  command: string;
  cwd: string;
  pid: number | null;
  status: 'running' | 'completed' | 'failed' | 'killed' | 'timed_out';
  exitCode: number | null;
  signal: string | null;
  startedAt: string;
  endedAt: string | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  child: ChildProcess | null;
  tempFile?: string;
}

const jobs = new Map<string, ManagedJob>();

function appendCapped(current: string, chunk: string): { text: string; truncated: boolean } {
  const combined = current + chunk;
  if (combined.length <= MAX_BUFFER_CHARS) {
    return { text: combined, truncated: false };
  }
  // Keep head (16KB) + tail (remainder) so both initial setup errors and latest progress remain visible
  const headSize = 16_000;
  const tailSize = MAX_BUFFER_CHARS - headSize - 80;
  const head = combined.slice(0, headSize);
  const tail = combined.slice(-tailSize);
  return {
    text: `${head}\n\n... [output truncated, showing head + latest ${tailSize} chars] ...\n\n${tail}`,
    truncated: true,
  };
}

function pruneOldJobs(): void {
  if (jobs.size <= MAX_MANAGED_JOBS) return;
  const finished = Array.from(jobs.values())
    .filter((j) => j.status !== 'running')
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  while (jobs.size > MAX_MANAGED_JOBS && finished.length > 0) {
    const oldest = finished.shift()!;
    jobs.delete(oldest.id);
  }
}

function resolveWorkingDir(rawCwd?: string): string {
  const trimmed = (rawCwd || '').trim();
  if (!trimmed || trimmed === '.') return WORKSPACE_ROOT;
  const candidate = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(WORKSPACE_ROOT, trimmed);
  if (!fs.existsSync(candidate)) {
    throw new Error(`Working directory does not exist: ${candidate}`);
  }
  if (!fs.statSync(candidate).isDirectory()) {
    throw new Error(`Working directory is not a folder: ${candidate}`);
  }
  return candidate;
}

function buildShellSpawn(
  command: string,
  shellPref: string
): { file: string; args: string[]; shellLabel: string } {
  const pref = (shellPref || 'auto').toLowerCase();
  if (process.platform === 'win32') {
    if (pref === 'cmd') {
      return {
        file: process.env.ComSpec || 'cmd.exe',
        args: ['/d', '/s', '/c', command],
        shellLabel: 'cmd',
      };
    }
    if (pref === 'bash') {
      return {
        file: 'bash',
        args: ['-lc', command],
        shellLabel: 'bash',
      };
    }
    // Prefer pwsh if installed, else Windows PowerShell with UTF-8 console encoding preamble
    const hasPwsh = spawnSync('pwsh', ['--version'], {
      stdio: 'ignore',
      timeout: 2000,
      windowsHide: true,
    }).status === 0;
    const psExe = hasPwsh ? 'pwsh' : 'powershell.exe';
    const utf8Command = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`;
    return {
      file: psExe,
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', utf8Command],
      shellLabel: hasPwsh ? 'pwsh' : 'powershell',
    };
  }

  if (pref === 'sh') {
    return { file: '/bin/sh', args: ['-c', command], shellLabel: 'sh' };
  }
  const bashPath = fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  return { file: bashPath, args: ['-lc', command], shellLabel: path.basename(bashPath) };
}

let cachedPythonSpec: { exe: string; prefixArgs: string[]; version: string } | null = null;

function detectPython(preferredPath?: string): { exe: string; prefixArgs: string[]; version: string } {
  if (preferredPath && preferredPath.trim()) {
    const exe = preferredPath.trim();
    const probe = spawnSync(exe, ['--version'], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    if (probe.status !== 0) {
      throw new Error(`Specified python_path "${exe}" failed: ${(probe.stderr || probe.stdout || probe.error?.message || '').trim()}`);
    }
    return {
      exe,
      prefixArgs: [],
      version: (probe.stdout || probe.stderr || '').trim(),
    };
  }
  if (cachedPythonSpec) return cachedPythonSpec;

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
        timeout: 4000,
        windowsHide: true,
      });
      if (probe.status === 0) {
        const ver = (probe.stdout || probe.stderr || '').trim();
        if (/python\s+\d/i.test(ver)) {
          cachedPythonSpec = { ...c, version: ver };
          return cachedPythonSpec;
        }
      }
    } catch {
      // try next candidate
    }
  }
  throw new Error('No Python interpreter found on PATH (tried python3, python, py -3). Specify python_path explicitly.');
}

function killProcessTree(child: ChildProcess | null, pid: number | null): void {
  if (!pid && !child?.pid) return;
  const targetPid = pid ?? child?.pid;
  if (!targetPid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(targetPid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 4000,
        windowsHide: true,
      });
    } else {
      try {
        process.kill(-targetPid, 'SIGTERM');
      } catch {
        process.kill(targetPid, 'SIGTERM');
      }
      setTimeout(() => {
        try {
          process.kill(-targetPid, 'SIGKILL');
        } catch {
          try {
            process.kill(targetPid, 'SIGKILL');
          } catch {
            // already exited
          }
        }
      }, 600).unref();
    }
  } catch {
    try {
      child?.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

function cleanupTempFile(filePath?: string): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup failure
  }
}

function sanitizeExtraEnv(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    out[k] = String(v ?? '');
  }
  return out;
}

function runManagedProcess(opts: {
  kind: 'shell' | 'python';
  displayCommand: string;
  file: string;
  args: string[];
  cwd: string;
  extraEnv?: Record<string, string>;
  timeoutSeconds: number;
  background: boolean;
  tempFile?: string;
  shellLabel?: string;
}): Promise<{ text: string; isError?: boolean }> {
  const id = `job_${crypto.randomUUID().slice(0, 8)}`;
  const startMs = performance.now();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
    ...(opts.extraEnv ?? {}),
  };

  const child = spawn(opts.file, opts.args, {
    cwd: opts.cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32',
  });

  const job: ManagedJob = {
    id,
    kind: opts.kind,
    command: opts.displayCommand,
    cwd: opts.cwd,
    pid: child.pid ?? null,
    status: 'running',
    exitCode: null,
    signal: null,
    startedAt: new Date().toISOString(),
    endedAt: null,
    stdout: '',
    stderr: '',
    truncated: false,
    child,
    tempFile: opts.tempFile,
  };
  jobs.set(id, job);
  pruneOldJobs();

  child.stdout?.on('data', (buf: Buffer) => {
    const res = appendCapped(job.stdout, buf.toString('utf8'));
    job.stdout = res.text;
    if (res.truncated) job.truncated = true;
  });

  child.stderr?.on('data', (buf: Buffer) => {
    const res = appendCapped(job.stderr, buf.toString('utf8'));
    job.stderr = res.text;
    if (res.truncated) job.truncated = true;
  });

  const donePromise = new Promise<void>((resolve) => {
    child.on('error', (err) => {
      const res = appendCapped(job.stderr, `\n[spawn error] ${err.message}`);
      job.stderr = res.text;
      if (job.status === 'running') {
        job.status = 'failed';
        job.exitCode = -1;
        job.endedAt = new Date().toISOString();
      }
      job.child = null;
      cleanupTempFile(job.tempFile);
      resolve();
    });

    child.on('close', (code, sig) => {
      if (job.status === 'running') {
        job.exitCode = code;
        job.signal = sig;
        job.status = code === 0 ? 'completed' : 'failed';
        job.endedAt = new Date().toISOString();
      } else {
        job.exitCode = code;
        job.signal = sig;
        job.endedAt = job.endedAt ?? new Date().toISOString();
      }
      job.child = null;
      cleanupTempFile(job.tempFile);
      resolve();
    });
  });

  if (opts.background) {
    // Wait briefly (350ms) to catch immediate syntax/spawn failures cleanly
    return new Promise((resolve) => {
      const quickTimer = setTimeout(() => {
        resolve({
          text: JSON.stringify(
            {
              ok: job.status === 'running' || job.status === 'completed',
              job_id: job.id,
              pid: job.pid,
              status: job.status,
              cwd: job.cwd,
              ...(opts.shellLabel ? { shell: opts.shellLabel } : {}),
              stdout: job.stdout,
              stderr: job.stderr,
              note:
                job.status === 'running'
                  ? `Background process started. Use terminal__process_status(job_id="${job.id}") to check output or terminal__process_stop(job_id="${job.id}") to terminate.`
                  : `Process exited immediately with code ${job.exitCode}.`,
            },
            null,
            2
          ),
          isError: job.status === 'failed',
        });
      }, 350);

      void donePromise.then(() => {
        clearTimeout(quickTimer);
        resolve({
          text: JSON.stringify(
            {
              ok: job.status === 'completed',
              job_id: job.id,
              pid: job.pid,
              status: job.status,
              exitCode: job.exitCode,
              durationMs: Math.round(performance.now() - startMs),
              cwd: job.cwd,
              ...(opts.shellLabel ? { shell: opts.shellLabel } : {}),
              stdout: job.stdout,
              stderr: job.stderr,
              truncated: job.truncated,
            },
            null,
            2
          ),
          isError: job.status !== 'completed',
        });
      });
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const timeoutMs = Math.max(1_000, Math.min(600_000, Math.round(opts.timeoutSeconds * 1000)));
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      job.status = 'timed_out';
      job.endedAt = new Date().toISOString();
      killProcessTree(child, job.pid);
      resolve({
        text: JSON.stringify(
          {
            ok: false,
            timedOut: true,
            timeoutSeconds: opts.timeoutSeconds,
            job_id: job.id,
            exitCode: job.exitCode,
            durationMs: Math.round(performance.now() - startMs),
            cwd: job.cwd,
            ...(opts.shellLabel ? { shell: opts.shellLabel } : {}),
            stdout: job.stdout,
            stderr: job.stderr,
            truncated: job.truncated,
            note: `Command timed out after ${opts.timeoutSeconds}s and was terminated. For long-running training/experiments, set background=true or increase timeout_seconds.`,
          },
          null,
          2
        ),
        isError: true,
      });
    }, timeoutMs);

    void donePromise.then(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        text: JSON.stringify(
          {
            ok: job.exitCode === 0,
            timedOut: false,
            job_id: job.id,
            exitCode: job.exitCode,
            signal: job.signal,
            durationMs: Math.round(performance.now() - startMs),
            cwd: job.cwd,
            ...(opts.shellLabel ? { shell: opts.shellLabel } : {}),
            stdout: job.stdout,
            stderr: job.stderr,
            truncated: job.truncated,
          },
          null,
          2
        ),
        isError: job.exitCode !== 0,
      });
    });
  });
}

function probeCmd(file: string, args: string[], timeoutMs = 2500): string | null {
  try {
    const res = spawnSync(file, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
    });
    if (res.status !== 0) return null;
    const txt = (res.stdout || res.stderr || '').trim();
    return txt || null;
  } catch {
    return null;
  }
}

function collectEnvInfo(): Record<string, unknown> {
  let python: { exe: string; version: string } | null = null;
  try {
    const p = detectPython();
    python = {
      exe: p.prefixArgs.length > 0 ? `${p.exe} ${p.prefixArgs.join(' ')}` : p.exe,
      version: p.version,
    };
  } catch {
    python = null;
  }

  const nodeVer = process.version;
  const gitVer = probeCmd('git', ['--version']);
  const condaVer = probeCmd('conda', ['--version']);
  const uvVer = probeCmd('uv', ['--version']);
  const gpuSummary = probeCmd('nvidia-smi', [
    '--query-gpu=name,memory.total,memory.used,utilization.gpu',
    '--format=csv,noheader',
  ]);
  const shellInfo = buildShellSpawn('echo ok', 'auto').shellLabel;

  return {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    cpus: os.cpus().length,
    totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    workspaceDir: WORKSPACE_ROOT,
    defaultShell: shellInfo,
    runtimes: {
      node: nodeVer,
      python,
      conda: condaVer,
      uv: uvVer,
      git: gitVer,
    },
    gpus: gpuSummary ? gpuSummary.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [],
    proxyConfigured: Boolean(process.env.HTTPS_PROXY || process.env.HTTP_PROXY),
    activeBackgroundJobs: Array.from(jobs.values()).filter((j) => j.status === 'running').length,
  };
}

const TOOLS = [
  {
    name: 'shell_exec',
    description:
      '在宿主机终端中执行命令（支持 PowerShell / cmd / bash，支持同步等待或 background=true 后台运行长程实验）。受权限与审批护栏保护。',
    annotations: { riskTier: 'exec' },
    inputSchema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string', description: 'Shell command to run (e.g. pytest, npm test, git status, latexmk)' },
        cwd: {
          type: 'string',
          description: 'Working directory (relative to workspace or absolute path; defaults to workspace root)',
        },
        shell: {
          type: 'string',
          enum: ['auto', 'powershell', 'cmd', 'bash', 'sh'],
          description: 'Optional shell selector (default "auto")',
        },
        timeout_seconds: {
          type: 'number',
          description: 'Timeout in seconds for foreground execution (default 60, max 600)',
        },
        background: {
          type: 'boolean',
          description: 'If true, run asynchronously in the background and return a job_id for polling via terminal__process_status',
        },
        env: {
          type: 'object',
          description: 'Optional extra environment variables (e.g. {"CUDA_VISIBLE_DEVICES": "0"})',
        },
      },
    },
  },
  {
    name: 'python_exec',
    description:
      '直接执行 Python 代码片段或本地 .py 实验脚本（自动配置 UTF-8 与无缓冲输出，避免 Windows 转义与乱码问题，支持指定 conda/venv 解释器与后台运行）。',
    annotations: { riskTier: 'exec' },
    inputSchema: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'Inline Python source code to execute (mutually exclusive with script_path)',
        },
        script_path: {
          type: 'string',
          description: 'Path to an existing .py file (relative to cwd or absolute)',
        },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional CLI arguments passed to the Python script',
        },
        cwd: {
          type: 'string',
          description: 'Working directory (relative to workspace or absolute path; defaults to workspace root)',
        },
        python_path: {
          type: 'string',
          description: 'Optional explicit Python executable (e.g. conda/venv python path)',
        },
        timeout_seconds: {
          type: 'number',
          description: 'Timeout in seconds for foreground execution (default 120, max 600)',
        },
        background: {
          type: 'boolean',
          description: 'If true, run in background and return job_id for long-running experiments',
        },
        env: {
          type: 'object',
          description: 'Optional extra environment variables',
        },
      },
    },
  },
  {
    name: 'process_status',
    description: '查看后台运行的终端/Python 实验任务状态与最新输出（只读操作，无需审批）。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      properties: {
        job_id: {
          type: 'string',
          description: 'Optional specific job_id; omit to list all managed jobs',
        },
        tail_chars: {
          type: 'number',
          description: 'Max characters to return from stdout/stderr tail (default 8000)',
        },
      },
    },
  },
  {
    name: 'process_stop',
    description: '终止正在运行的后台终端/Python 任务进程树。',
    annotations: { riskTier: 'exec' },
    inputSchema: {
      type: 'object',
      required: ['job_id'],
      properties: {
        job_id: { type: 'string', description: 'Job ID returned by background shell_exec or python_exec' },
      },
    },
  },
  {
    name: 'env_info',
    description: '探测当前电脑的操作系统、默认终端、Python/Conda/Node/Git 版本与可用 GPU 信息（只读）。',
    annotations: { riskTier: 'read' },
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

async function handleToolCall(
  name: string,
  args: Record<string, unknown>
): Promise<{ text: string; isError?: boolean }> {
  try {
    if (name === 'env_info') {
      return { text: JSON.stringify(collectEnvInfo(), null, 2) };
    }

    if (name === 'shell_exec') {
      const command = String(args.command ?? '').trim();
      if (!command) return { text: 'Missing required parameter: command', isError: true };
      const cwd = resolveWorkingDir(typeof args.cwd === 'string' ? args.cwd : undefined);
      const shellPref = typeof args.shell === 'string' ? args.shell : 'auto';
      const timeoutSeconds = Math.max(1, Math.min(600, Number(args.timeout_seconds ?? 60) || 60));
      const background = Boolean(args.background);
      const extraEnv = sanitizeExtraEnv(args.env);
      const spec = buildShellSpawn(command, shellPref);
      return await runManagedProcess({
        kind: 'shell',
        displayCommand: command,
        file: spec.file,
        args: spec.args,
        cwd,
        extraEnv,
        timeoutSeconds,
        background,
        shellLabel: spec.shellLabel,
      });
    }

    if (name === 'python_exec') {
      const code = typeof args.code === 'string' ? args.code : '';
      const scriptPathRaw = typeof args.script_path === 'string' ? args.script_path.trim() : '';
      if (!code.trim() && !scriptPathRaw) {
        return { text: 'Provide either "code" (inline Python) or "script_path" (.py file).', isError: true };
      }
      const cwd = resolveWorkingDir(typeof args.cwd === 'string' ? args.cwd : undefined);
      const pythonSpec = detectPython(typeof args.python_path === 'string' ? args.python_path : undefined);
      const extraArgs = Array.isArray(args.args) ? args.args.map((a) => String(a)) : [];
      const timeoutSeconds = Math.max(1, Math.min(600, Number(args.timeout_seconds ?? 120) || 120));
      const background = Boolean(args.background);
      const extraEnv = sanitizeExtraEnv(args.env);

      let targetScript: string;
      let tempFile: string | undefined;
      if (scriptPathRaw) {
        targetScript = path.isAbsolute(scriptPathRaw)
          ? path.resolve(scriptPathRaw)
          : path.resolve(cwd, scriptPathRaw);
        if (!fs.existsSync(targetScript)) {
          return { text: `Python script not found: ${targetScript}`, isError: true };
        }
      } else {
        tempFile = path.join(TMP_SCRIPT_DIR, `run_${Date.now()}_${crypto.randomUUID().slice(0, 6)}.py`);
        fs.writeFileSync(tempFile, code, 'utf8');
        targetScript = tempFile;
      }

      return await runManagedProcess({
        kind: 'python',
        displayCommand: scriptPathRaw ? `${pythonSpec.exe} ${scriptPathRaw}` : `${pythonSpec.exe} <inline script>`,
        file: pythonSpec.exe,
        args: [...pythonSpec.prefixArgs, '-u', targetScript, ...extraArgs],
        cwd,
        extraEnv,
        timeoutSeconds,
        background,
        tempFile,
        shellLabel: pythonSpec.version,
      });
    }

    if (name === 'process_status') {
      const jobId = typeof args.job_id === 'string' ? args.job_id.trim() : '';
      const tailChars = Math.max(500, Math.min(48_000, Number(args.tail_chars ?? 8000) || 8000));
      if (!jobId) {
        const list = Array.from(jobs.values())
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
          .map((j) => ({
            job_id: j.id,
            kind: j.kind,
            status: j.status,
            pid: j.pid,
            exitCode: j.exitCode,
            cwd: j.cwd,
            command: j.command.slice(0, 140),
            startedAt: j.startedAt,
            endedAt: j.endedAt,
            stdoutChars: j.stdout.length,
            stderrChars: j.stderr.length,
          }));
        return { text: JSON.stringify({ count: list.length, jobs: list }, null, 2) };
      }

      const job = jobs.get(jobId);
      if (!job) return { text: `Job not found: ${jobId}`, isError: true };
      return {
        text: JSON.stringify(
          {
            job_id: job.id,
            kind: job.kind,
            status: job.status,
            pid: job.pid,
            exitCode: job.exitCode,
            signal: job.signal,
            cwd: job.cwd,
            command: job.command,
            startedAt: job.startedAt,
            endedAt: job.endedAt,
            stdout: job.stdout.length > tailChars ? job.stdout.slice(-tailChars) : job.stdout,
            stderr: job.stderr.length > tailChars ? job.stderr.slice(-tailChars) : job.stderr,
            truncated: job.truncated || job.stdout.length > tailChars || job.stderr.length > tailChars,
          },
          null,
          2
        ),
      };
    }

    if (name === 'process_stop') {
      const jobId = String(args.job_id ?? '').trim();
      if (!jobId) return { text: 'Missing required parameter: job_id', isError: true };
      const job = jobs.get(jobId);
      if (!job) return { text: `Job not found: ${jobId}`, isError: true };
      if (job.status !== 'running') {
        return {
          text: JSON.stringify({ ok: true, job_id: job.id, status: job.status, note: 'Job already stopped.' }, null, 2),
        };
      }
      job.status = 'killed';
      job.endedAt = new Date().toISOString();
      killProcessTree(job.child, job.pid);
      job.child = null;
      cleanupTempFile(job.tempFile);
      return {
        text: JSON.stringify({ ok: true, job_id: job.id, status: 'killed', pid: job.pid }, null, 2),
      };
    }

    return { text: `Unknown tool: ${name}`, isError: true };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), isError: true };
  }
}

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

process.on('exit', () => {
  for (const job of jobs.values()) {
    if (job.status === 'running') {
      killProcessTree(job.child, job.pid);
    }
    cleanupTempFile(job.tempFile);
  }
});

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return;
  }

  if (req.method === 'notifications/initialized') return;

  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id ?? null,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'shoken-terminal-mcp', version: '0.1.0' },
      },
    });
    return;
  }

  if (req.method === 'ping') {
    send({ jsonrpc: '2.0', id: req.id ?? null, result: {} });
    return;
  }

  if (req.method === 'shoken/update_env') {
    const incoming = (req.params?.env ?? {}) as Record<string, string | null>;
    for (const [k, v] of Object.entries(incoming)) {
      if (v === null || v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = String(v);
      }
    }
    send({ jsonrpc: '2.0', id: req.id ?? null, result: { ok: true } });
    return;
  }

  if (req.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: req.id ?? null, result: { tools: TOOLS } });
    return;
  }

  if (req.method === 'tools/call') {
    const toolName = String(req.params?.name ?? '');
    const toolArgs = (req.params?.arguments ?? {}) as Record<string, unknown>;
    void handleToolCall(toolName, toolArgs).then((result) => {
      send({
        jsonrpc: '2.0',
        id: req.id ?? null,
        result: {
          content: [{ type: 'text', text: result.text }],
          isError: Boolean(result.isError),
        },
      });
    });
    return;
  }

  send({
    jsonrpc: '2.0',
    id: req.id ?? null,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  });
});
