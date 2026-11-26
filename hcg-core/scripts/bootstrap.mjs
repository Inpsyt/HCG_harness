#!/usr/bin/env node
// scripts/bootstrap.mjs — HCG harness 생성/재적용 엔진 (--mode init|upgrade)
// 순수 헬퍼 export + IO + main(). 신규 의존성 없음(node builtins만).
// fail-closed: 오류 시 부분 기록 없이 비-0 종료.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const NODE_FS = { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync, chmodSync };

/** 프로젝트명 → npm/디렉터리 안전 슬러그. 소문자·하이픈, 빈 결과는 "app". */
export function slugify(name) {
  const s = String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "app";
}

/** {{KEY}} 토큰을 치환. 미정의 토큰은 원문 유지. */
export function substituteTokens(text, tokens) {
  return String(text).replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, key) =>
    Object.prototype.hasOwnProperty.call(tokens, key) ? String(tokens[key]) : m
  );
}

/** CRLF/CR → LF. 해시·비교 전 정규화. */
export function normalizeForHash(text) {
  return String(text).replace(/\r\n?/g, "\n");
}

/** LF 정규화 후 sha256 hex. */
export function sha256(text) {
  return createHash("sha256").update(normalizeForHash(text), "utf8").digest("hex");
}

/** 최소 glob → anchored RegExp. 지원: ** (세그먼트 횡단), * (세그먼트 내). */
export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") { re += ".*"; i++; }
      else re += "[^/]*";
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${re}$`);
}

/** relPath(POSIX)가 userOwnedGlobs 중 하나라도 매칭하면 true. */
export function isUserOwned(relPath, userOwnedGlobs) {
  const globs = Array.isArray(userOwnedGlobs) ? userOwnedGlobs : [];
  return globs.some((g) => globToRegExp(g).test(relPath));
}

// ── Task 3: 프로파일 발견 · 로드 · 검증 ──────────────────────────────────────

const REQUIRED = {
  id: "string", label: "string", appDir: "string",
  setupCommands: "array", userOwnedGlobs: "array",
};

/** 누락/부적합 필드명 배열 반환 (빈 배열 = 유효). */
export function validateProfile(profile) {
  const missing = [];
  if (!profile || typeof profile !== "object") return Object.keys(REQUIRED);
  for (const [field, kind] of Object.entries(REQUIRED)) {
    const v = profile[field];
    const ok = kind === "array" ? Array.isArray(v) : typeof v === kind && v !== "";
    if (!ok) missing.push(field);
  }
  return missing;
}

/** 하위 디렉터리의 profile.json을 읽어 {id,label} 목록 반환. 손상 항목 건너뜀. */
export function discoverProfiles(profilesDir, fs = NODE_FS) {
  let entries;
  try { entries = fs.readdirSync(profilesDir, { withFileTypes: true }); }
  catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const file = path.join(profilesDir, e.name, "profile.json");
    try {
      const p = JSON.parse(fs.readFileSync(file, "utf8"));
      if (validateProfile(p).length === 0) out.push({ id: p.id, label: p.label });
    } catch { /* 손상 프로파일 건너뜀 */ }
  }
  return out;
}

/** 검증된 profile 객체 반환. 없거나 무효면 throw. */
export function loadProfile(profilesDir, id, fs = NODE_FS) {
  const file = path.join(profilesDir, id, "profile.json");
  if (!fs.existsSync(file)) throw new Error(`profile '${id}' not found at ${file}`);
  let p;
  try { p = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { throw new Error(`profile '${id}' is not valid JSON: ${e.message}`); }
  const missing = validateProfile(p);
  if (missing.length) throw new Error(`profile '${id}' missing/invalid fields: ${missing.join(", ")}`);
  return p;
}

// ── Task 4: 템플릿 walk + 프로파일 렌더 ─────────────────────────────────────

/** 백슬래시→슬래시, 중복 슬래시 축약, 선행 ./ 제거. */
export function toPosix(p) {
  return String(p).replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\.\//, "");
}

/** templatesDir 기준 상대경로를 보존하며 재귀 walk. (내부 헬퍼) */
function walkRel(rootDir, rel, fs) {
  const dir = rel ? path.join(rootDir, rel) : rootDir;
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkRel(rootDir, childRel, fs));
    else out.push({ relPath: toPosix(childRel), content: fs.readFileSync(path.join(rootDir, childRel), "utf8") });
  }
  return out;
}

/** dir 하위 모든 파일의 POSIX 상대경로 + 내용. */
export function walkTemplates(dir, fs = NODE_FS) { return walkRel(dir, "", fs); }

/** walk → 경로·내용 토큰 치환 → 경로 정규화 → isUserOwned로 managed 결정. */
export function renderProfile({ templatesDir, profile, choices, fs = NODE_FS }) {
  const tokens = {
    PROJECT_NAME: choices.projectName,
    APP_DIR: choices.appDir,
    PROJECT_SLUG: slugify(choices.projectName),
  };
  // globs 도 경로와 같은 토큰을 치환 — "{{APP_DIR}}/**" 가 선택된 appDir 를 따라간다.
  // 토큰 없는 리터럴 glob 은 그대로 통과(substituteTokens 는 미정의 토큰 보존).
  const userOwnedGlobs = (Array.isArray(profile.userOwnedGlobs) ? profile.userOwnedGlobs : [])
    .map((g) => toPosix(substituteTokens(g, tokens)));
  const files = walkRel(templatesDir, "", fs);
  return files.map(({ relPath, content }) => {
    const outPath = toPosix(substituteTokens(relPath, tokens));
    return {
      relPath: outPath,
      content: substituteTokens(content, tokens),
      managed: !isUserOwned(outPath, userOwnedGlobs),
    };
  });
}

// ── Task 5: 마커 + 매니페스트 read/write ─────────────────────────────────────

/** 마커 파일의 POSIX 상대경로. */
export const MARKER_REL = ".claude/.hcg-core.json";

/** 렌더 목록 → relPath: {managed, sha256(content)} 매니페스트. */
export function buildManifest(rendered) {
  const m = {};
  for (const f of rendered) m[f.relPath] = { managed: f.managed, sha256: sha256(f.content) };
  return m;
}

/**
 * 매니페스트는 "하네스가 그 경로에 **마지막으로 쓴 것**"을 기록해야 한다.
 *
 * buildManifest 는 렌더 결과(=템플릿)를 그대로 적으므로, 엔진이 **일부러 쓰지 않은**
 * 파일(user-owned 스킵 · `.new` 충돌로 원본 보존 · gap-fill 스킵)까지 새 템플릿 해시로
 * 덮어써 마커가 디스크와 어긋난다. 마커가 디스크를 오해하면 이후의 3-way 판정과
 * (레거시 엔진의) 철거 pristine 판정이 손대지 않은 파일을 "사용자 수정본"으로 뒤집는다.
 * 두 엔진은 같은 계보이므로 판정 규칙을 동일하게 유지한다.
 *
 * 규칙(우선순위): ① 이번 실행이 실제로 쓴 경로 → 템플릿 해시 · ② 디스크가 이미 템플릿과
 * 동일 → 템플릿 해시 · ③ 이전 매니페스트에 있음 → 그 값 이월 · ④ 그 밖 → 항목 없음
 * (하네스가 쓴 적 없으므로 아무 주장도 하지 않는다 — fail-safe).
 */
export function finalizeManifest({ rendered, writtenPaths = new Set(), prevManifest = {}, currentHashes = {} }) {
  const out = {};
  for (const f of rendered) {
    const templateHash = sha256(f.content);
    if (writtenPaths.has(f.relPath) || currentHashes[f.relPath] === templateHash) {
      out[f.relPath] = { managed: f.managed, sha256: templateHash };
      continue;
    }
    const prev = prevManifest[f.relPath];
    if (prev && typeof prev.sha256 === "string") {
      out[f.relPath] = { managed: f.managed, sha256: prev.sha256 };
    }
  }
  return out;
}

/** 마커 읽기. 없거나 파싱 실패 시 null. */
export function readMarker(targetDir, fs = NODE_FS) {
  const file = path.join(targetDir, MARKER_REL);
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return null; }
}

/** .claude/ 보장 후 pretty JSON으로 마커 기록. */
export function writeMarker(targetDir, marker, fs = NODE_FS) {
  const file = path.join(targetDir, MARKER_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(marker, null, 2) + "\n", "utf8");
}

// ── Task 7: planUpgrade — 매니페스트 기반 3-way 판정 ─────────────────────────

/**
 * upgrade 시 파일별로 덮어쓰기/.new충돌/생성/무변경을 결정하는 순수 플래너.
 * - 사용자소유(managed=false): 디스크에 없으면 created, 있으면 skipped.
 * - managed:
 *   - 디스크에 없음 → created (writes에 추가)
 *   - 새 콘텐츠 해시 == 디스크 해시 → skipped (변경 없음)
 *   - 디스크 해시 == prevManifest 해시 (미수정) → overwritten (writes에 추가)
 *   - 디스크 해시 != prevManifest 해시 (사용자 수정) → .new 충돌
 */
export function planUpgrade({ rendered, prevManifest = {}, currentHashes = {} }) {
  const writes = [], conflicts = [], created = [], overwritten = [], skipped = [];
  for (const f of rendered) {
    const onDisk = Object.prototype.hasOwnProperty.call(currentHashes, f.relPath);
    const diskHash = currentHashes[f.relPath];
    const newHash = sha256(f.content);

    if (!f.managed) {
      if (!onDisk) { writes.push({ relPath: f.relPath, content: f.content }); created.push(f.relPath); }
      else skipped.push(f.relPath);
      continue;
    }
    // managed
    if (!onDisk) { writes.push({ relPath: f.relPath, content: f.content }); created.push(f.relPath); continue; }
    if (diskHash === newHash) { skipped.push(f.relPath); continue; }
    const prevHash = prevManifest[f.relPath]?.sha256;
    if (diskHash === prevHash) { writes.push({ relPath: f.relPath, content: f.content }); overwritten.push(f.relPath); }
    else {
      const newPath = `${f.relPath}.new`;
      writes.push({ relPath: newPath, content: f.content });
      conflicts.push({ relPath: f.relPath, newPath });
    }
  }
  return { writes, conflicts, created, overwritten, skipped };
}

// ── Task 6: planInit — 빈/비어있지않은 폴더 가드 ─────────────────────────────

/**
 * init 시 어떤 파일을 쓸지/막을지 결정하는 순수 플래너.
 * mode: "strict"(기본) | "force" | "gap-fill"
 * - strict: 충돌이 하나라도 있으면 blocked:true, writes 비움.
 * - force: 전부 쓴다(겹쳐도 덮어씀), conflicts는 보고용.
 * - gap-fill: 존재하지 않는 것만 쓰고 존재하는 건 skipped.
 */
export function planInit({ rendered, existing, mode = "strict" }) {
  const conflicts = rendered.filter((f) => existing.has(f.relPath)).map((f) => f.relPath);
  if (mode === "strict" && conflicts.length) {
    return { writes: [], skipped: [], conflicts, blocked: true };
  }
  if (mode === "gap-fill") {
    const writes = rendered.filter((f) => !existing.has(f.relPath)).map((f) => ({ relPath: f.relPath, content: f.content }));
    return { writes, skipped: conflicts, conflicts: [], blocked: false };
  }
  // strict(무충돌) 또는 force
  const writes = rendered.map((f) => ({ relPath: f.relPath, content: f.content }));
  return { writes, skipped: [], conflicts, blocked: false };
}

// ── Task 8: IO 적용 + CLI main() (init·upgrade) ──────────────────────────────

export function parseArgs(argv) {
  const a = { mode: null, profile: null, projectName: null, appDir: null, target: null, profilesDir: null, initMode: "strict", app: true, ci: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const next = () => argv[++i];
    if (t === "--mode") a.mode = next();
    else if (t === "--profile") a.profile = next();
    else if (t === "--project-name") a.projectName = next();
    else if (t === "--app-dir") a.appDir = next();
    else if (t === "--target") a.target = next();
    else if (t === "--profiles-dir") a.profilesDir = next();
    else if (t === "--force") a.initMode = "force";
    else if (t === "--gap-fill") a.initMode = "gap-fill";
    else if (t === "--no-app") a.app = false;
    else if (t === "--ci") a.ci = true;
  }
  if (!a.target) a.target = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  if (!a.profilesDir) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    a.profilesDir = path.resolve(here, "..", "profiles");
  }
  return a;
}

/** git 훅 진입점(.githooks/<확장자 없는 이름>)인가 — POSIX 에서 실행 비트가 필요하다. */
export function isHookEntry(relPath) {
  return /^\.githooks\/[^./]+$/.test(relPath);
}

/**
 * 선택(choices)에 따라 렌더 목록을 좁힌다 — init 과 upgrade 가 **같은 규칙**을 써야
 * upgrade 가 init 이 일부러 빼둔 것을 되살리지 않는다.
 *   - app=false : 앱 골격({{APP_DIR}}/)과 앱 전용 검증 배선(.githooks/ · .github/) 제외.
 *                 훅·CI 가 돌리는 명령(lint·tsc·test·build)은 렌더한 앱 골격을 전제한다.
 *   - ci=false  : .github/ 제외. 기본 검증 게이트는 pre-push 훅이고 CI 는 선택 항목이다.
 */
export function scopeRendered(rendered, choices) {
  const appPrefix = `${toPosix(choices.appDir)}/`;
  return rendered.filter((f) => {
    if (f.relPath.startsWith(".github/")) return choices.app && choices.ci;
    if (!choices.app) return !f.relPath.startsWith(appPrefix) && !f.relPath.startsWith(".githooks/");
    return true;
  });
}

/**
 * upgrade 시 CI 선택값. 0.1.7 이전 마커에는 choices.ci 가 없다 — 그때는 CI 가 무조건
 * 렌더됐으므로 **매니페스트에 ci.yml 이 있으면 켜진 것으로 본다**(이미 쓰는 프로젝트의
 * 관리 파일을 조용히 방치하지 않는다). 없으면 꺼짐.
 */
export function resolveCiChoice(prev) {
  if (typeof prev?.choices?.ci === "boolean") return prev.choices.ci;
  return Boolean(prev?.manifest && prev.manifest[".github/workflows/ci.yml"]);
}

export function applyWrites(targetDir, writes, fs = NODE_FS) {
  for (const w of writes) {
    const abs = path.join(targetDir, w.relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    // 훅은 sh 가 읽는다 — 플러그인 캐시가 autocrlf 로 체크아웃돼 템플릿이 CRLF 여도 LF 로 쓴다
    // (`#!/bin/sh\r` 는 깨진다). 매니페스트 해시는 LF 정규화 기준이라 영향 없다.
    const content = w.relPath.startsWith(".githooks/") ? normalizeForHash(w.content) : w.content;
    fs.writeFileSync(abs, content, "utf8");
    // 실행 비트 없는 훅을 git 은 (POSIX 에서) 조용히 무시한다. Windows 에서는 무해한 no-op.
    if (isHookEntry(w.relPath)) { try { fs.chmodSync?.(abs, 0o755); } catch { /* best-effort */ } }
  }
}

