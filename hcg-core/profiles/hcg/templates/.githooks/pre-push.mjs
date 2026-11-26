#!/usr/bin/env node
// .githooks/pre-push.mjs — hcg-core 가 렌더한 푸시 전 검증 게이트.
//
// 세션의 수기 검증(완료 보고)과 "기계의 재검증"을 이중화한다: 보고가 틀려도, 사람이
// 에이전트 없이 직접 푸시해도 여기서 잡힌다. push-to-main CI 는 푸시가 **끝난 뒤** 돌아
// 알림일 뿐이지만(브랜치 보호가 없으면), 이 훅은 실패하면 푸시 자체를 막는다.
//
// 비용은 조건부다 — 해당하지 않으면 0:
//   · 앱({{APP_DIR}}/)·계약(contracts/)을 건드리지 않은 푸시  → 전부 건너뜀
//   · Prisma 스키마·마이그레이션을 건드린 푸시에서만          → 스키마 검사 추가
//   · 브랜치 삭제 푸시                                         → 건너뜀
//
// 스키마 드리프트 검사(migrate diff)는 Prisma 7 에서 shadow DB 가 필요하다.
// SHADOW_DATABASE_URL 이 없거나 DB 에 닿지 못하면 **경고만 하고 통과**시킨다 —
// 검사할 수 없는 것과 어긋난 것은 다르다. 어긋남이 확인되면(종료 코드 2) 막는다.
//
// 우회: git push --no-verify (의도적일 때만).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_DIR = "{{APP_DIR}}";

const ZERO_SHA = /^0+$/;

// ── 순수 로직 (테스트 대상) ────────────────────────────────────────────────────

/** git 이 stdin 으로 주는 `<local ref> <local sha> <remote ref> <remote sha>` 줄들. */
export function parseRefs(stdinText) {
  return String(stdinText ?? "")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((p) => p.length === 4)
    .map(([localRef, localSha, remoteRef, remoteSha]) => ({ localRef, localSha, remoteRef, remoteSha }));
}

/** 삭제 푸시의 local sha 는 0 이다 — 검증할 코드가 없다. */
export function pushedRefs(refs) {
  return refs.filter((r) => !ZERO_SHA.test(r.localSha));
}

/** 앱 검증이 의미를 갖는 변경인가. `paths === null` 은 "알 수 없음" → 돌린다. */
export function touchesApp(paths, appDir = APP_DIR) {
  if (paths === null) return true;
  return paths.some((p) => p.startsWith(`${appDir}/`) || p.startsWith("contracts/"));
}

/**
 * 스키마 검사가 필요한 변경인가. **schema.prisma 를 반드시 포함한다** — 이 검사가 잡으려는
 * 것은 "스키마만 고치고 마이그레이션을 안 만든" 경우이고, 그때 마이그레이션 파일은 안 바뀐다.
 */
export function touchesSchema(paths, appDir = APP_DIR) {
  if (paths === null) return true;
  return paths.some((p) => p.startsWith(`${appDir}/prisma/`) || p === `${appDir}/prisma.config.ts`);
}

/** `prisma migrate diff --exit-code`: 0 = 일치 · 2 = 어긋남 · 그 밖 = 검사 불가(DB 미연결 등). */
export function driftVerdict(exitCode) {
  if (exitCode === 0) return "in-sync";
  if (exitCode === 2) return "drift";
  return "unknown";
}

