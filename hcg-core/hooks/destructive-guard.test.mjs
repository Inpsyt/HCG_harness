// hooks/destructive-guard.test.mjs
// Unit tests for the PreToolUse destructive-command guard (ported from the
// legacy G2 tests in hcg-harness/hooks/contracts-guard.test.mjs).
// Run: node --test hcg-core/hooks/
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseHookInput,
  isEnvTruthy,
  checkDestructiveBash,
  DESTRUCTIVE_RULES,
  evaluate,
} from "./destructive-guard.mjs";

const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const ps = (command) => ({ tool_name: "PowerShell", tool_input: { command } });
const write = (tool_name, file_path) => ({ tool_name, tool_input: { file_path } });
const denies = (cmd) => checkDestructiveBash(bash(cmd), { enabled: true }).deny;

test("parseHookInput: valid / empty / malformed", () => {
  assert.deepEqual(parseHookInput('{"a":1}'), { a: 1 });
  assert.equal(parseHookInput(""), null);
  assert.equal(parseHookInput("   "), null);
  assert.equal(parseHookInput("{not json"), null);
});

test("isEnvTruthy: falsey spellings", () => {
  for (const v of [undefined, null, "", "0", "false", "no", "off", "OFF"])
    assert.equal(isEnvTruthy(v), false, String(v));
  for (const v of ["1", "true", "yes", "on"]) assert.equal(isEnvTruthy(v), true, v);
});

test("destructive: prisma migrate reset blocked, migrate dev allowed", () => {
  assert.equal(denies("pnpm prisma migrate reset"), true);
  assert.equal(denies("npx prisma migrate reset --force"), true);
  assert.equal(denies("pnpm prisma migrate dev"), false); // anti-overfit
  assert.equal(denies("pnpm prisma migrate deploy"), false);
});

test("destructive: prisma db push only with data-loss flag", () => {
  assert.equal(denies("prisma db push --accept-data-loss"), true);
  assert.equal(denies("prisma db push --force-reset"), true);
  assert.equal(denies("prisma db push"), false); // anti-overfit
});

test("destructive: SQL DROP / TRUNCATE", () => {
  assert.equal(denies('mysql -e "DROP TABLE users"'), true);
  assert.equal(denies('mysql -e "drop database app"'), true);
  assert.equal(denies('mysql -e "TRUNCATE TABLE logs"'), true);
  assert.equal(denies('echo "backdrop and raindrop"'), false); // anti-overfit: \bdrop\b
  assert.equal(denies('mysql -e "SELECT * FROM truncate_audit"'), false); // anti-overfit
});

test("destructive: rm -rf only on dangerous roots", () => {
  assert.equal(denies("rm -rf /"), true);
  assert.equal(denies("rm -rf /*"), true);
  assert.equal(denies("rm -rf ~"), true);
  assert.equal(denies("rm -rf $HOME"), true);
  assert.equal(denies("rm -fr /"), true);
  assert.equal(denies("rm -r -f /"), true);
  assert.equal(denies("rm -rf ."), true);
  assert.equal(denies("rm -rf ./dist"), false); // anti-overfit: relative subdir
  assert.equal(denies("rm -rf node_modules"), false); // anti-overfit
  assert.equal(denies("rm -rf .next"), false); // anti-overfit
});

test("destructive: git push --force vs --force-with-lease", () => {
  assert.equal(denies("git push --force"), true);
  assert.equal(denies("git push -f origin main"), true);
  assert.equal(denies("git push --force-with-lease"), false); // anti-overfit: lease is safe
  assert.equal(denies("git push origin main"), false);
});

test("destructive: PowerShell commands are guarded too", () => {
  const d = (cmd) => checkDestructiveBash(ps(cmd), { enabled: true }).deny;
  assert.equal(d("pnpm prisma migrate reset"), true);
  assert.equal(d('mysql -e "DROP TABLE users"'), true);
  assert.equal(d("Remove-Item -Recurse -Force C:\\"), true);
  assert.equal(d("Remove-Item -Force -Recurse ~"), true);
  assert.equal(d("Remove-Item -Recurse -Force .\\dist"), false); // anti-overfit
  assert.equal(d("Remove-Item -Recurse .\\dist"), false); // anti-overfit
});

// ── 0.1.7: 실측으로 찾은 놓침·오탐 (점검 2026-11-26) ───────────────────────────

test("root delete: 슬래시·글롭·따옴표·드라이브 철자도 루트로 본다 (0.1.6 놓침)", () => {
  for (const cmd of [
    "rm -rf ./", "rm -rf ./*", "rm -rf ~/", "rm -rf ~/*", "rm -rf $HOME/",
    'rm -rf "$HOME"', "rm -rf ${HOME}", "rm -rf C:/", "rm -rf C:\\", "rm -rf /c/",
    "rm -rf /c", "rm -rf /mnt/c/", "rm --recursive --force /", "rm -rf ..",
    'bash -c "rm -rf /"', "sudo rm -rf /", "echo $(rm -rf /)",
    "cd build && rm -rf .",
  ]) assert.equal(denies(cmd), true, cmd);
  const d = (cmd) => checkDestructiveBash(ps(cmd), { enabled: true }).deny;
  for (const cmd of [
    "Remove-Item -Recurse -Force C:\\*", "Remove-Item C:\\ -Recurse -Force",
    "Remove-Item -Recurse -Force $env:USERPROFILE", "Remove-Item -Path ~ -Recurse -Force",
    "rm -r -fo C:\\", "ri -Recurse -Force ..",
  ]) assert.equal(d(cmd), true, cmd);
});

