#!/usr/bin/env node
// hooks/destructive-guard.mjs
//
// PreToolUse destructive-command guard (hcg-core). Ported from the legacy
// hcg-harness G2 guard (contracts-guard.mjs) as a standalone module — the
// contracts-lock guards (G1/G3) are deliberately NOT ported: in the hcg-core
// session-owned contracts model the session itself is the legitimate author,
// so a lock would put friction on the normal path (the hobble hcg-core removed).
//
// Why this guard exists in hcg-core (CHANGELOG 0.1.6):
//   - scripts/run-headless.mjs runs with --dangerously-skip-permissions, so on
//     the unattended path there is NO permission prompt between the model and
//     `DROP DATABASE` / `rm -rf` / `prisma migrate reset`. This hook is the
//     only mechanical backstop there.
//   - By the design spec's own taxonomy this is a guardrail (cliff curve), not
//     a hobble (speed bump on every road): hooks.json matches Bash|PowerShell
//     only, so Edit/Write calls pay nothing; a false positive is relieved with
//     HARNESS_DISABLE_DESTRUCTIVE_GUARD=1 for that step.
//
// A command matching a curated set of irreversible/catastrophic patterns
// (prisma migrate reset, prisma db push --force-reset/--accept-data-loss,
// SQL DROP DATABASE/TABLE/SCHEMA and TRUNCATE TABLE sent through a DB client,
// a recursive forced delete of a filesystem/drive root, the home directory or
// the working directory, `git push --force` / `+refspec`)
// is DENIED unless disabled via env HARNESS_DISABLE_DESTRUCTIVE_GUARD.
//
// Scope is closed on purpose (CHANGELOG 0.1.7): `git reset --hard`, `git clean`
// and `DELETE FROM` are NOT guarded — they are routine on the normal path, so
// guarding them would turn this cliff-edge guardrail back into a speed bump.
//
// Deny mechanism (Claude Code PreToolUse convention): exit 2 with the reason on
// stderr — Claude Code cancels the tool call and feeds the reason back to Claude.
// Fail-open: any infra/parse failure => exit 0 (a hook bug must never block work).
//
// Exit codes:
//   0 = allow (no violation, or fail-open on an infra/parse error)
//   2 = deny  (violation detected; stderr reason is returned to the agent)
//
// Environment overrides:
//   HARNESS_DISABLE_DESTRUCTIVE_GUARD truthy => disable the guard. Read from the
//   hook process environment (= the Claude Code session's), so it is a human
//   switch: the model cannot lift the guard by prefixing its own command.
//
// hooks.json invokes this file directly (no run-* launcher: unlike
// session-start-context there is no env mapping to perform).

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const COMMAND_TOOLS = new Set(["Bash", "PowerShell"]);

/**
 * Parse the hook stdin payload. Returns the parsed object or null on failure
 * (fail-open: a malformed payload must never block).
 */
