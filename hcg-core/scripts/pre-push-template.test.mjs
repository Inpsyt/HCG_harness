// pre-push 훅 템플릿 + CI 선택형 렌더 검증 (0.1.7).
//
// 템플릿 원본에는 `{{APP_DIR}}` 토큰이 있어 그대로는 import 할 수 없다 — **실제 init 으로
// 렌더한 결과물**을 임시 디렉터리에서 import 해 검사한다(프로젝트가 받는 바로 그 파일).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main, scopeRendered, resolveCiChoice, isHookEntry } from "./bootstrap.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILES = path.resolve(HERE, "..", "profiles");

function init(extra = [], appDir = "apps/web") {
  const dir = mkdtempSync(path.join(tmpdir(), "hcgcore-prepush-"));
  const code = main(
    ["--mode", "init", "--profile", "hcg", "--project-name", "Smoke", "--app-dir", appDir,
     "--profiles-dir", PROFILES, "--target", dir, ...extra],
    { log: () => {}, now: () => "2026-01-01T00:00:00Z" },
  );
  assert.equal(code, 0);
  return dir;
}
const marker = (dir) => JSON.parse(readFileSync(path.join(dir, ".claude", ".hcg-core.json"), "utf8"));
const upgrade = (dir) => {
  const out = [];
  const code = main(["--mode", "upgrade", "--profile", "hcg", "--profiles-dir", PROFILES, "--target", dir],
    { log: (s) => out.push(s), now: () => "2026-01-02T00:00:00Z" });
  assert.equal(code, 0);
  return JSON.parse(out.join("\n")).report;
};

// ── 렌더 범위 ─────────────────────────────────────────────────────────────────