export function listExisting(targetDir, relPaths, fs = NODE_FS) {
  const set = new Set();
  for (const r of relPaths) if (fs.existsSync(path.join(targetDir, r))) set.add(r);
  return set;
}

export function hashExisting(targetDir, relPaths, fs = NODE_FS) {
  const out = {};
  for (const r of relPaths) {
    const abs = path.join(targetDir, r);
    if (fs.existsSync(abs)) out[r] = sha256(fs.readFileSync(abs, "utf8"));
  }
  return out;
}

function nowIso(deps) { return deps.now ? deps.now() : new Date().toISOString(); }

// marker harnessVersion 의 단일 출처는 플러그인 자신의 plugin.json 이다 — 리터럴은 미가독 시 최후 방어.
export function readOwnPluginVersion(fs = NODE_FS) {
  try {
    const p = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json");
    const v = JSON.parse(fs.readFileSync(p, "utf8")).version;
    return typeof v === "string" && v ? v : null;
  } catch { return null; }
}

export function main(argv, deps = {}) {
  const fs = deps.fs || NODE_FS;
  const log = deps.log || ((s) => process.stdout.write(s + "\n"));
  const args = parseArgs(argv);

  let profile;
  try { profile = loadProfile(args.profilesDir, args.profile, fs); }
  catch (e) { log(JSON.stringify({ ok: false, error: e.message })); return 1; }

  const templatesDir = path.join(args.profilesDir, profile.id, "templates");

  if (args.mode === "init") {
    if (readMarker(args.target, fs) && args.initMode !== "force") {
      log(JSON.stringify({ ok: false, alreadyBootstrapped: true, mode: "init",
        hint: "이미 부트스트랩된 프로젝트입니다(.claude/.hcg-core.json 존재). 템플릿 갱신은 /hcg-core:upgrade 를, 재생성을 강제하려면 --force 를 사용하세요." }));
      return 1;
    }
    const choices = { projectName: args.projectName || profile.id, appDir: args.appDir || profile.appDir, app: args.app, ci: args.app && args.ci };
    let rendered;
    try { rendered = renderProfile({ templatesDir, profile, choices, fs }); }
    catch (e) { log(JSON.stringify({ ok: false, error: `render failed: ${e.message}` })); return 1; }
    // --no-app / --ci 범위 적용 (규칙은 scopeRendered 주석).
    rendered = scopeRendered(rendered, choices);

    const relPaths = rendered.map((f) => f.relPath);
    const existing = listExisting(args.target, relPaths, fs);
    const plan = planInit({ rendered, existing, mode: args.initMode });
    if (plan.blocked) {
      log(JSON.stringify({ ok: false, blocked: true, mode: "init", conflicts: plan.conflicts,
        hint: "비어있지 않은 폴더입니다. 기존 파일과 충돌합니다. --gap-fill(없는 것만) 또는 --force(덮어쓰기)로 다시 실행하세요." }));
      return 2;
    }
    // 쓰기 **전** 디스크 상태 — gap-fill 이 건너뛴 파일까지 매니페스트가 사실대로 기록하도록.
    const preHashes = hashExisting(args.target, relPaths, fs);
    applyWrites(args.target, plan.writes, fs);
    const marker = {
      profile: profile.id, profileVersion: profile.version || "0.0.0", harnessVersion: deps.harnessVersion || readOwnPluginVersion(fs) || "0.1.0",
      bootstrappedAt: nowIso(deps), upgradedAt: null, choices,
      manifest: finalizeManifest({
        rendered, prevManifest: {}, currentHashes: preHashes,
        writtenPaths: new Set(plan.writes.map((w) => w.relPath)),
      }),
    };
    writeMarker(args.target, marker, fs);
    log(JSON.stringify({ ok: true, mode: "init",
      report: { written: plan.writes.map((w) => w.relPath), skipped: plan.skipped, conflicts: plan.conflicts },
      setupCommands: profile.setupCommands }));
    return 0;
  }

  if (args.mode === "upgrade") {
    const prev = readMarker(args.target, fs);
    if (!prev) { log(JSON.stringify({ ok: false, error: "마커가 없습니다. 먼저 /hcg-core:init 를 실행하세요." })); return 1; }
    const app = prev.choices?.app !== false;
    const choices = { projectName: prev.choices?.projectName || profile.id, appDir: prev.choices?.appDir || profile.appDir, app, ci: app && resolveCiChoice(prev) };
    let rendered;
    try { rendered = renderProfile({ templatesDir, profile, choices, fs }); }
    catch (e) { log(JSON.stringify({ ok: false, error: `render failed: ${e.message}` })); return 1; }
    // 선택 지속: init 에서 제외한 범위(--no-app · CI 미선택)는 upgrade 도 관리하지 않는다.
    rendered = scopeRendered(rendered, choices);

    const currentHashes = hashExisting(args.target, rendered.map((f) => f.relPath), fs);
    const plan = planUpgrade({ rendered, prevManifest: prev.manifest || {}, currentHashes });
    applyWrites(args.target, plan.writes, fs);
    const marker = { ...prev, choices: { ...prev.choices, ci: choices.ci }, profileVersion: profile.version || prev.profileVersion,
      harnessVersion: deps.harnessVersion || readOwnPluginVersion(fs) || prev.harnessVersion, upgradedAt: nowIso(deps),
      manifest: finalizeManifest({
        rendered, prevManifest: prev.manifest || {}, currentHashes,
        writtenPaths: new Set(plan.writes.map((w) => w.relPath)),
      }) };
    writeMarker(args.target, marker, fs);
    log(JSON.stringify({ ok: true, mode: "upgrade",
      report: { overwritten: plan.overwritten, created: plan.created, conflicts: plan.conflicts, skipped: plan.skipped } }));
    return 0;
  }

  log(JSON.stringify({ ok: false, error: `unknown --mode '${args.mode}' (init|upgrade)` }));
  return 1;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exit(main(process.argv.slice(2)));