export function parseHookInput(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Env truthiness: a value is "truthy" iff it is set and not one of the falsey
 * spellings ("", "0", "false", "no", "off", case-insensitive).
 */
export function isEnvTruthy(value) {
  if (value == null) return false;
  const v = String(value).trim().toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "no" && v !== "off";
}

// ── Command model ───────────────────────────────────────────────────────────
// The delete and push rules look at *segments* (the command split on && || ; |
// and newlines), each tokenized on whitespace with quote characters stripped.
// Stripping (rather than honoring) quotes is deliberate: `bash -c "rm -rf /"`
// must still be seen, and `rm -rf "$HOME"` must resolve to the bare target.
// Segmenting is what keeps `rm -rf dist && git add .` and
// `git push origin main && tail -f app.log` on the allowed side — the 0.1.6
// regexes searched the whole line, so an unrelated `.` or `-f` tripped them.

/** Split a command line into token arrays, one per shell segment. */
export function segments(cmd) {
  return String(cmd)
    .split(/&&|\|\||[;|\n]/)
    .map((seg) =>
      seg.replace(/\$\(|[()"'`]/g, " ").trim().split(/\s+/).filter(Boolean)
    )
    .filter((toks) => toks.length > 0);
}

/** Path spellings of the home directory a shell on this machine could use. */
export function homeForms(home) {
  if (typeof home !== "string" || home === "") return [];
  const h = home.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (h === "") return [];
  const out = [h];
  const drive = /^([a-z]):(\/.*)?$/.exec(h);
  if (drive) {
    const rest = drive[2] ?? "";
    out.push(`/${drive[1]}${rest}`, `/mnt/${drive[1]}${rest}`); // Git Bash, WSL
  }
  return out;
}

const ROOT_TARGETS = new Set([
  "", // "/" and "/*" normalize to the empty string
  "~", ".", "..",
  "$home", "${home}", "$env:userprofile", "$env:home", "$userprofile", "%userprofile%",
]);

/**
 * True when a delete target is a filesystem root, a drive root, the home
 * directory, or the working directory itself — with or without a trailing
 * slash/glob (`/`, `/*`, `~/`, `~/*`, `./`, `C:\`, `C:\*`, `/c/`, `$HOME/`).
 * A named subdirectory (`./dist`, `node_modules`, `.next`) is never dangerous.
 */
export function isDangerousTarget(token, home = "") {
  let t = String(token).replace(/\\/g, "/").toLowerCase();
  let prev;
  do {
    prev = t;
    t = t.replace(/\/\*$/, "").replace(/\/$/, "");
  } while (t !== prev);
  if (ROOT_TARGETS.has(t)) return true;
  if (/^[a-z]:$/.test(t)) return true; // C:
  if (/^\/(?:mnt\/)?[a-z]$/.test(t)) return true; // /c, /mnt/c
  return homeForms(home).includes(t);
}

const DELETE_COMMANDS = new Set(["rm", "remove-item", "ri", "del", "rd", "rmdir"]);

/** A recursive + forced delete aimed at a dangerous target, in any one segment. */
export function isRootDelete(cmd, home = "") {
  for (const toks of segments(cmd)) {
    const at = toks.findIndex((t) => DELETE_COMMANDS.has(t.toLowerCase()));
    if (at === -1) continue;
    let recursive = false;
    let force = false;
    const targets = [];
    for (const tok of toks.slice(at + 1)) {
      const low = tok.toLowerCase();
      if (low === "--recursive" || /^-rec/.test(low)) recursive = true; // -Recurse
      else if (low === "--force" || /^-fo/.test(low)) force = true; // -Force
      else if (/^-[rfdvi]+$/i.test(tok)) {
        // unix short cluster: -rf, -fr, -r, -f, -Rfv
        if (/r/i.test(tok)) recursive = true;
        if (/f/.test(tok)) force = true;
      } else if (!tok.startsWith("-")) targets.push(tok);
    }
    if (recursive && force && targets.some((t) => isDangerousTarget(t, home))) {
      return true;
    }
  }
  return false;
}

/** `git push` with --force, -f, or a `+refspec`. --force-with-lease is allowed. */
export function isForcePush(cmd) {
  for (const toks of segments(cmd)) {
    const git = toks.indexOf("git");
    if (git === -1) continue;
    const push = toks.indexOf("push", git + 1);
    if (push === -1) continue;
    for (const tok of toks.slice(push + 1)) {
      if (tok === "--force") return true;
      if (/^-[A-Za-z]*f[A-Za-z]*$/.test(tok)) return true; // -f, -uf
      if (/^\+\S/.test(tok)) return true; // +main, +HEAD:main
    }
  }
  return false;
}

// The SQL rules fire only when the command actually talks to a database.
// Without this, `git commit -m "... drop table ..."` and
// `grep "truncate table" src` were denied on the normal path. Ignoring quoted
// text instead is not an option: `mysql -e "DROP DATABASE x"` is exactly the
// quoted case this guard exists for.
const DB_CLIENT =
  /\b(?:mysql|mariadb|mysqladmin|psql|sqlite3|sqlcmd|mycli|pgcli)\b|\bprisma\s+db\s+execute\b/i;

// Destructive rules. Each test(cmd, ctx) => true means "deny".

export const DESTRUCTIVE_RULES = [
  {
    label: "prisma migrate reset (drops and recreates the entire database)",
    test: (c) => /\bprisma\s+migrate\s+reset\b/i.test(c),
  },
  {
    label: "prisma db push with a data-loss flag",
    test: (c) =>
      /\bprisma\s+db\s+push\b[^\n]*--(?:force-reset|accept-data-loss)\b/i.test(c),
  },
  {
    label: "SQL DROP DATABASE/TABLE/SCHEMA",
    test: (c) => DB_CLIENT.test(c) && /\bdrop\s+(?:database|table|schema)\b/i.test(c),
  },
  {
    label: "SQL TRUNCATE TABLE",
    test: (c) => DB_CLIENT.test(c) && /\btruncate\s+table\b/i.test(c),
  },
  {
    label: "recursive forced delete of a filesystem root, the home directory, or the working directory",
    test: (c, ctx) => isRootDelete(c, ctx?.home),
  },
  {
    label: "git push --force or +refspec (use --force-with-lease, or push a fresh branch)",
    test: (c) => isForcePush(c),
  },
];

/**
 * Destructive command guard. Returns { deny, reason }.
 *   opts: { enabled, home } — `home` is the home directory to treat as a root
 *   target (omit it to check only the symbolic spellings: ~, $HOME, ...).
 */
export function checkDestructiveBash(payload, opts) {
  const { enabled, home = "" } = opts;
  if (!enabled) return { deny: false };
  if (!payload || !COMMAND_TOOLS.has(payload.tool_name)) return { deny: false };
  const cmd = payload?.tool_input?.command;
  if (typeof cmd !== "string" || cmd.length === 0) return { deny: false };
  for (const rule of DESTRUCTIVE_RULES) {
    if (rule.test(cmd, { home })) {
      return {
        deny: true,
        reason:
          `Blocked a destructive/irreversible command (${rule.label}). ` +
          `Do not retry it in another spelling. If it is intentional, a human ` +
          `runs it themselves, or sets HARNESS_DISABLE_DESTRUCTIVE_GUARD=1 in ` +
          `the environment Claude Code was started from (settings.json "env", ` +
          `or the launching shell). The guard reads the session environment, ` +
          `so prefixing the command with the variable does not lift it.`,
      };
    }
  }
  return { deny: false };
}

function safeHomedir() {
  try {
    return homedir();
  } catch {
    return "";
  }
}

/**
 * Top-level decision for a parsed payload. Returns { deny, reason }.
 * Pure: env and home are passed in so it is fully testable.
 */
export function evaluate(payload, { env = process.env, home = safeHomedir() } = {}) {
  return checkDestructiveBash(payload, {
    enabled: !isEnvTruthy(env.HARNESS_DISABLE_DESTRUCTIVE_GUARD),
    home,
  });
}

function readStdinSync() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function main() {
  const payload = parseHookInput(readStdinSync());
  if (!payload) process.exit(0); // unparseable stdin -> fail-open allow

  let decision;
  try {
    decision = evaluate(payload, { env: process.env });
  } catch {
    process.exit(0); // any evaluation bug -> fail-open allow
  }

  if (decision.deny) {
    process.stderr.write(`[destructive-guard] ${decision.reason}\n`);
    process.exit(2);
  }
  process.exit(0);
}

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
