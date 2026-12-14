#!/usr/bin/env node
import { Command } from 'commander';
import { serve } from '@hono/node-server';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import path from 'node:path';
import { createShokenApp } from './core/context.js';
import { createHttpApp } from './server/app.js';

const program = new Command();

program
  .name('shoken')
  .description('Shoken (所見) — Findings-First Deterministic Agent Harness CLI & Web Studio')
  .version('0.4.7');

function openBrowser(url: string): void {
  const platform = process.platform;
  const cmd = platform === 'win32' ? 'cmd' : platform === 'darwin' ? 'open' : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];
  spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

program
  .command('web', { isDefault: true })
  .description('Start the Shoken Agent Harness engine and open Web Studio (Cloud Shell by default, --local for pure localhost)')
  .option('-p, --port <port>', 'Port to bind', process.env.SHOKEN_PORT || process.env.STRATUM_PORT || '4390')
  .option('-H, --host <host>', 'Host to bind', process.env.SHOKEN_HOST || process.env.STRATUM_HOST || '127.0.0.1')
  .option('--local', 'Open the pure-local Web Studio (http://127.0.0.1:<port>) instead of https://app.shoken.app')
  .option('--cloud', 'Auto-open the hosted HTTPS Cloud Shell (https://app.shoken.app) [default]')
  .option('--domain <hostname>', 'Public local hostname for TLS URLs (e.g. local.shoken.app)', process.env.SHOKEN_DOMAIN || '')
  .option('--tls-cert <file>', 'PEM certificate path to serve local HTTPS directly', process.env.SHOKEN_TLS_CERT || '')
  .option('--tls-key <file>', 'PEM private key path to serve local HTTPS directly', process.env.SHOKEN_TLS_KEY || '')
  .option('--no-open', 'Do not auto-open browser')
  .action(
    async (opts: {
      port: string;
      host: string;
      local?: boolean;
      cloud?: boolean;
      domain?: string;
      tlsCert?: string;
      tlsKey?: string;
      open: boolean;
    }) => {
      const port = Number(opts.port) || 4390;
      const host = opts.host || '127.0.0.1';
      const pairingToken = process.env.SHOKEN_TOKEN?.trim() || `shk_${crypto.randomBytes(16).toString('hex')}`;
      const tlsCertPath = opts.tlsCert?.trim() || '';
      const tlsKeyPath = opts.tlsKey?.trim() || '';
      if (Boolean(tlsCertPath) !== Boolean(tlsKeyPath)) {
        console.error('[shoken] Both --tls-cert and --tls-key are required to enable local HTTPS.');
        process.exit(1);
      }
      const useTls = Boolean(tlsCertPath && tlsKeyPath);
      const protocol: 'http' | 'https' = useTls ? 'https' : 'http';
      const inferredDomain =
        opts.domain?.trim() ||
        (useTls && /local\.shoken\.app/i.test(tlsCertPath) ? 'local.shoken.app' : '');
      const displayHost = inferredDomain || host;
      const portSuffix = (protocol === 'https' && port === 443) || (protocol === 'http' && port === 80) ? '' : `:${port}`;
      const useCloudShell = opts.cloud ? true : !opts.local && !useTls;

      const app = await createShokenApp();
      const httpApp = createHttpApp(app, {
        pairingToken,
        host: displayHost,
        port,
        protocol,
      });

      const onListening = () => {
        const localUrl = `${protocol}://${displayHost}${portSuffix}`;
        const cloudUrl = `https://app.shoken.app/#token=${encodeURIComponent(pairingToken)}&port=${port}`;
        const statuses = app.mcp.listStatuses();
        const toolCount = app.mcp.listAllTools().length;
        const docCount = app.rag.listDocuments().length;
        const memCount = app.memory.listMemories().length;

        console.log('');
        console.log('  SHOKEN (所見) // Findings-First Agent Harness Studio v0.4.7');
        console.log('  ────────────────────────────────────────────────────────────');
        console.log(`  Launch Mode  : ${useCloudShell ? 'Cloud Shell (default, pass --local for pure localhost)' : useTls ? 'Local HTTPS (custom TLS certificate)' : 'Pure Local (--local)'}`);
        console.log(`  Local Studio : ${localUrl}`);
        console.log(`  Cloud Shell  : ${cloudUrl}`);
        console.log('  GitHub       : https://github.com/TheSorry404/shoken');
        console.log(`  Provider     : ${app.getProviderConfig().provider} (${app.getProviderConfig().model})`);
        console.log(`  MCP Servers  : ${statuses.filter((s) => s.connected).length}/${statuses.length} connected (${toolCount} tools)`);
        console.log(`  Hybrid RAG   : ${docCount} indexed document(s) (SQLite FTS5 BM25 + Vector RRF)`);
        console.log(`  Memory Gate  : ${memCount} memory entries across 3 tiers`);
        console.log('  ────────────────────────────────────────────────────────────');
        console.log('  Press Ctrl+C to shut down cleanly.\n');

        if (opts.open) {
          openBrowser(useCloudShell ? cloudUrl : localUrl);
        }
      };

      const server = useTls
        ? serve(
            {
              fetch: httpApp.fetch,
              port,
              hostname: host,
              createServer: createHttpsServer,
              serverOptions: {
                cert: fs.readFileSync(path.resolve(tlsCertPath)),
                key: fs.readFileSync(path.resolve(tlsKeyPath)),
              },
            },
            onListening
          )
        : serve({ fetch: httpApp.fetch, port, hostname: host }, onListening);

      if ('requestTimeout' in server) {
        (server as { requestTimeout: number }).requestTimeout = 0;
      }

      const shutdown = () => {
        console.log('\n[shoken] Shutting down MCP servers and SQLite database...');
        app.close();
        server.close(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    }
  );

program
  .command('run <prompt>')
  .description('Execute a single agent run headlessly from the CLI with step trace')
  .option('--no-rag', 'Disable Hybrid RAG retrieval')
  .option('--no-memory', 'Disable Verifier-Gated Memory')
  .option('--auto-approve', 'Auto-approve HITL write/external actions')
  .action(async (prompt: string, opts: { rag: boolean; memory: boolean; autoApprove?: boolean }) => {
    const app = await createShokenApp();
    try {
      const run = app.runtime.startRun({
        prompt,
        options: {
          enableRag: opts.rag,
          enableMemory: opts.memory,
          strictPolicy: true,
          maxSteps: 10,
        },
        autoApproveHitl: Boolean(opts.autoApprove),
      });

      const unsub = app.runtime.subscribe(run.id, (ev) => {
        if (ev.type === 'step.added') {
          const step = ev.payload as { stepIndex: number; kind: string; title: string; latencyMs: number };
          console.log(`  [#${step.stepIndex}] [${step.kind.toUpperCase()}] ${step.title} (${step.latencyMs}ms)`);
        }
      });

      const finished = await app.runtime.awaitRun(run.id);
      unsub();

      console.log('\n──────────────────── FINAL OUTPUT ────────────────────');
      console.log(finished.finalOutput || finished.error || '(no output)');
      console.log('──────────────────────────────────────────────────────');
      console.log(`Run ID: ${finished.id} | Status: ${finished.status} | Tokens: ${finished.totalTokens} | Latency: ${finished.latencyMs}ms`);
    } finally {
      app.close();
    }
  });

program
  .command('eval')
  .description('Run the built-in golden Agent Harness evaluation suite (CI-ready exit code)')
  .option('-s, --suite <suite>', 'Eval suite: all | core | long_horizon', 'all')
  .option('-f, --format <format>', 'Output format: text | json | markdown | junit', 'text')
  .option('-o, --output <file>', 'Write formatted report to file path')
  .action(async (opts: { suite: string; format: string; output?: string }) => {
    const app = await createShokenApp();
    try {
      const suite =
        opts.suite === 'core' || opts.suite === 'long_horizon' ? opts.suite : 'all';
      const result = await app.evalRunner.runSuite(undefined, suite);

      let formatted = '';
      if (opts.format === 'json') {
        formatted = JSON.stringify(result, null, 2);
      } else if (opts.format === 'markdown') {
        const rows = result.results
          .map(
            (r) =>
              `| ${r.passed ? 'PASS' : 'FAIL'} | \`${r.caseId}\` | ${r.name} | ${Math.round(r.score * 100)}% | ${r.latencyMs}ms | ${r.totalTokens} |`
          )
          .join('\n');
        formatted = [
          `## Shoken Eval Report (${suite})`,
          ``,
          `- **Model**: \`${result.model}\` (${result.provider})`,
          `- **Pass Rate**: **${result.passedCases}/${result.totalCases} (${Math.round(result.passRate * 100)}%)**`,
          `- **Avg Latency**: ${result.avgLatencyMs}ms | **Total Tokens**: ${result.totalTokens}`,
          ``,
          `| Status | Case | Name | Score | Latency | Tokens |`,
          `| :--- | :--- | :--- | ---: | ---: | ---: |`,
          rows,
        ].join('\n');
      } else if (opts.format === 'junit') {
        const esc = (s: string) =>
          s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const casesXml = result.results
          .map((r) => {
            const failedChecks = r.checks.filter((c) => !c.passed);
            const failureTag =
              failedChecks.length > 0
                ? `<failure message="${esc(failedChecks.map((c) => `${c.name}: ${c.detail}`).join('; '))}" />`
                : '';
            return `  <testcase classname="shoken.eval.${esc(r.category)}" name="${esc(r.caseId)}" time="${(r.latencyMs / 1000).toFixed(3)}">${failureTag}</testcase>`;
          })
          .join('\n');
        formatted = [
          `<?xml version="1.0" encoding="UTF-8"?>`,
          `<testsuite name="Shoken Eval (${suite})" tests="${result.totalCases}" failures="${result.totalCases - result.passedCases}">`,
          casesXml,
          `</testsuite>`,
        ].join('\n');
      } else {
        const lines: string[] = [
          `\n[shoken eval] Suite: ${suite} | Model: ${result.model}\n`,
        ];
        for (const r of result.results) {
          const badge = r.passed ? 'PASS' : 'FAIL';
          lines.push(`  [${badge}] ${r.caseId.padEnd(28)} | ${r.name} (${r.latencyMs}ms, ${r.totalTokens} tok)`);
          for (const chk of r.checks) {
            lines.push(`         ${chk.passed ? '✓' : '✗'} ${chk.name}: ${chk.detail}`);
          }
        }
        lines.push('\n  ────────────────────────────────────────────────────────');
        lines.push(
          `  Pass Rate: ${result.passedCases}/${result.totalCases} (${Math.round(result.passRate * 100)}%) | Avg Latency: ${result.avgLatencyMs}ms | Total Tokens: ${result.totalTokens}`
        );
        lines.push('  ────────────────────────────────────────────────────────\n');
        formatted = lines.join('\n');
      }

      if (opts.output) {
        fs.mkdirSync(path.dirname(path.resolve(opts.output)), { recursive: true });
        fs.writeFileSync(path.resolve(opts.output), formatted, 'utf8');
      }
      console.log(formatted);

      if (result.passedCases < result.totalCases) {
        process.exitCode = 1;
      }
    } finally {
      app.close();
    }
  });

program
  .command('ingest <targetPath>')
  .description('Ingest a local file or directory into the Shoken Hybrid RAG index')
  .action(async (targetPath: string) => {
    const app = await createShokenApp();
    try {
      const resolved = path.resolve(targetPath);
      if (!fs.existsSync(resolved)) {
        console.error(`Path not found: ${resolved}`);
        process.exitCode = 1;
        return;
      }
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        const docs = await app.rag.ingestDirectory(resolved);
        console.log(`Indexed ${docs.length} document(s) from ${resolved}`);
      } else {
        const content = fs.readFileSync(resolved, 'utf8');
        const doc = await app.rag.ingestText({
          title: path.basename(resolved),
          sourcePath: resolved,
          content,
        });
        console.log(`Indexed "${doc.title}" (${doc.chunkCount} chunks, ${doc.tokenCount} tokens)`);
      }
    } finally {
      app.close();
    }
  });

program
  .command('mcp')
  .description('Inspect connected MCP servers and discovered JSON-RPC tools')
  .action(async () => {
    const app = await createShokenApp();
    try {
      const statuses = app.mcp.listStatuses();
      console.log('');
      for (const s of statuses) {
        console.log(`  ${s.connected ? '●' : '○'} ${s.config.name} (${s.config.id}) [${s.config.transport}] ${s.latencyMs != null ? `${s.latencyMs}ms` : ''}`);
        for (const t of s.tools) {
          console.log(`      - ${t.qualifiedName} [${t.riskTier}] — ${t.description}`);
        }
      }
      console.log('');
    } finally {
      app.close();
    }
  });

program
  .command('skills')
  .description('List discovered Agent Skills (SKILL.md) or test hybrid skill retrieval')
  .option('-s, --search <query>', 'Run hybrid skill retrieval against the skill library')
  .action(async (opts: { search?: string }) => {
    const app = await createShokenApp();
    try {
      if (opts.search) {
        const matches = await app.skills.searchSkills(opts.search, { topK: 6 });
        console.log(`\n[shoken skills] Query: "${opts.search}" (${matches.length} candidate(s))\n`);
        for (const m of matches) {
          console.log(
            `  ${m.compositeScore.toFixed(3)}  ${m.skill.name.padEnd(30)} [${m.skill.source}] lex=${m.lexicalScore} vec=${m.vectorScore} trig=${m.triggerBoost}`
          );
          if (m.matchedSignals.length > 0) {
            console.log(`         signals: ${m.matchedSignals.join(', ')}`);
          }
          console.log(`         ${m.skill.description}`);
        }
        console.log('');
      } else {
        const skills = app.skills.listSkills();
        console.log(`\n[shoken skills] Discovered ${skills.length} skill(s)\n`);
        for (const s of skills) {
          const badge = s.enabled ? '●' : '○';
          const pin = s.pinned ? ' [pinned]' : '';
          const sec = s.securityStatus !== 'clean' ? ` [${s.securityStatus}]` : '';
          const resCount = s.resources.length > 0 ? ` (${s.resources.length} L3 ref)` : '';
          console.log(`  ${badge} ${s.name.padEnd(30)} [${s.source}]${pin}${sec}${resCount} ~${s.tokenCount} tok`);
          console.log(`      ${s.description}`);
        }
        console.log('');
      }
    } finally {
      app.close();
    }
  });

program.parse();
