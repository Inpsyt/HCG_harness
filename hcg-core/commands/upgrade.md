---
description: hcg-core 관리 파일을 새 템플릿으로 안전 재동기화 (사용자 변경 보존)
---

# /hcg-core:upgrade

마커(`.claude/.hcg-core.json`) + 매니페스트를 근거로 하네스 관리 파일만 재생성한다.
사용자 변경은 절대 무단 덮어쓰지 않는다(충돌은 `<파일>.new` + 보고).

## 절차

1. **실행**:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/bootstrap.mjs" --mode upgrade --profile hcg --profiles-dir "${CLAUDE_PLUGIN_ROOT}/profiles" --target "${CLAUDE_PROJECT_DIR}"`
   (profile·choices — 앱 골격 여부 포함 — 는 마커에서 재사용되므로 질문 없음.)
2. **결과 해석** (JSON):
   - `ok:false, error`(마커 없음 등) → 그대로 보고. 마커 없으면 `/hcg-core:init` 먼저.
   - `ok:true` → `overwritten`/`created`/`conflicts`(.new)/`skipped` 목록을 보고.
   - `created` 에 `.githooks/pre-push` 가 있으면(0.1.7 이전에 부트스트랩한 프로젝트) 훅 파일만
     생겼고 **아직 설치되지 않았다** — 앱 `package.json` 은 사용자 소유라 건드리지 않는다.
     `git config core.hooksPath .githooks` 1회 실행을 안내하고, 다른 클론에서도 자동 설치되게
     하려면 앱 `package.json` 의 `scripts.prepare` 를 추가하라고 알린다(문구는 플러그인의
     `profiles/hcg/templates/{{APP_DIR}}/package.json` 참조). 사용자가 동의하면 대신 해 준다.
   - CI 선택은 마커에서 이어진다 — CI 없이 만든 프로젝트에 CI 를 되살리지 않고, 0.1.7 이전
     프로젝트의 기존 `ci.yml` 은 계속 관리한다(드리프트 잡은 `contract-drift.yml` 로 분리돼
     Prisma 파일이 바뀔 때만 돈다).
3. **충돌 안내**: `conflicts` 가 있으면 각 `<파일>` vs `<파일>.new` 를 사용자가 비교/병합하도록
   안내한다(자동 병합 금지).
