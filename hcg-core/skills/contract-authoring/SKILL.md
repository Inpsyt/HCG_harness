---
name: contract-authoring
description: 공유 계약서(contracts/) 작성·갱신의 포터블 규약 — db-schema·api-spec·shared-types·design-guide의 포맷과 SSOT 규율, 기계 검증 가능성(typed SSOT), 변경 절차. 계약을 작성·수정할 때 로드.
---

# Contract Authoring — 공유 계약서 작성 규약 (포터블)

`contracts/` 는 에이전트 간 불일치를 막는 **블랙보드 SSOT**다. 세션(오케스트레이터)이 사용자와 합의 하에 작성·수정하며, 구현 에이전트(task-agent)는 읽기 전용으로 따른다. 이 스킬은 *어떻게 쓰는가*(포맷·규율)를 정의한다 — 프로젝트 고유 도메인 값은 넣지 않는다(그건 `project.md` / 도메인 스킬).

## 네 가지 계약서

| 파일 | 무엇을 | 형태 |
|---|---|---|
| `contracts/db-schema.md` | 테이블·컬럼·타입·인덱스·제약·관계 | 산문 명세(표 권장) |
| `contracts/api-spec.md` | 엔드포인트·Request/Response 포맷·에러 | 산문 명세(+ 가능하면 스키마, ↓) |
| `contracts/shared-types.ts` | 공유 TypeScript 인터페이스(요청·응답·이벤트·DTO) | **실 코드(.ts)** — typed SSOT |
| `contracts/design-guide.md` | 디자인 토큰·색상값(CSS 변수)·배지 매핑 | 산문 + 토큰 표 |

> 산문은 *모호성 제거용 최소 tier* 일 뿐이다. **프로덕션·장수명 계약은 가능한 한 머신 체크 가능 형태가 기본**(↓ 기계 검증 tier): db-schema↔`prisma/schema.prisma`, api-spec→OpenAPI/Zod, shared-types=`.ts`.

## 작성 규율

- **shared-types.ts 가 타입 SSOT 다.** 요청·응답·이벤트 타입은 여기 한 곳에 정의하고 구현은 **그대로 import** 한다(재정의·복제 금지). `.ts` 라서 `tsc` 가 드리프트를 잡는 유일한 계약 — 가능한 모든 형태를 산문이 아니라 타입으로 표현해 기계 검증 표면을 넓힌다.
- **이중 표현 드리프트를 최소화한다.** `db-schema.md`(산문) ↔ `prisma/schema.prisma`(코드), `api-spec.md`(산문) ↔ 실제 route/Zod 는 같은 진실의 두 사본이다. 어긋남은 `.md` 두 개로는 `tsc` 가 못 잡으므로:
  - DB: `db-schema.md` 는 사람이 읽는 명세로 두되, 컬럼/타입/인덱스는 **`prisma/schema.prisma` 와 1:1** 로 대응시키고 `converge` 워크플로·리뷰가 대조한다.
  - API: 가능하면 `api-spec.md` 의 Request/Response 를 **Zod 스키마 또는 OpenAPI** 로도 표현해(또는 `shared-types.ts` 의 타입을 SSOT 로 삼아 런타임 Zod 를 파생) 기계 검증이 가능하게 한다. 순수 산문만 두면 검증은 수동 대조에만 의존한다.
- **design-guide 색상값이 SSOT 다.** 색상·배지 매핑은 CSS 변수로 정의하고 프론트는 하드코딩 금지(변수만 사용).
- **요청/응답은 1:1.** api-spec 에 정의된 스키마와 구현 I/O 가 정확히 매핑되어야 한다.

## 기계 검증 tier · drift 게이트

산문 대조는 수동 작업에만 의존한다. **프로덕션·장수명 계약은 머신 체크 tier 를 기본**으로 두어 드리프트를 자동·결정적으로 잡는다(spec-driven 문헌: 산문 design doc 은 강제 불가). 계약별 권장 머신 체크:

| 계약 | 머신 체크 형태 | 게이트(pre-push · 선택형 CI) |
|---|---|---|
| db-schema | `prisma/schema.prisma` 가 정본, `db-schema.md` 는 사람용 미러 | `prisma validate` + `prisma migrate diff`(스키마↔마이그레이션 정합) |
| api-spec | **OpenAPI** 문서 또는 `shared-types.ts` 에서 파생한 **Zod** | route 핸들러를 Zod/OpenAPI 로 검증하는 계약 테스트 |
| shared-types | `.ts` 자체가 머신 체크(typed SSOT) | `tsc --noEmit`(구현이 타입을 그대로 import) |
| design-guide | CSS 변수 토큰 | 하드코딩 색상값 lint(변수만 허용) |

**drift 게이트**: 위 결정적 체크를 푸시 경계에 묶어 계약↔코드가 어긋나면 **푸시를 막는다**. 배선: init 이 렌더하는 `.githooks/pre-push` — `tsc` 는 앱·계약을 건드린 푸시마다, `prisma validate` + `migrate diff --exit-code` 는 **Prisma 파일(schema.prisma 포함)을 바꾼 푸시에서만** 돈다(shadow DB 미설정·미연결이면 경고 후 통과). PR 협업 프로젝트는 `init --ci` 로 같은 체크를 GitHub Actions(`ci.yml` · `contract-drift.yml`)에도 건다. 결정적 체크가 못 잡는 *의미적* drift(누락·모순)는 `converge` 워크플로로 보완한다(read-only, 제안 task 산출).
> ⚠ "코드를 스펙에서 100% 재생성, 손수정 금지" 까지는 가지 않는다(과함) — 계약을 *권위*로 두고 머신 체크 + drift 게이트로 정합을 강제하는 *point-in-time 조정* 모델.

## 변경 절차

- 계약 수정의 주체는 **세션(오케스트레이터)** 이다 — 계약 변경은 §1 기준 "되돌리기 어려운 결정"
  이므로 **사용자와 합의 후** 수정한다(임시 수정 금지). 변경하면 영향받는 구현을 같은 세션에서
  함께 갱신한다.
- 구현 에이전트(task-agent)는 계약을 수정하지 않는다 — 불일치를 발견하면 **완료 보고에 명시**해
  오케스트레이터가 판단하게 한다.

## 작성 순서

1. `db-schema.md` → 2. `shared-types.ts`(DB·도메인 형태를 타입으로) → 3. `api-spec.md`(shared-types 를 참조) → 4. `design-guide.md`(UI 가 있으면). 이 순서로 하류 의존을 먼저 고정한다.