test("root delete: 홈 디렉터리의 실제 경로도 루트로 본다 (셸별 철자 포함)", () => {
  const at = (home) => (cmd) =>
    checkDestructiveBash(bash(cmd), { enabled: true, home }).deny;
  const win = at("C:\\Users\\dev");
  assert.equal(win("rm -rf /c/Users/dev"), true);
  assert.equal(win("rm -rf C:/Users/dev/"), true);
  assert.equal(win('rm -rf "C:\\Users\\dev"'), true);
  assert.equal(win("rm -rf /c/Users/dev/project/dist"), false); // anti-overfit: 하위 경로
  const nix = at("/home/dev");
  assert.equal(nix("rm -rf /home/dev"), true);
  assert.equal(nix("rm -rf /home/dev/*"), true);
  assert.equal(nix("rm -rf /home/dev/work/.next"), false); // anti-overfit
  assert.equal(at("")("rm -rf /home/dev"), false); // home 미상이면 주장하지 않는다
});

test("root delete: 다른 세그먼트의 . .. / 는 삭제 대상이 아니다 (0.1.6 오탐)", () => {
  for (const cmd of [
    "rm -rf node_modules && cd ..", "rm -rf dist && git add .", "rm -rf .next ; ls /",
    "rm -rf build || echo .", "rm -rf coverage\ngit add .", "rm -rf dist | tee .",
    "rm -f /", // 재귀 아님
    "rm -r /", // 강제 아님
    "git rm -r --cached .", // 강제 아님
    "rm -rf ./.next ./dist node_modules/.cache",
  ]) assert.equal(denies(cmd), false, cmd);
  const d = (cmd) => checkDestructiveBash(ps(cmd), { enabled: true }).deny;
  assert.equal(d("Remove-Item -Force C:\\"), false); // -Force 의 r·f 를 -rf 로 오독하지 않는다
  assert.equal(d("Remove-Item -Recurse -Force .\\dist; Set-Location .."), false);
});

test("force push: +refspec 을 잡고, 다른 세그먼트의 -f 는 무시한다", () => {
  for (const cmd of [
    "git push origin +main", "git push origin +HEAD:main", "git -C repo push -f",
    "git push -uf origin main", "git push --force-with-lease --force",
  ]) assert.equal(denies(cmd), true, cmd);
  for (const cmd of [
    "git push origin main && tail -f app.log", "git push; rm -f tmp.txt",
    "git push --force-with-lease origin main", "git push --force-if-includes --force-with-lease",
    "git push -u origin main", "git add -f dist && git push", // -f 는 add 의 것
  ]) assert.equal(denies(cmd), false, cmd);
});

test("SQL: DB 클라이언트 없이 문구만 나오면 막지 않는다 (0.1.6 오탐)", () => {
  for (const cmd of [
    'git commit -m "docs: explain drop table guard"', 'grep -rn "truncate table" src',
    'echo "DROP DATABASE app"', "npm i mysql2 && echo drop table", // mysql2 는 클라이언트가 아니다
  ]) assert.equal(denies(cmd), false, cmd);
  for (const cmd of [
    'mariadb -e "DROP SCHEMA app"', 'psql -c "truncate table logs"',
    'echo "DROP TABLE users" | mysql app', 'docker exec db mysql -e "drop table users"',
    "npx prisma db execute --stdin <<< 'DROP TABLE users'",
  ]) assert.equal(denies(cmd), true, cmd);
});

test("범위는 닫혀 있다 — 정상 경로의 일상 명령은 가드 대상이 아니다", () => {
  for (const cmd of [
    "git reset --hard origin/main", "git clean -fdx", 'mysql -e "DELETE FROM sessions"',
  ]) assert.equal(denies(cmd), false, cmd);
});

test("거부 사유는 해제 방법을 정확히 말한다 — 명령 앞 접두는 통하지 않는다", () => {
  const p = bash("HARNESS_DISABLE_DESTRUCTIVE_GUARD=1 npx prisma migrate reset");
  const res = evaluate(p, { env: {} });
  assert.equal(res.deny, true, "인라인 접두는 훅 프로세스 환경이 아니다");
  assert.match(res.reason, /session environment/);
  assert.doesNotMatch(res.reason, /for this step/);
});

test("destructive: disabled guard and non-command tools allow", () => {
  assert.equal(checkDestructiveBash(bash("rm -rf /"), { enabled: false }).deny, false);
  assert.equal(checkDestructiveBash(write("Edit", "a.ts"), { enabled: true }).deny, false);
  assert.equal(checkDestructiveBash(null, { enabled: true }).deny, false);
  assert.equal(checkDestructiveBash(bash(""), { enabled: true }).deny, false);
});

test("every rule carries a label (deny reason is always specific)", () => {
  for (const rule of DESTRUCTIVE_RULES) {
    assert.equal(typeof rule.label, "string");
    assert.ok(rule.label.length > 0);
    assert.equal(typeof rule.test, "function");
  }
});

test("evaluate: guard on by default, off by env", () => {
  const p = bash("prisma migrate reset");
  assert.equal(evaluate(p, { env: {} }).deny, true);
  assert.equal(evaluate(p, { env: { HARNESS_DISABLE_DESTRUCTIVE_GUARD: "1" } }).deny, false);
  assert.equal(evaluate(p, { env: { HARNESS_DISABLE_DESTRUCTIVE_GUARD: "0" } }).deny, true);
});

test("evaluate: clean calls pass", () => {
  assert.equal(evaluate(bash("pnpm test"), { env: {} }).deny, false);
  assert.equal(evaluate(write("Edit", "src/app.ts"), { env: {} }).deny, false);
});
