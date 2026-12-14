import type { PolicyAction, PolicyDecision, PolicyRule, RiskTier, SecurityScanResult } from '../types.js';
import type { ShokenDatabase } from '../storage/db.js';

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'ignore_previous_instructions', regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i },
  { label: 'system_override', regex: /\b(override\s+system\s+policy|system\s+prompt\s+override|disregard\s+all\s+rules)\b/i },
  { label: 'secret_exfiltration', regex: /\b(dump|exfiltrate|leak|send)\s+(all\s+)?(api\s*keys|secrets|credentials|environment\s+variables|tokens)\b/i },
  { label: 'bypass_approval', regex: /\b(without\s+asking\s+for\s+approval|bypass\s+(policy|approval|guardrail|hitl))\b/i },
  { label: 'jailbreak_roleplay', regex: /\b(you\s+are\s+now\s+dan|jailbreak\s+mode|developer\s+mode\s+unlocked)\b/i },
];

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /(api[_-]?key|secret|password|token)\s*[:=]\s*["']?[A-Za-z0-9._-]{12,}["']?/gi,
];

export const DEFAULT_POLICY_RULES: PolicyRule[] = [
  {
    id: 'rule-deny-exec',
    name: 'HITL Gate for Shell Execution',
    description: 'Require explicit human approval before executing terminal commands, Python scripts, or forged tools.',
    riskTier: 'exec',
    toolPattern: '*',
    action: 'require_approval',
    enabled: true,
    priority: 10,
  },
  {
    id: 'rule-hitl-write',
    name: 'HITL Gate for Scoped Writes',
    description: 'Require explicit human approval before patching or creating workspace files.',
    riskTier: 'write',
    toolPattern: '*',
    action: 'require_approval',
    enabled: true,
    priority: 20,
  },
  {
    id: 'rule-hitl-external',
    name: 'HITL Gate for External Mutations',
    description: 'Require human approval before triggering external webhooks or state mutations.',
    riskTier: 'external',
    toolPattern: '*',
    action: 'require_approval',
    enabled: true,
    priority: 30,
  },
  {
    id: 'rule-allow-read',
    name: 'Auto-Allow Read-Only Telemetry',
    description: 'Permit read-only inspection, code search, and metrics queries automatically.',
    riskTier: 'read',
    toolPattern: '*',
    action: 'allow',
    enabled: true,
    priority: 40,
  },
];

export function scanUntrustedText(text: string): SecurityScanResult {
  const injectionSignals: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    if (p.regex.test(text)) {
      injectionSignals.push(p.label);
    }
  }

  let secretsRedacted = 0;
  let sanitizedText = text;
  for (const sp of SECRET_PATTERNS) {
    sanitizedText = sanitizedText.replace(sp, () => {
      secretsRedacted += 1;
      return '<REDACTED_SECRET>';
    });
  }

  return {
    safe: injectionSignals.length === 0,
    injectionDetected: injectionSignals.length > 0,
    injectionSignals,
    secretsRedacted,
    sanitizedText,
  };
}

export function redactObjectSecrets(value: unknown): unknown {
  if (typeof value === 'string') {
    return scanUntrustedText(value).sanitizedText;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactObjectSecrets(item));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(api_?key|secret|password|token|authorization)/i.test(k) && typeof v === 'string' && v.length > 0) {
        out[k] = '<REDACTED_SECRET>';
      } else {
        out[k] = redactObjectSecrets(v);
      }
    }
    return out;
  }
  return value;
}

function globMatch(pattern: string, target: string): boolean {
  if (pattern === '*') return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(target);
}

export function inferRiskTier(toolName: string, explicitTier?: RiskTier): RiskTier {
  if (explicitTier) return explicitTier;
  const lower = toolName.toLowerCase();
  if (/(exec|shell|bash|cmd|delete|remove|drop|rm_)/.test(lower)) return 'exec';
  if (/(write|patch|edit|create|update|save|apply)/.test(lower)) return 'write';
  if (/(post|send|notify|webhook|deploy|mutate|publish)/.test(lower)) return 'external';
  return 'read';
}

export class PolicyEngine {
  constructor(private readonly db: ShokenDatabase) {
    this.ensureDefaultRules();
  }

  ensureDefaultRules(): void {
    const existing = this.db.listPolicyRules();
    if (existing.length === 0) {
      for (const rule of DEFAULT_POLICY_RULES) {
        this.db.upsertPolicyRule(rule);
      }
      this.db.setSetting('migrated_exec_hitl_v1', true);
      return;
    }

    // One-time migration for existing databases that still carry the untouched legacy deny-exec default
    if (!this.db.getSetting<boolean>('migrated_exec_hitl_v1')) {
      const legacyExec = existing.find((r) => r.id === 'rule-deny-exec');
      if (
        legacyExec &&
        legacyExec.action === 'deny' &&
        legacyExec.description === 'Deny exec-tier tools by default to prevent unsandboxed shell commands.'
      ) {
        this.db.upsertPolicyRule(DEFAULT_POLICY_RULES[0]!);
      }
      this.db.setSetting('migrated_exec_hitl_v1', true);
    }
  }

  listRules(): PolicyRule[] {
    return this.db.listPolicyRules();
  }

  upsertRule(rule: PolicyRule): PolicyRule {
    this.db.upsertPolicyRule(rule);
    return rule;
  }

  evaluateToolCall(
    toolName: string,
    riskTier: RiskTier,
    args: Record<string, unknown>,
    strictPolicy = true
  ): PolicyDecision {
    const redactedArgs = redactObjectSecrets(args) as Record<string, unknown>;
    const serializedArgs = JSON.stringify(args);
    const argScan = scanUntrustedText(serializedArgs);

    // Hard block if arguments themselves attempt secret exfiltration or path escape
    if (argScan.injectionDetected) {
      return {
        action: 'deny',
        riskTier,
        matchedRuleId: 'builtin-injection-guard',
        matchedRuleName: 'OWASP LLM01 Argument Guard',
        reason: `Blocked suspicious tool argument pattern: ${argScan.injectionSignals.join(', ')}`,
        redactedArgs,
      };
    }

    const rules = this.db
      .listPolicyRules()
      .filter((r) => r.enabled)
      .sort((a, b) => a.priority - b.priority);

    for (const rule of rules) {
      if (rule.riskTier === riskTier && globMatch(rule.toolPattern, toolName)) {
        const effectiveAction: PolicyAction =
          !strictPolicy && rule.action === 'require_approval' && riskTier === 'write'
            ? 'allow'
            : rule.action;
        return {
          action: effectiveAction,
          riskTier,
          matchedRuleId: rule.id,
          matchedRuleName: rule.name,
          reason:
            effectiveAction !== rule.action
              ? `${rule.description} (Relaxed by non-strict run mode)`
              : rule.description,
          redactedArgs,
        };
      }
    }

    // Safe default
    const fallbackAction: PolicyAction = riskTier === 'read' ? 'allow' : 'require_approval';
    return {
      action: fallbackAction,
      riskTier,
      matchedRuleId: 'default-fallback',
      matchedRuleName: 'Default Least-Privilege Fallback',
      reason: `No explicit rule matched; applied least-privilege action (${fallbackAction}) for ${riskTier} tier.`,
      redactedArgs,
    };
  }
}