test("init 기본: pre-push 훅은 생기고 CI 는 생기지 않는다 (CI = 선택 항목)", () => {
  const dir = init();
  try {
    for (const f of ["pre-push", "pre-push.mjs", ".gitattributes"]) {
      assert.ok(existsSync(path.join(dir, ".githooks", f)), `.githooks/${f}`);
    }
    assert.ok(!existsSync(path.join(dir, ".github")), ".github 미생성");
    const m = marker(dir);
    assert.equal(m.choices.ci, false);
    assert.ok(m.manifest[".githooks/pre-push"].managed, "훅은 관리 파일 — upgrade 로 갱신된다");
    assert.ok(!m.manifest[".github/workflows/ci.yml"], "쓰지 않은 파일을 매니페스트가 주장하지 않는다");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("init --ci: 워크플로 2종 — 드리프트 검사는 Prisma 경로가 바뀔 때만 돈다", () => {
  const dir = init(["--ci"], "web");
  try {
    const wf = path.join(dir, ".github", "workflows");
    const ci = readFileSync(path.join(wf, "ci.yml"), "utf8");
    const drift = readFileSync(path.join(wf, "contract-drift.yml"), "utf8");
    const live = ci.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n"); // 주석 처리된 E2E 잡 제외
    assert.doesNotMatch(live, /mariadb|migrate diff/, "매 푸시 CI 는 DB 컨테이너를 띄우지 않는다");
    assert.match(drift, /migrate diff/);
    assert.equal((drift.match(/^\s+paths:/gm) ?? []).length, 2, "push · pull_request 양쪽에 필터");
    assert.equal((drift.match(/- "web\/prisma\/\*\*"/g) ?? []).length, 2,
      "필터가 schema.prisma 를 포함한다 — 마이그레이션 경로만으로는 정작 드리프트를 놓친다");
    assert.ok(!/\{\{/.test(ci + drift), "미해소 토큰 없음");
    assert.equal(marker(dir).choices.ci, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("init --no-app: 훅도 CI 도 없다 — 둘 다 렌더한 앱 골격의 명령을 전제한다", () => {
  const dir = init(["--no-app", "--ci"]);
  try {
    assert.ok(!existsSync(path.join(dir, ".githooks")));
    assert.ok(!existsSync(path.join(dir, ".github")));
    assert.equal(marker(dir).choices.ci, false, "--no-app 에서 --ci 는 무효");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("upgrade: CI 를 고르지 않은 프로젝트에 CI 를 되살리지 않는다", () => {
  const dir = init();
  try {
    upgrade(dir);
    assert.ok(!existsSync(path.join(dir, ".github")));
    assert.equal(marker(dir).choices.ci, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("upgrade: 0.1.7 이전 마커(choices.ci 없음 + 매니페스트에 ci.yml) → CI 유지 · 훅 신규 생성", () => {
  const dir = init(["--ci"]);
  try {
    // 0.1.6 이 남긴 상태를 재현: ci 선택값 없음, 드리프트 워크플로·훅 없음.
    const file = path.join(dir, ".claude", ".hcg-core.json");
    const m = marker(dir);
    delete m.choices.ci;
    for (const k of Object.keys(m.manifest)) {
      if (k.startsWith(".githooks/") || k.endsWith("contract-drift.yml")) delete m.manifest[k];
    }
    writeFileSync(file, JSON.stringify(m, null, 2), "utf8");
    rmSync(path.join(dir, ".githooks"), { recursive: true, force: true });
    rmSync(path.join(dir, ".github", "workflows", "contract-drift.yml"));

    const report = upgrade(dir);
    assert.ok(report.created.includes(".githooks/pre-push"));
    assert.ok(report.created.includes(".github/workflows/contract-drift.yml"));
    assert.ok(existsSync(path.join(dir, ".github", "workflows", "ci.yml")), "기존 CI 는 계속 관리된다");
    assert.equal(marker(dir).choices.ci, true, "추론한 선택값을 마커에 확정한다");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("scopeRendered · resolveCiChoice · isHookEntry", () => {
  const files = ["a.md", "apps/web/x.ts", ".githooks/pre-push", ".github/workflows/ci.yml"].map((relPath) => ({ relPath }));
  const kept = (choices) => scopeRendered(files, { appDir: "apps/web", ...choices }).map((f) => f.relPath);
  assert.deepEqual(kept({ app: true, ci: false }), ["a.md", "apps/web/x.ts", ".githooks/pre-push"]);
  assert.equal(kept({ app: true, ci: true }).length, 4);
  assert.deepEqual(kept({ app: false, ci: true }), ["a.md"]);
  assert.equal(
    resolveCiChoice({ choices: { ci: false }, manifest: { ".github/workflows/ci.yml": {} } }), false,
    "명시값이 추론보다 우선",
  );
  assert.equal(resolveCiChoice({ choices: {}, manifest: {} }), false);
  assert.equal(resolveCiChoice(null), false);
  assert.equal(isHookEntry(".githooks/pre-push"), true);
  assert.equal(isHookEntry(".githooks/pre-push.mjs"), false);
  assert.equal(isHookEntry(".githooks/.gitattributes"), false);
});

// ── 렌더된 훅 ─────────────────────────────────────────────────────────────────

test("렌더된 훅: LF · 토큰 해소 · sh 진입점이 node 로직을 부른다", () => {
  const dir = init([], "web");
  try {
    const sh = readFileSync(path.join(dir, ".githooks", "pre-push"), "utf8");
    const mjs = readFileSync(path.join(dir, ".githooks", "pre-push.mjs"), "utf8");
    assert.ok(sh.startsWith("#!/bin/sh\n"), "shebang + LF");
    assert.ok(!sh.includes("\r") && !mjs.includes("\r"), "CRLF 없음");
    assert.match(sh, /exec node \.githooks\/pre-push\.mjs/);
    assert.ok(!/\{\{/.test(mjs), "미해소 토큰 없음");
    assert.match(mjs, /export const APP_DIR = "web";/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("렌더된 훅의 판정 로직", async () => {
  const dir = init();
  try {
    const hook = await import(pathToFileURL(path.join(dir, ".githooks", "pre-push.mjs")).href);
    const Z = "0".repeat(40), A = "a".repeat(40), B = "b".repeat(40);

    const refs = hook.parseRefs(`refs/heads/main ${A} refs/heads/main ${B}\n(delete) ${Z} refs/heads/old ${B}\n\n`);
    assert.equal(refs.length, 2);
    assert.deepEqual(hook.pushedRefs(refs).map((r) => r.localSha), [A], "삭제 푸시는 검증 대상이 아니다");
    assert.equal(hook.main(`(delete) ${Z} refs/heads/old ${B}\n`), 0, "삭제 전용 푸시는 즉시 통과");
    assert.equal(hook.main(""), 0);

    assert.equal(hook.touchesApp(["README.md", "docs/a.md"]), false, "앱 밖 변경 → 비용 0");
    assert.equal(hook.touchesApp(["apps/web/app/page.tsx"]), true);
    assert.equal(hook.touchesApp(["contracts/shared-types.ts"]), true, "계약 타입은 앱 tsc 에 영향");
    assert.equal(hook.touchesApp(null), true, "판별 불가 → 돌린다");

    assert.equal(hook.touchesSchema(["apps/web/prisma/schema.prisma"]), true,
      "스키마만 바뀐 경우가 바로 잡으려는 드리프트다");
    assert.equal(hook.touchesSchema(["apps/web/prisma/migrations/2026_x/migration.sql"]), true);
    assert.equal(hook.touchesSchema(["apps/web/prisma.config.ts"]), true);
    assert.equal(hook.touchesSchema(["apps/web/app/page.tsx", "apps/web/lib/prisma-helpers.ts"]), false);
    assert.equal(hook.touchesSchema(null), true);

    assert.equal(hook.driftVerdict(0), "in-sync");
    assert.equal(hook.driftVerdict(2), "drift");
    assert.equal(hook.driftVerdict(1), "unknown", "DB 미연결은 어긋남이 아니다 — 막지 않는다");
    assert.equal(hook.driftVerdict(null), "unknown");

    const env = [
      '# SHADOW_DATABASE_URL="commented"',
      'DATABASE_URL="mysql://a"',
      "export SHADOW_DATABASE_URL = 'mysql://s'",
    ].join("\n");
    assert.equal(hook.readEnvValue(env, "SHADOW_DATABASE_URL"), "mysql://s");
    assert.equal(hook.readEnvValue('# SHADOW_DATABASE_URL="x"\n', "SHADOW_DATABASE_URL"), "", "주석은 설정이 아니다");

    assert.equal(hook.hasScript({ scripts: { lint: "eslint ." } }, "lint"), true);
    assert.equal(hook.hasScript({ scripts: {} }, "lint"), false, "없는 스크립트로 푸시를 막지 않는다");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── prepare 스크립트 — 훅 자동 설치 ───────────────────────────────────────────
// 실제 git 저장소에서 package.json 의 prepare 문자열을 **셸로 그대로** 실행한다(npm 이 하는 방식).

const prepareOf = (appAbs) =>
  JSON.parse(readFileSync(path.join(appAbs, "package.json"), "utf8")).scripts.prepare;
const git = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8" });

test("prepare: git 저장소면 core.hooksPath 를 설정하고, 이미 있으면 건드리지 않는다", () => {
  const dir = init();
  try {
    const app = path.join(dir, "apps", "web");
    assert.equal(git(dir, ["init", "-q"]).status, 0);
    assert.equal(spawnSync(prepareOf(app), { cwd: app, shell: true }).status, 0);
    assert.equal(git(dir, ["config", "--local", "--get", "core.hooksPath"]).stdout.trim(), ".githooks");

    git(dir, ["config", "core.hooksPath", ".husky"]);
    assert.equal(spawnSync(prepareOf(app), { cwd: app, shell: true }).status, 0);
    assert.equal(git(dir, ["config", "--local", "--get", "core.hooksPath"]).stdout.trim(), ".husky",
      "다른 훅 관리자를 덮어쓰지 않는다");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("prepare: git 저장소가 아니어도(배포 서버의 소스 복사본) 설치를 깨뜨리지 않는다", () => {
  const base = mkdtempSync(path.join(tmpdir(), "hcgcore-nogit-"));
  const dir = init();
  try {
    // 앱 디렉터리만 저장소 밖으로 복사한 상황 — 상위 디렉터리의 저장소 탐색도 막는다.
    const app = path.join(base, "web");
    mkdirSync(app, { recursive: true });
    writeFileSync(path.join(app, "package.json"),
      readFileSync(path.join(dir, "apps", "web", "package.json"), "utf8"), "utf8");
    const r = spawnSync(prepareOf(app), {
      cwd: app, shell: true, encoding: "utf8",
      env: { ...process.env, GIT_CEILING_DIRECTORIES: base },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr.trim(), "", "조용히 지나간다");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});