/** .env 본문에서 키 하나의 값. 없으면 "". (따옴표 제거, 주석 줄 무시) */
export function readEnvValue(envText, key) {
  for (const raw of String(envText ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m && m[1] === key) return m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return "";
}

/** package.json 의 scripts 에 그 이름이 있는가 — 없는 스크립트를 돌려 푸시를 막지 않는다. */
export function hasScript(pkg, name) {
  return Boolean(pkg && pkg.scripts && typeof pkg.scripts[name] === "string" && pkg.scripts[name] !== "");
}

// ── IO ────────────────────────────────────────────────────────────────────────

const say = (s) => process.stderr.write(`${s}\n`);

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

/** 이번 푸시가 보내는 변경 경로(저장소 루트 기준). 하나라도 판별 못 하면 null. */
function changedPaths(refs, root) {
  const out = new Set();
  for (const r of refs) {
    const listed = ZERO_SHA.test(r.remoteSha)
      // 새 브랜치: 어느 리모트에도 없는 커밋들이 건드린 파일
      ? git(["log", "--name-only", "--pretty=format:", r.localSha, "--not", "--remotes"], root)
      : git(["diff", "--name-only", `${r.remoteSha}..${r.localSha}`], root);
    if (listed === null) return null; // 리모트 커밋이 로컬에 없음 등
    for (const p of listed.split("\n")) if (p.trim()) out.add(p.trim());
  }
  return [...out];
}

function run(label, command, cwd) {
  const started = Date.now();
  say(`[pre-push] ▶ ${label} — ${command}`);
  const r = spawnSync(command, { cwd, stdio: ["ignore", 2, 2], shell: true });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const ok = r.status === 0;
  say(`[pre-push] ${ok ? "✓" : "✗"} ${label} (${secs}s)`);
  return ok;
}

function checkSchema(appAbs) {
  if (!run("스키마 유효성", "npx prisma validate", appAbs)) return false;

  let shadow = process.env.SHADOW_DATABASE_URL || "";
  if (!shadow) {
    try { shadow = readEnvValue(readFileSync(path.join(appAbs, ".env"), "utf8"), "SHADOW_DATABASE_URL"); }
    catch { /* .env 없음 */ }
  }
  if (!shadow) {
    say("[pre-push] ⚠ 스키마↔마이그레이션 드리프트 검사를 건너뜁니다 — SHADOW_DATABASE_URL 미설정.");
    say(`           ${APP_DIR}/.env 에 빈 DB 를 가리키는 SHADOW_DATABASE_URL 을 두면 다음부터 검사합니다.`);
    return true;
  }

  // 첫 마이그레이션 전이면 빈 디렉터리(+락 파일)와 비교한다 — 작업 트리에는 쓰지 않는다.
  let migrations = "prisma/migrations";
  let scratch = null;
  if (!existsSync(path.join(appAbs, migrations))) {
    scratch = mkdtempSync(path.join(tmpdir(), "hcg-prepush-"));
    writeFileSync(path.join(scratch, "migration_lock.toml"), 'provider = "mysql"\n', "utf8");
    migrations = scratch;
  }
  say("[pre-push] ▶ 스키마 드리프트 — prisma migrate diff");
  const r = spawnSync(
    `npx prisma migrate diff --from-migrations "${migrations}" --to-schema prisma/schema.prisma --exit-code`,
    { cwd: appAbs, encoding: "utf8", shell: true, env: { ...process.env, SHADOW_DATABASE_URL: shadow } },
  );
  if (scratch) rmSync(scratch, { recursive: true, force: true });

  const verdict = driftVerdict(r.status);
  if (verdict === "in-sync") { say("[pre-push] ✓ 스키마 드리프트 없음"); return true; }
  if (verdict === "drift") {
    say("[pre-push] ✗ schema.prisma 와 마이그레이션이 어긋납니다:");
    say(String(r.stdout ?? "").trim());
    say("           `npx prisma migrate dev` 로 마이그레이션을 만들어 함께 커밋하세요.");
    return false;
  }
  say("[pre-push] ⚠ 스키마 드리프트를 검사하지 못했습니다(shadow DB 미연결 등) — 통과시킵니다:");
  say(`           ${String(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join("\n           ")}`);
  return true;
}

export function main(stdinText) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const refs = pushedRefs(parseRefs(stdinText));
  if (refs.length === 0) return 0; // 삭제 전용 푸시, 또는 보낼 것이 없음

  const paths = changedPaths(refs, root);
  if (!touchesApp(paths)) {
    say(`[pre-push] ${APP_DIR}/ · contracts/ 변경 없음 — 검증 건너뜀`);
    return 0;
  }

  const appAbs = path.join(root, APP_DIR);
  let pkg;
  try { pkg = JSON.parse(readFileSync(path.join(appAbs, "package.json"), "utf8")); }
  catch { say(`[pre-push] ${APP_DIR}/package.json 없음 — 검증 건너뜀`); return 0; }
  if (!existsSync(path.join(appAbs, "node_modules"))) {
    say(`[pre-push] ✗ 의존성이 설치되지 않아 검증할 수 없습니다 — \`cd ${APP_DIR} && npm install\` 후 다시 푸시하세요.`);
    return 1;
  }

  const steps = [];
  if (hasScript(pkg, "lint")) steps.push(["린트", "npm run lint"]);
  if (existsSync(path.join(appAbs, "tsconfig.json"))) steps.push(["타입", "npx tsc --noEmit"]);
  if (hasScript(pkg, "test")) steps.push(["테스트", "npm test"]);
  if (hasScript(pkg, "build")) steps.push(["빌드", "npm run build"]);

  for (const [label, command] of steps) {
    if (!run(label, command, appAbs)) {
      say(`[pre-push] 푸시를 막았습니다 — '${label}' 실패. 고친 뒤 다시 푸시하세요.`);
      return 1;
    }
  }
  if (touchesSchema(paths) && existsSync(path.join(appAbs, "prisma", "schema.prisma"))) {
    if (!checkSchema(appAbs)) {
      say("[pre-push] 푸시를 막았습니다 — 스키마 검사 실패.");
      return 1;
    }
  }
  say("[pre-push] 통과");
  return 0;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  let stdinText = "";
  try { stdinText = readFileSync(0, "utf8"); } catch { /* stdin 없음 */ }
  process.exit(main(stdinText));
}
