# 변경 이력

이 레포가 서빙하는 두 플러그인(`hcg-core` · `hcg-harness`)의 이력이 한 파일에 있다. **`hcg-core`
항목이 먼저 오고 그다음이 `hcg-harness`, 각 플러그인 안에서는 시간 역순**(최신이 위)이다. 접두어
없는 버전(**0.2.2 이하**)은 전부 `hcg-harness` 것이다 — `hcg-core` 는 2026-08-06 에 신설됐다.

개요·사용법은 [README](README.md).

> **기록 규율**: 방법론(`CLAUDE-core.md`)이나 규칙을 개정하면 **근거를 여기 남긴다** — 무엇을
> 바꿨는지보다 **왜 그렇게 판단했는지**가 이 문서의 값이다(기각한 대안과 그 이유 포함).
> 커밋 메시지에도 같은 근거를 쓰되, 릴리스 단위의 서술은 여기가 정본이다.

---

### hcg-core 0.1.8 — 2026-11-27

**유휴 DB 연결 — 앱 골격의 풀 기본값 명시 + 운영 이관 점검 항목.** 하네스에 유휴 연결·풀
크기를 다루는 내용이 전혀 없었다(`lib/db.ts` 는 dev 핫리로드용 싱글턴뿐).

- **무엇이 문제였나(실물 판독 + 실측).** `@prisma/adapter-mariadb` 7.10.1 은 풀 설정을 건드리지
  않고 `mariadb` 드라이버 3.5.4 기본값을 그대로 쓴다: `connectionLimit` 10 · `minimumIdle` =
  `connectionLimit` · `idleTimeout` 1800초. 유휴 회수 대상이 "유휴 수 − `minimumIdle`" 이라
  **기본 설정에서는 회수가 꺼져 있다** — 프로세스 하나가 트래픽과 무관하게 연결 10개를 계속
  쥔다. MariaDB 11.4 컨테이너 실측: 시작 직후 10 · 유휴 대기 후에도 10. 한 DB 서버를 여러
  프로젝트가 나눠 쓰면(`max_connections` 기본 151) 안 쓰는 앱들이 한도를 잠식한다.
  처음 우려한 "유휴 뒤 첫 요청이 끊긴 연결을 잡고 실패"는 문제가 아니었다 — 드라이버가 0.5초
  넘게 쉰 연결을 내주기 전에 ping 으로 검사한다(`minDelayValidation`).
- **`lib/db.ts` 템플릿 — 풀 기본값 명시.** `connectionLimit` 10(유지) · `minimumIdle` 2 ·
  `idleTimeout` 300초. 같은 컨테이너 실측: 시작 2 → 동시 10건 직후 10 → 유휴 후 2, 반납 뒤의
  동시 10건도 정상(수 ms). 기본값은 `DATABASE_URL` 에 없는 키에만 붙으므로 **URL 쿼리가 이긴다**
  (`?connectionLimit=5`) — 배포별 조정에 코드 수정도 새 환경변수도 필요 없다. `prisma migrate
  dev`·`status` 가 풀 쿼리가 붙은 URL 을 그대로 받는 것도 실측했다.
- **`promoting-db-to-prod` — 사전 단계에 「연결 여유」 점검.** `인스턴스 수 × connectionLimit +
  현재 연결 수 < max_connections` · `idleTimeout < wait_timeout`. 넘으면 앱 풀을 낮출지 서버
  한도를 올릴지 질문한다(서버 설정은 세션이 바꾸지 않는다).
- **기각 — `CLAUDE-core.md` 에 규칙 추가.** 연결 수가 실제로 문제 되는 시점은 운영 이관
  하나뿐이다. 항상 컨텍스트에 두는 규칙은 발동하지 않는다는 0.1.1 실측 결론대로, 그 작업의
  흐름(이관 스킬) 안에 둔다.
- **기각 — 새 환경변수(`DB_POOL_LIMIT` 등).** 드라이버가 이미 URL 쿼리를 읽는다. 설정 경로를
  하나 더 만들 이유가 없다.
- **적용 범위.** `lib/db.ts` 는 앱 골격(사용자 소유)이라 **0.1.8 이후 init 한 프로젝트만** 새
  기본값을 받는다. 기존 프로젝트는 그 파일을 직접 고치거나 `DATABASE_URL` 에 쿼리를 붙인다
  (`?minimumIdle=2&idleTimeout=300`) — 후자는 코드 변경 없이 같은 효과다.
- **0.1.7 미확인 항목 해소.** pre-push 의 드리프트 판정을 실제 shadow DB 로 확인했다 — 일치 0 ·
  어긋남 2 · 연결 불가 1(경고 후 통과 분기).

### hcg-core 0.1.7 — 2026-11-26

**하네스 자체 점검 반영 — 무인 경로 방어선의 결함 2건 수정 + 검증 게이트를 CI 에서 pre-push 로.**
0.1.6 이 "무인 경로의 유일한 기계 방어선"으로 세운 것들을 실측으로 두드린 결과다(가드 함수에
명령 29종 투입 · 러너의 spawn 형태를 대역 프로세스로 재현).

- **`run-headless.mjs` — 프롬프트를 인자가 아니라 stdin 으로(결함 수정).** Windows 에서 `claude`
  는 `.cmd` 셔임이라 `shell: true` 로 띄우는데, 그 경우 Node 는 인자를 이스케이프하지 않는다.
  재현 결과 프롬프트가 ① 공백마다 쪼개지고 ② 둘째 줄부터 사라지고 ③ `&` 뒤가 **cmd 명령으로
  실행됐다** — `--dangerously-skip-permissions` 경로에서, 훅도 거치지 않고. 기존 테스트 15건은
  순수 로직(한도 분류·종료 코드)만 다뤄 이 경로를 볼 수 없었다. 수정: 프롬프트는 `input`(stdin),
  셸을 거치는 `--model`·`--fallback`·`--budget`·세션 ID 는 띄우기 전에 문자 집합 검증. 테스트는
  PATH 맨 앞에 가짜 `claude` 를 두고 **실제 spawn 경로**를 통과시킨다(공백·줄바꿈·`& | > % "`
  가 든 프롬프트가 한 글자도 안 바뀌고, 프롬프트 안의 셸 구문이 실행되지 않음을 단언).
  실물 확인: 실제 `claude -p` 가 여러 줄 stdin 프롬프트와 `--resume` + stdin 을 받는 것을 1회씩 실행.
- **파괴적 명령 가드 — 놓침과 오탐을 함께 수정(범주는 넓히지 않는다).** 0.1.6 은 "정상 경로
  오탐 사실상 0"이라 적었지만 실측은 달랐다. 정규식이 명령 전체에서 `.`·`/`·`-f` 를 찾아
  `rm -rf dist && git add .` · `rm -rf node_modules && cd ..` · `git push origin main && tail -f x`
  가 거부됐고, SQL 규칙은 `git commit -m "… drop table …"` · `grep "truncate table"` 까지 막았다.
  반대로 `rm -rf ./` · `~/*` · `"$HOME"` · `C:/` · `/c/` · `--recursive --force /` ·
  `Remove-Item … C:\*` · `git push origin +main` 은 통과했다. 무인 경로에서는 오탐을 풀어 줄
  사람이 없으므로 오탐도 놓침만큼 비싸다.
  수정: 삭제·푸시 규칙을 **세그먼트 단위**(`&& || ; |` 줄바꿈으로 분할) 토큰 판정으로 교체하고,
  대상 경로를 정규화해(후행 `/`·`/*`·따옴표·역슬래시) 루트·드라이브 루트·홈·작업 디렉터리를
  판별한다. 홈은 기호(`~`·`$HOME`·`$env:USERPROFILE`)뿐 아니라 `os.homedir()` 의 실제 경로도
  셸별 철자(`C:\…`·`/c/…`·`/mnt/c/…`)로 본다. SQL 규칙은 **DB 클라이언트가 명령에 있을 때만**
  적용한다(인용문을 무시하는 방식은 `mysql -e "DROP DATABASE"` 를 통과시키므로 기각).
  **기각 — 범주 확장**: `git reset --hard` · `git clean` · `DELETE FROM` 은 넣지 않는다. 정상
  경로에서 일상적인 명령이라 가드레일(낭떠러지 커브)이 hobble(모든 도로의 과속방지턱)로 되돌아간다.
  이 경계는 테스트로 고정했다("범위는 닫혀 있다").
  **남은 한계(수용)**: 따옴표를 벗겨 토큰화하므로 규칙을 *언급하는* 인용문(`echo "rm -rf /"`,
  커밋 메시지의 `prisma migrate reset`)은 여전히 걸린다 — `bash -c "rm -rf /"` 를 잡는 대가다.
- **가드 해제 안내 정정.** 거부 메시지가 "set `HARNESS_DISABLE_DESTRUCTIVE_GUARD=1` for this
  step" 이라 했지만 훅은 **자기 프로세스 환경**만 읽어, 명령 앞에 변수를 붙여서는 풀리지 않는다.
  메시지·README 를 사실대로 고쳤다: 해제는 세션을 띄운 환경(`settings.json` `env`·실행 셸)에
  두는 **사람의 스위치**다. 무인 경로에서 모델이 스스로 가드를 끌 수 없다는 뜻이므로 동작은
  그대로 두고 문구만 고친다.
- **검증 게이트: CI → pre-push 훅 (profile 0.2.0 → 0.3.0).** init 이 `.githooks/pre-push`
  (+`pre-push.mjs`)를 렌더한다 — 푸시 직전에 lint · tsc · test · build 를 로컬에서 돌리고 실패하면
  푸시를 막는다. 근거: 템플릿 CI 는 `push: [main]` 에 걸려 **푸시가 끝난 뒤** 돌았다. 브랜치
  보호가 없으면 차단기가 아니라 알림이고, "보고가 틀려도·사람이 직접 푸시해도 잡는다"는 원래
  목적(ci.yml 머리말)은 pre-push 가 더 정확히 수행한다. 세션이 푸시할 때 실패 출력이 곧바로
  세션으로 돌아오는 것도 "검증을 별도 단계가 아니라 작성 시점으로" 원칙과 맞는다.
  **hobble 판정**: 도구 호출이 아니라 `git push` 경계에만 붙고, 조건부다 — 앱(`{{APP_DIR}}/`)·
  `contracts/` 를 건드리지 않은 푸시와 삭제 푸시는 전부 건너뛴다. pre-commit 으로는 내리지
  않는다(§4 가 검증 단위마다 커밋하게 하므로 커밋 경계의 비용은 상시 비용이 된다).
  **잃는 것(명시)**: 깨끗한 환경의 `npm ci` 재현성 검사, 그리고 `--no-verify` 로 우회 가능.
  - *설치*: git 훅은 clone 으로 따라오지 않는다. 앱 `package.json` 의 `prepare` 가 `npm install`
    때 `core.hooksPath` 를 설정한다 — 이미 값이 있으면(husky 등) 건드리지 않고, git 저장소가
    아니어도(배포 서버의 소스 복사본) 조용히 지나가 설치를 깨뜨리지 않는다. 스크립트 파일이
    아니라 인라인 `node -e` 인 이유: 앱 디렉터리만 복사해 설치하는 배포에서 파일 참조는
    `MODULE_NOT_FOUND` 로 `npm install` 을 죽인다.
  - *미설치 침묵 깨기*: 훅이 있는데 `core.hooksPath` 가 빠진 클론은 SessionStart 가 한 줄로
    알린다(세션당 1회 · 파일 2개 읽기 · 판별 불가면 침묵).
  - *줄바꿈·실행 비트*: 플러그인 캐시가 autocrlf 로 체크아웃돼도 엔진이 `.githooks/` 는 LF 로
    쓰고, `.githooks/.gitattributes`(`eol=lf`)로 소비 저장소의 다른 클론도 고정한다. 진입점은
    쓰는 시점에 `chmod 755`(POSIX 에서 실행 비트 없는 훅은 조용히 무시된다).
- **CI 는 선택 항목(`init --ci`).** 여러 사람이 PR 로 협업하는 프로젝트에서만 켠다 — PR 필수
  체크는 `--no-verify` 로 우회할 수 없다는 점이 훅에 없는 가치다. upgrade 는 선택을 이어 간다:
  CI 없이 만든 프로젝트에 CI 를 되살리지 않고, 0.1.7 이전 마커(`choices.ci` 없음)는 매니페스트에
  `ci.yml` 이 있으면 켜진 것으로 보아 기존 CI 를 방치하지 않는다(추론값은 마커에 확정).
  `--no-app` 은 훅도 CI 도 만들지 않는다 — 둘 다 렌더한 앱 골격의 명령을 전제한다.
- **스키마 드리프트 검사는 Prisma 파일이 바뀔 때만.** CI 에서는 `contract-drift.yml` 로 분리해
  `paths` 필터를 걸었고(매 푸시마다 MariaDB 컨테이너를 띄우지 않는다), pre-push 에서는 푸시
  범위의 변경 경로로 판정한다. **조건은 "마이그레이션이 바뀐 경우"가 아니라 `schema.prisma`
  포함이다** — 이 검사가 잡으려는 것이 "스키마만 고치고 마이그레이션을 안 만든" 경우이고 그때
  마이그레이션 파일은 바뀌지 않는다(테스트로 고정). Prisma 7 의 `migrate diff` 는 shadow DB 가
  필요하므로 로컬에서는 `SHADOW_DATABASE_URL` 이 없거나 DB 에 닿지 못하면 **경고 후 통과**
  (종료 코드 2 = 어긋남만 차단, 그 밖은 검사 불가로 분류 — 검사하지 못한 것과 어긋난 것은 다르다).
- **문서 정합**: README 스킬 수 7종→9종(`intake-audit`·`promoting-db-to-prod` 누락분) · 렌더
  파일 수 30→33 · 무인 실행 예시의 모델 ID 현행화 · 플러그인 repo `ci.yml` 머리말(배선에서 빠진
  레거시 훅을 설명하던 주석).
- **손대지 않은 것**: 레거시 `hcg-harness` 의 G2 가드는 같은 정규식을 쓰지만 이행 전용이라 그대로
  둔다(이행하면 hcg-core 가드로 바뀐다). 0.1.7 이전 프로젝트의 앱 `package.json` 은 사용자
  소유라 `prepare` 가 자동으로 들어가지 않는다 — `/hcg-core:upgrade` 가 훅 파일을 만들고 설치
  명령을 안내한다.

### hcg-core 0.1.6 — 2026-09-17

**적대적 설계 감사 반영 — 수용 2건 · 기각 3건.** 외부 비판("자기 원칙과 구현이 어긋난다" 외
3건)을 저장소 실체(hooks 배선·스킬 본문·설계 스펙 D6/D8·레거시 가드 코드)와 대조 검증한 결과.
사실관계는 4건 모두 정확했으나 처방은 절반만 타당 — 수용/기각 판정 근거는 아래가 정본.

- **PreToolUse 파괴적 명령 가드 이식(수용)** — 레거시 0.3.0 G2 를 독립 모듈로 추출
  (`hooks/destructive-guard.mjs` + 테스트 12건, matcher `Bash|PowerShell`): prisma migrate
  reset · db push 데이터 손실 플래그 · SQL DROP/TRUNCATE · 루트 `rm -rf`/`Remove-Item` ·
  `git push --force`(--force-with-lease 는 허용) 거부, 해제는
  `HARNESS_DISABLE_DESTRUCTIVE_GUARD=1`, fail-open. 근거 2개: ① `run-headless.mjs` 가
  `--dangerously-skip-permissions` 로 돌아 **무인 경로에는 권한 프롬프트 방어선이 없다** —
  이 훅이 유일한 기계 방어선. ② 0.1.0 훅 폐지(D6)에서 계약 잠금·lint·phase-gate 는 근거와
  함께 빠졌지만 파괴 가드는 contracts-guard 번들에 묶여 **근거 기록 없이 같이 빠졌다**(레거시
  0.3.0 은 하루 뒤 이것만 의도적으로 남겼다 — 비대칭). 설계 스펙 자신의 분류(hobble=모든 도로의
  과속방지턱 vs 가드레일=낭떠러지 커브)로 가드레일 — 편집 경로 비용 0, 정상 경로 오탐 사실상 0.
  **계약 잠금(G1/G3)은 이식하지 않는다** — 세션이 계약의 정당한 저자인 소유 모델에서 잠금은
  정상 경로 마찰(센티널 댄스)로 되돌아간다(0.1.0 폐지 근거 유지).
- **parallel-tasks 결합도 판정 기록(수용)** — Task(군)별 병렬/순차 판정과 근거 한 줄을 §4 통합
  보고에 남기도록 스킬 개정. 판정 ③(설계 결정 전파)은 순수 판단이라 기록이 없으면 통합 버그
  발생 시 오분류 여부를 사후에 셀 수 없다. 스킬 로드 시에만 발생하는 조건부 비용이며 기존 통합
  보고의 확장이라 상시 부기가 아니다.
- **기각 3건(근거 기록 — 재론 시 이 항목 참조)**:
  ① *contracts/·auth 경로 PreToolUse 확인 훅* — 훅 페이로드에 에이전트 식별자가 없어(레거시
  contracts-guard.mjs 주석의 실측) "사용자 합의 여부"를 훅이 판별할 수 없고, 세션=정당 저자
  구조에서 센티널 댄스가 정상 경로에 복귀한다(=걷어낸 hobble 의 재도입). 제안의 "해당 없으면
  비용 0" 전제도 부정확 — PreToolUse 는 도구명으로만 매칭돼 모든 편집 호출에 프로세스 스폰이
  붙는다.
  ② *codex 제안 누락 감지 Stop 훅* — Stop 은 세션 종료가 아니라 **매 턴 종료마다** 발화(상시
  비용)하고, 제안 의무는 이미 한 번 실측 반증→§4 완료 절차 편입→라이브 4/4 발동으로 검증됐다
  (0.1.1). 설계 스펙 §9 부활 조건("실사용에서 부재가 증명될 때") 미충족 — 미제안 사례가 실측되면
  재검토한다. "제안 후 거절"은 codex-review §4 완료 보고(실행 여부 명시)로 이미 구분된다.
  ③ *벤치마크 3회 재현·n=1 표기 보강* — 레거시 암 1회 $214·3.5h 로 재현 3회는 폐기 예정 시스템
  방어에 $650+ 소모이며, unhobble 결정의 근거는 벤치마크 단독이 아니라 2026-08-05 진단이
  선행(벤치는 확인 사격)이다. README §2 서술("같은 기능정의서를 … 실측했다")이 단일 실측임을
  이미 드러내므로 표기도 현행 유지.

### hcg-core 0.1.5 — 2026-09-07
- intake-audit 스킬 추가 — UX파트 바이브코딩 프로토타입 인수 진단(살림/수리/재제작 3등급,
  read-only, 컨벤션 조항 인용 의무). 이종 스택은 의도 추출 모드(계약 초안 역추출)로 전환.
  근거: AX기획실 개편 후 UX→프로덕트 인수 공정 표준화.

### hcg-core 0.1.4 — 2026-09-04

**hcg 프로파일 앱 템플릿 스택 표준 개정 (profile 0.1.0 → 0.2.0)** — 배포 시스템 실측
코호트(next 의존 27개 중 next 16 코호트 13개 = 최다) 기준으로 표준을 재정렬했다. 종전 템플릿
선언(next 15 · tailwind 3 · zod 3 · prisma 6)은 코호트 표준 대비 major 불일치 4건 + 누락 2건.

개정 선언(코호트 최빈 선언을 캐럿 하한으로): `next ^16.2.2` · `react`/`react-dom ^19.2.4` ·
`typescript ^5` · `tailwindcss ^4` · **`@tailwindcss/postcss ^4` 신규** ·
`@tanstack/react-query ^5.96.1` · `zustand ^5.0.12` · `react-hook-form ^7.72.0` ·
**`@hookform/resolvers ^5.2.2` 신규** · `zod ^4.3.6` · `@prisma/client ^7.6.0` ·
**`@prisma/adapter-mariadb ^7.6.0` 신규** · `prisma ^7.6.0`(devDependencies 유지 — 코호트 8:4) ·
`eslint-config-next ^16.2.2` · **`dotenv ^17` 신규**(Prisma 7 CLI 용).

**판단 근거**:

1. **의존 배치도 코호트 표준을 따랐다** — build-critical 패키지(typescript·tailwindcss·
   @tailwindcss/postcss)를 dependencies 로 이동. `.npmrc` `include=dev` 방어는 유지한다
   (@types·eslint·prisma CLI·dotenv 가 여전히 dev 에 있고, 이중 방어가 싸다).
2. **Tailwind 4 전환** — postcss 플러그인을 `@tailwindcss/postcss` 로 교체, `globals.css` 는
   `@import "tailwindcss"`, `tailwind.config.ts` 삭제(v4 자동 콘텐츠 감지). `postcss`·
   `autoprefixer` 명시 의존 제거(v4 내장).
3. **Prisma 7 전환** — v7 은 구조가 바뀐다: generator `prisma-client`(output 필수 →
   `lib/generated/prisma`, gitignore) · 접속 URL 정본은 `prisma.config.ts`(CLI 가 .env 를 자동
   로드하지 않아 dotenv 동봉) · 드라이버 어댑터 필수 → `@prisma/adapter-mariadb` 경유
   `lib/db.ts` 싱글턴 신설. `DATABASE_URL` 은 `mysql://` 그대로 둔다 — 어댑터가 `mariadb://` 로
   재작성함을 어댑터 7.10.0 소스로 실측 확인. `migrate dev`/`db push` 가 generate 를 자동 실행하지
   않는 v7 규율을 db-conventions·backend-conventions 스킬에 반영.
4. **eslint-config-next 16 은 flat-config 네이티브** — FlatCompat(`@eslint/eslintrc`) 경유가
   TypeError(circular structure) 로 깨지는 것을 렌더링 스모크로 실측. 서브패스 import
   (`eslint-config-next/core-web-vitals`·`/typescript`) 로 교체하고 `@eslint/eslintrc` 의존 제거.
   prisma 생성물은 lint ignore.
5. **CI 드리프트 게이트 v7 재설계** — 실측으로 3연쇄 결함 발견: ① `--to-schema-datamodel`
   플래그 제거 → `--to-schema` 로 교체 ② 빈 migrations 디렉터리는 `migration_lock.toml` 없이
   커넥터 판별 불가 → 게이트가 락 파일을 시드 ③ 마이그레이션 재생에 shadow DB 가 필수가 됐고
   `--shadow-database-url` 플래그도 제거(오직 `prisma.config.ts` 의
   `datasource.shadowDatabaseUrl`) → **contract-drift 잡에 MariaDB 서비스 컨테이너 추가** +
   `SHADOW_DATABASE_URL` 주입(prisma.config.ts 는 미설정 시 필드 생략 — 로컬 개발 흐름 무영향).
   임시 docker MariaDB 로 parity→exit 0 · 모델 추가 드리프트→exit 2 를 실측했다(게이트 검출력
   증명 — anti-overfit 가드).
6. **`env("DATABASE_URL")` 은 config 로드 시점 즉시 해석** — .env 가 아직 없는 부트스트랩
   직후에는 `prisma generate` 포함 모든 prisma CLI 가 실패한다. setupCommands 에 .env 시드
   단계(`.env.example` 복사, 존재 시 no-op, node 원라이너로 크로스플랫폼)를 추가해 해결·실측.
7. **레거시 `hcg-harness` 프로파일은 동결, 이행 의미론은 재정의** — 램프 프로파일의 구 스택
   선언은 그대로 두되(새 표준은 hcg-core 만 서빙), 앱 템플릿이 스택 세대를 넘어가면서 "이행본 ≡
   신규 init" 등식이 앱 레이어에서 깨졌다. 이행 재건을 **하네스 레이어 전용(`--no-app`)** 으로
   재정의했다 — 상세와 근거는 아래 hcg-harness 0.3.1 항목.

**검증(렌더링 스모크, rung-3)**: 템플릿을 토큰 치환으로 렌더링해 실측 — npm install(next 16.3.4 ·
tailwind 4.3.3 · zod 4.5.4 · prisma 7.10.0 으로 해소) → `prisma generate`/`validate`(.env 유무
양쪽) → lint(경고 0) → `tsc --noEmit` → vitest → `next build` → 드리프트 게이트(parity·drift
양방향) 전 단계 green.

### hcg-core 0.1.3 — 2026-09-01

**신규 스킬 `promoting-db-to-prod`** — 로컬/개발 DB → 운영 DB 서버 이관 런북 (dump → restore →
3중 검증). overtimeLog 운영 오픈에서 같은 절차를 하루에 두 번(도커→네이티브 단일화 · 76 운영
이관) 손으로 반복하며 확립한 실측 절차를 스킬화했다. 소비 프로젝트에서 writing-skills TDD 로
제작·검증 후 이식: 베이스라인(스킬 無) 에이전트는 WHAT 은 대체로 알지만 실행 환경 함정(파괴
명령 권한, `!` 프롬프트의 Git Bash 문법, 대화형 `-p` 행 걸림, URL 인코딩)을 전부 밟았고, 스킬
적용 후 두 시나리오(타 프로젝트 이관 · 대상 서버 미기록) 모두 통과했다.

**설계 판단 근거**:

1. **파괴 명령 인간 승인 원칙** — DROP·덮어쓰기 복원·계정 생성은 세션이 실행하지 않고 완성된
   한 줄 명령을 사용자 `!` 실행으로 위임한다. 비가역 조작의 승인 지점을 명령 실행 자체와
   일치시킨다(별도 "진행할까요?" 질문 불요).
2. **파라미터 확정 규칙의 이원화** — 초안은 "인프라 기본값, 다르면 확인" 이었으나 사용자
   지적으로 순환 논리(안 물으면 다른지 모른다)가 드러나 개정했다. 실측 가능한 값(DB 종류·서버
   버전·dev IP·클라이언트 경로)은 묻지 않고 검증, 실측 불가능한 값(운영 DB·WAS — 어디로
   보낼지)은 `project.md`(인스턴스 슬롯) → `.env.production` → 배포 문서/메모리 순 탐색 후
   없으면 반드시 질문. 조직 표준 IP 는 질문의 Recommended 제안값으로만 강등.
   **기각한 대안**: 인프라 값 하드코딩(타 조직 이식성 훼손 + 오서버 복원 위험) · 매번 전부
   질문(모든 모호성마다 묻는 것 자체가 실패 모드 — §1).
3. **검증은 ORM 경로 우선** — parity(`COUNT(*)` diff)·마이그레이션 상태를 DB 클라이언트 직접
   쿼리가 아닌 프로젝트의 Prisma/node 로 수행. 권한 프롬프트 마찰이 적고 프로젝트의 자연스러운
   도구를 쓴다. `information_schema.TABLE_ROWS` 는 근사치라 금지.

실행 함정 표(Git Bash 문법·SOURCE 복원·sandbox 마커·신→구 버전 스큐·cwd busy)는 2026-09-01
overtimeLog 실전에서 전부 실제로 부딪힌 것만 수록했다.

### hcg-core 0.1.2 — 2026-08-21

0.1.1 이 개발 머신에 설치된 시점(`5e7008c`) 이후 누적된 변경의 배포 단위 — 같은 버전 재푸시는
설치본에 도달하지 않으므로(아래 「배포 절차 문서 정정」 3번 실측) 여기서 범프해 확정한다.
포함: 방향성 불일치 4건 · 배포 절차 문서 정정 3건 · 앱 템플릿 `.npmrc` 운영 빌드 방어.

**배포 전 정합 점검 — 방향성 불일치 4건 (2026-08-11)**

동작은 실측으로 확인됐다(매니페스트 검증 3건 · 실엔진 init 30파일 + 마커 · 실엔진 upgrade
충돌 `.new` 보존 · SessionStart 3분기 · 단위 237/237). 그 위에서 문서·메타 문구가 hcg-core
교리와 같은 방향을 가리키는지 대조한 결과, **사용자·세션에 노출되는 안내** 4건이 어긋나 있었다.

1. **워크플로 `meta` 가 레거시 교리를 안내했다** — `migrate` 의 whenToUse 는 결합된 변경을
   "static plan→implement→qa pipeline" 으로 보내고, `converge` 는 계약 잠금+리뷰 게이트
   ("the gap the lock+review keeps authoritative")를 전제하며 제안 태스크를 `plan-agent` 에
   넘기라고 했다 — hcg-core 에는 셋 다 없다(파이프라인 폐지 · 잠금 해제 · 에이전트는 task-agent
   1종). `.js` 를 레거시와 byte-identical 로 유지한 정책의 부작용이다. **`meta` 블록은 그 정책의
   예외**로 확정했다 — `description`·`whenToUse` 는 워크플로 목록으로 세션 컨텍스트에 실리는
   표면이라, 실행 본문과 달리 "사본"으로 둘 수 없다. 라우팅 표(결합=세션 직접 · 독립 Task=
   `parallel-tasks`)에 맞춰 다시 쓰고 근거를 `workflows/README.md` 에 명문화.
2. **살아있는 문서 규율의 포인터가 깨져 있었다** — CHANGELOG 분리(`03077e8`) 이후에도
   `CLAUDE-core.md`(루트본·템플릿본)와 `codex-review` 스킬이 "README 변경 이력"을 가리켰다.
   CHANGELOG 자신은 "릴리스 단위 서술은 여기가 정본"이라 선언한다. 더 큰 문제는 `CLAUDE-core.md`
   가 **프로젝트로 렌더되는 파일**이라는 것 — 소비 프로젝트에는 그 README 가 애초에 존재하지
   않는다. "하네스 레포의 `CHANGELOG.md`" 로 통일했다(레거시 2벌 포함, 아래 0.3.0 항목).
3. **SessionStart 레거시 분기가 폐기된 절차를 안내했다** — "README 의 수동 이행 가이드를
   따르세요"는 0.3.0 이행 램프 이전 문구다. 같은 상황에서 레거시 플러그인 자신의 훅은
   `/hcg-harness:upgrade` 1회를 안내하고 있어 **두 플러그인이 서로 다른 절차**를 말하고 있었다.
   자동 절차로 통일하고 회귀 테스트를 붙였다(커맨드 존재 + 폐기 문구 부재 양방향 단언 —
   문구 드리프트는 테스트가 없으면 반드시 재발한다는 것이 이 레포의 이력).
4. **`docs/portable-instance-boundary.md` 에 레거시 경고가 없었다** — `install.md` 는 0.1.0 때
   레거시 전용 배너를 받았지만 이 문서는 누락됐고, README §8 의 표기도 install.md 에만 있었다.
   내용은 "HARNESS core = Pipeline ①–⑥" · 에이전트 셸 5종 · codex 게이트 래퍼 · 훅 4종 번들을
   *포터블*로 서술해 hcg-core 교리와 정면 충돌한다. 배너 + hcg-core 경계 포인터(README §1·§3 이
   정본 — 별도 문서를 새로 만들지 않는다)를 달았다.

공통 원인은 하나다 — **hcg-core 는 레거시에서 파일을 물려받았고, 물려받은 것의 "본문"만
검토했다.** meta·주석·배너처럼 실행되지 않는 텍스트가 검토를 빠져나갔고, 그중 사용자에게
노출되는 것들이 그대로 살아남았다. 버전은 당시 범프하지 않았다(0.1.1 을 미배포로 판단) —
직후 아래 「배포 절차 문서 정정」 3번 실측으로 그 전제가 깨져, 이 항목부터 0.1.2 로 배포된다.

**배포 절차 문서 정정 — 실제 갱신에서 드러난 3건 (2026-08-11)**

머신에 설치된 0.1.0 을 0.1.1 로 실제로 올려 보며 나왔다. 문서만 읽고는 알 수 없는 것들이라
팀 배포 1단계에서 그대로 막혔을 것이다.

1. **`claude plugin update` 는 전체 ID 를 요구한다.** README §6·§7 의 `claude plugin update
   hcg-core` · `hcg-harness` 는 `Plugin "hcg-core" not found` 로 **실패한다** — 팀이 받는 배포
   안내의 첫 명령이 듣지 않는 상태였다. `hcg-core@hcg-harness-marketplace` 로 교정. 짧은 이름
   해석은 **서브커맨드마다 다르다**(`install`·`enable`·`details` 는 받는다)는 것이 실측 결과라,
   "짧게 써도 되겠지"로 되돌아가지 않도록 근거를 README 본문에 함께 남겼다.
2. **user 스코프 갱신은 로컬 스코프 설치를 건드리지 않는다.** 프로젝트에 로컬로 설치된 사본이
   있으면 user 를 올려도 그 프로젝트는 구버전을 계속 로드한다 — 해당 디렉터리에서 `--scope
   local` 로 한 번 더 갱신해야 한다(실측: user 0.1.1 · local 0.1.0 공존). README §6 에 명시.
3. **한 번 설치된 뒤에는 같은 버전으로 아무리 푸시해도 도달하지 않는다** — README §6 의 배포
   규칙이 경고하던 상황을 실제로 밟았다. 0.1.1(`5e7008c`)을 설치한 뒤 `1234fd3` 이 푸시됐지만
   `marketplace update` + `plugin update` 는 `already at the latest version (0.1.1)` 로 끝났다.
   **미배포 릴리스에 변경을 누적하는 규율(버전 범프 금지)은 아직 아무도 설치하지 않았을 때만
   성립한다** — 설치가 한 대라도 일어난 뒤의 추가 변경은 그 머신에 영원히 도달하지 않는다.
   팀 배포 시점에 지켜야 할 것: **배포 직전 내용을 확정한 뒤 그 시점에 범프**하고, 그 전에
   설치해 본 개발 머신은 재설치로 맞춘다.

같은 점검에서 CHANGELOG 자신의 정렬도 고쳤다 — 머리말은 "시간 역순"이라 선언하면서 `hcg-core`
0.1.0 이 0.1.1 위에 있었다. 실제 구성(플러그인별 그룹 · 그룹 안에서 역순)대로 두 블록을 바꾸고
머리말을 그 구성에 맞췄다.

**앱 템플릿 `.npmrc` — 운영 NODE_ENV=production 빌드 실패 방어 (2026-08-21)**

운영 서버는 전역 `NODE_ENV=production` 이고 배포는 소스 설치 후 서버 빌드다(배포 파이프라인
npm 표준). npm 7+ 는 `NODE_ENV=production` 에서 `omit` 기본값이 `dev` 라 `npm install`/`npm ci`
가 devDependencies(typescript·@types·tailwind·postcss·prisma CLI)를 통째로 건너뛰고, TS
프로젝트의 `next build` 가 실패한다. CI 러너에는 NODE_ENV 가 없어 초록 → **운영에서만 깨지는
비대칭**이라 배포마다 재발했다. 앱 템플릿 `.npmrc` 에 `include=dev` 1줄 추가(실측: npm 10.9,
NODE_ENV=production 에서 dev 미설치 재현 → include=dev 로 복구). 기각 대안 — ① 빌드 필수
패키지를 dependencies 로 이동(dev/runtime 규약 훼손 + 런타임 비대) ② 배포 절차 문서에
`--include=dev` 명시(절차 규율 의존 — 습관적 `npm install` 한 번에 재발, fail-safe 아님)
③ `.npmrc` 에 `omit=` 빈 값(CLI `--omit=dev` 가 자연 오버라이드되는 장점까지 실측 확인했으나,
빈 값→빈 목록 강제는 미문서 동작이라 npm 이 파싱을 바꾸면 원 결함이 조용히 되돌아온다 —
비대는 참아도 회귀는 못 참는다). 부작용 1건 실측·주석 명시 — include 는 omit 보다 우선하므로
이 줄이 있으면 명시적 `npm ci --omit=dev` 도 dev 를 설치한다; 슬림 설치는 `npm ci --omit=dev
--include=`. 레거시 앱 템플릿(`hcg-harness/profiles/.../.npmrc`)에도 동일 적용 — 두 벌 중
한쪽만 고쳐지는 것이 이 레포의 실제 사고 패턴이다(0.1.1 두 벌 파일 사고).

### hcg-core 0.1.1 — 2026-08-07

settings 템플릿이 레거시 플러그인(`hcg-harness`)을 `enabledPlugins` 에서 `false` 로 명시
선언하도록 변경 — 이행된 프로젝트가 레거시 하네스와 hcg-core 를 동시에 활성 상태로 두어 훅
이중 발화·방법론 충돌을 겪지 않도록 한다.

**검증이 환경을 보게 만들기 (2026-08-10 · A/B 벤치마크 실측 반영)** — 근거는 세 관측:
① 단위 테스트 470건 green 인데 기능은 실서버 100% 실패(`$transaction` 모킹이 "렌더 10초 vs
트랜잭션 기본 타임아웃 5초"를 가림) ② `codex-review` 트리거 3종 해당인데 세션 전체에서 **발동
0회** ③ 개발 시드 11행에서는 인덱스 유무·N+1·풀스캔이 전부 똑같이 빨라 **신호 자체가 없음**.
셋의 뿌리가 같다 — **로직은 검증하는데 환경은 검증하지 않는다.**

- **§4 — rung-1 이 무력한 2경우**: (a) 경계를 모킹했다(DB 트랜잭션·파일 IO·바이너리 생성·외부
  어댑터) (b) 데이터 규모·배포 형태에 민감하다(목록·집계·문서 생성) → rung-3 을 **대체가 아니라
  추가로** 통과시킨다. 사다리가 "가장 강한 rung 하나"를 고르게 한 탓에 rung-3 이 rung-1 의
  열등한 대체재로 읽혔으나, 둘은 **직교**한다(rung-1 = 경계를 가정했을 때 로직이 맞는가,
  rung-3 = 그 경계 가정이 실제로 성립하는가). 상세·보고 형식은 `verification-ladder` 스킬.
- **§4 — codex-review 판정을 완료 절차에 편입**: 트리거 7종 해당 여부를 판정하고 해당하면
  제안한다(실행은 사용자 결정). **먼저 스킬 `description` 에 트리거 7종을 열거하는 안을 시도했다가
  라이브 검증에서 반증됐다** — description 이 시스템 프롬프트에 그대로 주입돼 있었고 트리거가
  명백히 성립했는데도 제안이 없었다. 항상 컨텍스트에 있는 것과 세션이 자기 상황에 대입하는 것은
  다른 문제이며, **작업 흐름 안(§4 완료 절차)에 있어야 발동**한다. 목록은 description 한 곳에만
  둔다(규칙을 두 곳에 쓰지 않는다).
- **§1 — 프로세스 밖 의존성은 스텁 우선**: 서버·계정·자격증명이 더 필요한 것(S3·메일·Redis)은
  어댑터 뒤 스텁으로 구현하고 **실제 연결만 질문**한다 — 기능은 완성하고 비가역 결정만 유보.
  §1 이 이미 "외부 부작용은 질문"이라 말하므로 새 규칙이 아니라 "질문하는 동안 무엇을 하는가"의
  보충이다.
- **`project.md` 「운영 규모」 슬롯 + init 질문 1개**: 비개발자가 업무 지식만으로 답할 수 있게
  인원 선택지(50/500/500+/모르겠음)로 묻고, 월 건수·보존·동시성은 파생한다. `contracts/` 에
  5번째 계약(`ops-spec.md`)을 만드는 안은 **기각** — 나머지 4종은 안 채우면 즉시 막히지만 이건
  안 채워도 개발이 굴러가 방치된다(위 ②가 그 전례).
- **`project.md` 「추가 도입」 + `task-agent` 실측 수치·환경 변화**: 표준 스택 밖 라이브러리
  도입을 기록하고, 의존성이 바뀌면 재설치 필요를 알린다. 벤치마크에서 두 암 모두 `pdf-lib` 을
  들여왔으나 **어느 쪽도 기록하지 않았다.**
- **`backend-conventions` — 서버 런타임 자산**: `node_modules` 를 런타임에 읽지 않는다(번들러
  트레이싱 밖 → standalone 에서 누락). 커밋 자산을 `process.cwd()` 기준으로, 포맷은 비압축
  (TTF > WOFF — 압축 해제가 요청마다 든다. 벤치마크에서 이 차이가 지불증 생성 10.7초 vs 0.3초).

**라이브 발동 검증 4/4**(실 MariaDB 프로젝트 3회 실행): codex 제안 · 운영 규모 실측(36만 행
A/B) · 모킹 경계의 실 DB 스모크 · 금지 3종(공수 추정·개선 후 수치 약속·질문으로 종료) 회피.
부수 확인 — 측정 의무화가 **과잉 최적화까지 차단**했다(지시받은 인덱스를 넣고 실측한 뒤 효용
없음을 발견해 계약서 근거를 실측 표로 교체).

> **주의 — 두 벌 존재하는 파일이 있다.** `CLAUDE-core.md` 와 `agents/task-agent.md` 는 플러그인
> 루트본(정본)과 `profiles/hcg/templates/.claude/` 템플릿본으로 **두 벌**이며, 프로젝트에 렌더되는
> 것은 **템플릿본**이다 — 루트본만 고치면 개정이 프로젝트에 도달하지 않는다. 실제로 이 개정
> 작업에서 `task-agent.md` 가 이 경로로 어긋난 채 커밋됐다(사람 눈으로 발견).
> **`scripts/template-sync.test.mjs` 가 재발을 막는다** — frontmatter 를 제외한 본문이 동일한지
> 검사하고(템플릿본은 frontmatter 에 프로젝트 스킬 바인딩을 더 갖는 것이 정상), 새 중복 파일이
> 생기면 `PAIRS` 미등록으로 걸린다. 드리프트 주입 → 실패 → 복원 → 통과로 **가드가 실제로 무는지**
> 확인했다.

**배포 전 검증 반영(2026-08-10)** — 같은 날 hcg-harness 0.3.0 에 넣은 매니페스트 정합 수정을 **같은 계보인 hcg-core 엔진에도 반영**
(`finalizeManifest` 동일 규칙). hcg-core 는 철거(retire)가 없어 오늘의 판정을 바꾸지 않는
무해한 변경이지만, 마커가 디스크를 오해하는 상태를 남기지 않는다 — 두 엔진이 갈라지면
다음 개정에서 한쪽만 고쳐지는 것이 이 레포의 실제 사고 패턴이었다(0.1.1 의 두 벌 파일 사고).

### hcg-core 0.1.0 — 2026-08-06

신규 플러그인 — unhobbled 하네스. 설계: 2026-08-05 unhobble 진단(레거시 파이프라인은 Fable 5
세대에서 순효과 음수)의 반전으로, 단일 세션 직접 수행이 기본이다.

- **구성**: 슬림 CLAUDE-core(~3KB, Operating Rules §0~§5 + 작업 라우팅 표) · `parallel-tasks`
  스킬(Task-축 병렬화 — 결합도 판정→풀스택 task-agent 병렬 dispatch→통합 검증) · `task-agent`
  1종(역할 5종 폐지) · 이식 스킬 5종(파이프라인 잔재 제거 — 불일치 보고는 tasks/TODO 가 아니라
  완료 보고, 계약 잠금 폐지) · 워크플로 3종(migrate·test-gen·converge — audit/review 는
  ultracode·`/code-review` 내장으로 대체) · SessionStart 훅 1종(마커 `.claude/.hcg-core.json`,
  레거시 마커 감지 시 혼용 경고) · `/hcg-core:init`(`--no-app` 선택형 앱 골격)·`:upgrade`.
- **비포함(Won't)**: 파이프라인 모드·codex 게이트·tasks/ 부기·모델 배정 매트릭스·qa-e2e·
  ui-standard 사본(AX 표준은 upstream `ax-wireframe` 를 frontend-conventions·task-agent·
  project.md 3곳에서 명시 참조)·자동 마이그레이터.
- **검토 반영(2026-08-06, push 전)**: contracts 템플릿 4종의 레거시 잔재 제거(역할·잠금 문구 →
  세션 소유 모델 — 세션이 사용자 합의 후 작성·수정, 구현은 준수+완료 보고), design-guide 를
  ax-wireframe 참조 기준으로 재작성(사본 토큰 표 제거 + **우선순위 규칙**: 충돌 시 design-guide
  의 명시 기록 오버라이드가 전사 기본값보다 우선, 무기록 이탈 금지 — frontend-conventions·
  project.md·task-agent 에도 동일 명시), shared-types 스텁 `.ts`(typed SSOT) 전환,
  `docs/install.md` 레거시 전용 고지 추가.
- **커밋 규율 1줄(2026-08-06 deepsearch 검토)**: §4 끝에 "검증 통과 작업 단위마다 커밋 — git 이
  세션 간 핸드오프·재개의 원장, 메시지에 검증 요약" 추가. 근거: 세션 의도치 않은 종료 시 재개의
  유일한 약점이 미커밋 창이며, 구조화 핸드오프는 모델 세대를 넘어 살아남는 하네스 4요소 중 하나
  (2026 harness engineering 실측 — 같은 모델·다른 하네스 = SWE-bench 22점 차).
- **codex-review 온디맨드 재도입(2026-08-06 딥다이브)**: 상시 게이트는 여전히 비포함 — 뺀
  이유(동기 5–15분 + D9 분류 노동이 모든 변경의 기본 경로에 박힘)는 게이트라는 *형태*의 문제였고,
  교차모델 리뷰의 가치 자체(레거시 Phase 33 에서 workflows 의 fail-open 결함 F7~F13 검출)는
  실증됐기 때문. 재도입 형태: 슬림 `codex-review` **스킬**(게이트 아님) — **닫힌 트리거 7종**
  (스키마 이관·auth·결제/외부 부작용·동시성 invariant·보안 표면·릴리스 직전·긴 세션 끝 대량
  신규)에서 세션이 **제안 의무**·사용자 결정·**백그라운드 실행**(동기 대기 금지)·D9 핵심만
  (정확성·계약 위반만 액션, 갭/개선은 부록 — phase-meta·BUG 부기 전무)·fail-open(실패는 "실행
  못 함"으로 보고, 거짓 통과 금지). 라우팅 표에 1행 추가. wrapper 스크립트 없음 — 레거시
  wrapper 의 실가치(D9 포커스 주입·빈 diff 가드)를 스킬 절차로 흡수해 프로젝트 배선 제로.
  동시에 bootstrap.mjs 의 codex 데드코드(`--no-codex`·`CODEX_*` 토큰·`codexFiles`·marker
  `choices.codex`) 제거 + 회귀 테스트 1건 추가.
- **무인 실행 러너 추가(2026-08-07 A/B 벤치마크 실측 반영)**: `scripts/run-headless.mjs` —
  모델별 사용량 한도로 세션이 끊기면 `--fallback` 모델로 같은 세션을 자동 재개한다(위
  「무인 실행」 절). **세션 안의 지시로는 불가능**하다는 것이 설계 근거 — 한도는 세션
  프로세스를 즉시 죽여 지시를 실행할 주체가 남지 않고, CLI `--fallback-model` 은 모델
  overloaded/unavailable 전용이라 사용량 한도에 미발동한다(한도 상태에서 재현). 실측으로
  확정한 4가지: ① 한도로 죽은 실행의 JSON 에도 `session_id` 가 있어 0턴 세션도 재개 가능
  ② `subtype` 은 오류 시에도 `"success"` 라 판정 금지(exit code + `is_error` 사용)
  ③ 재개 시 **원 프롬프트를 다시 실어야 함** — 첫 턴에 한도가 걸리면 이력이 비어 있어
  "이어서 하라"고만 하면 재개 세션이 아무 일도 않고 정상 종료(라이브 재현 후 수정)
  ④ 모델별 한도와 계정·세션 한도는 분리 — 후자는 모델을 바꿔도 막히므로 폴백을 시도하지
  않는다. `--verify` 로 완주를 외부 검증(exit 10 = 조용한 미완주)해 `verification-ladder`
  를 오케스트레이션 층에 적용한다. 단위 테스트 15건 추가 + bootstrap 스모크의 버전 리터럴
  제거(plugin.json 대조 — 범프마다 깨지던 것). 이 변경 자체는 플러그인 버전 범프 대상이 아니었다
  (0.1.0 유지) — 이후 0.1.1 로의 범프는 위 항목 참조.

### hcg-harness 0.3.1 — 2026-09-04

**이행 = 하네스 레이어만 (앱 불가침)** — hcg-core 0.1.4 가 앱 템플릿 스택을 한 세대 올리면서
(Next 16 · Tailwind 4 · Prisma 7), 이행 램프의 "철거 후 gap-fill 재건(앱 포함)" 이 깨졌다:
구 세대 앱 위에 새 세대 파일(`prisma.config.ts` · `lib/db.ts`)이 gap-fill 로 끼어들어 설치되지
않은 패키지를 import 하는 파손 상태를 만들고, 새 템플릿에서 사라진 `tailwind.config.ts` 는
고아로 남는다(마이그레이션 스모크 3건이 이를 검출 — 우연이 아니라 설계 전제의 만료).

**개정**: ① 재건(`/hcg-core:init`)은 **항상 `--no-app`** — 하네스 레이어(contracts · .claude ·
CLAUDE.md)만 hcg-core 가 관리하고, 앱(`{{APP_DIR}}/**`)과 그 CI(`.github/`)는 사용자 소유로
불가침. ② 철거 대상에서 `.github/workflows/ci.yml` 제거 — 구 앱과 스택이 정합한 것은 레거시
CI 이므로 앱과 함께 남긴다(종전엔 삭제 후 새 본 재생성에 의존했다). ③ 앱 스택을 hcg 새 표준으로
올리는 것은 이행 밖의 **별도 과업**으로 검토 목록에 싣는다.

**기각한 대안**: 이행 시 앱도 새 세대로 재조립(gap-fill 확대) — 동작하는 사용자 앱을 이행이라는
이름으로 파손하는 것과 같다. 스택 업그레이드는 검증 사다리를 갖춘 명시적 과업이어야 한다.
마이그레이션 스모크는 하네스 레이어 등식 + **앱 불가침 단언**(구 파일 보존 · 새 세대 파일 미주입 ·
레거시 ci.yml 잔존)으로 재작성.

### hcg-harness 0.3.0 — 2026-08-07

이행 램프 — 레거시 하네스를 hcg-core 로 넘기는 다리. 훅 4종(PreToolUse 계약+파괴 가드 ·
PostToolUse lint · SessionStart 컨텍스트 · Stop phase-gate) → **2종**(SessionStart 컨텍스트+이행
안내, PreToolUse 파괴적 명령 가드만 matcher `Bash|PowerShell` 로 새 런처 `run-destructive-guard.mjs`
경유 복원 — 계약 잠금 G1/G3 는 이 런처가 `HARNESS_CONTRACTS_WRITE=1` 로 꺼둔 채 유지)으로 다이어트,
플러그인 배선에서 빠진 2종(PostToolUse lint · Stop phase-gate)의 hook 스크립트는 복사 설치(§1B)
수동 배선용으로 번들에 남는다.
SessionStart 는 기존 phase/이슈 컨텍스트 주입에 **이행 안내 배너**(레거시 마커 프로젝트에
`/hcg-harness:upgrade` 권유)를 더한다. **`/hcg-harness:upgrade` 재정의**: 종전의 마커+매니페스트
템플릿 재동기화 대신, 철거(retire) → `.claude/project.md` 섹션 정합화 → `/hcg-core:init --gap-fill`
재건 → 이행 완료 단언 7종을 수행한다. 신설 **`--mode retire` 엔진**(`scripts/bootstrap.mjs`):
`retiredFiles`(delete·archive·replaceIfPristine) 3버킷을 프로파일에서 선언적으로 읽어
managed 미수정 파일은 삭제, 사용자 수정본은 `.legacy` 백업 후 삭제, user-owned 자산은
`docs/legacy-harness/` 로 아카이브(무수정 대응물은 교체 허용, 수정본은 원 위치 보존 + 검토
사유 보고) — 이행 후 고아 파일 0을 스모크로 단언한다. 레거시 5-agent·9-skill·명령 표면은
아직 이행하지 않은 프로젝트를 위해 그대로 유지된다. 신규 설치는 권장하지 않으며 잔류도 지원
대상이 아니다 — 전원 hcg-core 로 이행한다(설계 결정, 이하 워크플로 코드리뷰 개정 E 참조).

#### 배포 전 검증 반영 — 구버전 이행 결함 3건 (2026-08-10)

**구버전 실사용 경로 실측 검증에서 나온 이행 결함 3건 수정.** 0.1.1·0.1.5·0.2.1·0.2.2 각
버전의 실제 bootstrap 엔진으로 프로젝트를 만들어 0.3.0 이행 램프를 태워본 결과 — 단일 버전
경로는 고아 0 으로 통과했지만, **릴리스마다 재동기화를 돌린 실사용 경로**에서 결함이 드러났다.
최초 이행 스모크가 `orphans == 0` 을 단언하면서도 그 상태를 만들지 않아 놓친 것들이다.

- **`<파일>.new` 잔재가 이행 후 남았다.** 구버전은 릴리스마다 `/hcg-harness:upgrade` 재동기화를
  권했고, 관리 파일을 고친 프로젝트는 그때마다 `<파일>.new` 를 얻었다. 실측에서 `CLAUDE.md.new` ·
  `.claude/agents/qa-agent.md.new` 가 이행 후 고아로 남아 **죽은 5-에이전트 정의를 계속 노출**했다.
  → `planRetire` 가 철거 대상 경로의 `.new` 를 `docs/legacy-harness/` 로 **회수**한다.
  **지우지 않는 이유**: 사용자가 병합 중이었을 수 있다 — 이 릴리스는 사본 없이 사용자 작업을
  없애지 않는다는 기존 원칙을 그대로 따른다. 선언 목록 밖 경로의 `.new` 는 불가침.
- **마커가 user-owned 파일에 대해 거짓말을 했다 → 철거 오분류.** `buildManifest` 는 렌더 결과를
  그대로 적어, upgrade 가 **일부러 쓰지 않은** 파일(user-owned 스킵 · `.new` 충돌 · gap-fill 스킵)
  까지 새 템플릿 해시로 덮어썼다. 그 어긋남이 `planRetire` 의 pristine 판정을 뒤집어, 아무도
  건드리지 않은 `.claude/skills/playwright-e2e/SKILL.md` 가 "사용자 수정본"으로 keeps 에 빠졌다
  (0.1.1 → 0.2.2 upgrade 후 실측). 결과적으로 죽은 `front 에이전트`·`pnpm --filter` 를 가리키는
  레거시 스킬이 이행 후에도 살아남고, 리포트는 그것을 **사용자 수정으로 잘못 안내**했다.
  → 신설 `finalizeManifest`: 마커는 "하네스가 **마지막으로 쓴 것**"만 기록한다(① 이번에 쓴 경로 →
  템플릿 해시 · ② 디스크가 이미 템플릿과 동일 → 템플릿 해시 · ③ 이전 기록 이월 · ④ 그 밖 →
  항목 없음). **기각한 대안**: "마커 = 디스크 현재 상태"로 단순화하는 안 — `.new` 충돌 파일의
  사용자 수정본까지 pristine 으로 만들어 **백업 없이 삭제**하게 된다(단위 테스트로 고정).
  **한계(중요)**: 이 수정은 새 오염을 막을 뿐 **이미 구버전 엔진이 쓴 마커는 되돌리지 못한다** —
  0.1.x·0.2.x 시절 재동기화를 거친 실제 프로젝트는 이미 어긋난 마커를 들고 있고, 0.3.x 의
  `/hcg-harness:upgrade` 는 재동기화가 아니라 이행이라 고쳐 쓸 기회도 없다(실측 재현에서 이행
  후에도 그 스킬이 `keeps` 에 남는다). 되살릴 수 없는 정보를 추측으로 메우지 않기로 하고,
  대신 **`keeps` 사유에서 단정을 뺐다** — "사용자 수정본"이라고 못 박던 문구를 "사용자
  수정본이거나 구버전 매니페스트 드리프트"로 바꾸고 확인 절차(내용을 열어보고 손대지 않은
  스텁이면 삭제 후 gap-fill 재실행)를 `upgrade.md` §7 검토 목록에 명시했다. 사유를 단정하면
  사용자는 손대지 않은 레거시 스텁을 자기 작업물로 알고 그대로 둔다 — 그것이 실제 피해였다.
  hcg-core 쪽은 `/hcg-core:upgrade` 가 살아있는 재동기화 경로라 이 수정의 이득을 그대로 받는다.
- **두 마커 공존 시 철거가 hcg-core 산출물을 파괴할 수 있었다.** 철거 판정은 레거시 마커의
  매니페스트와 디스크를 비교하므로, hcg-core 가 쓴 파일은 매니페스트에 없어 "사용자 수정본"으로
  오인된다. 레거시 위에 `/hcg-core:init --gap-fill` 을 먼저 돌린 프로젝트에서 **hcg-core 가 방금
  만든 `.github/workflows/ci.yml` 을 `.legacy` 백업 후 삭제하는 계획**이 실제로 나왔다.
  `upgrade.md` §0 이 산문으로 금지했지만 엔진은 막지 않았다 — 판단을 절차 준수에만 맡기는 것이
  이 결함의 본체다. → `--mode retire` 는 `.claude/.hcg-core.json` 이 있으면 `coreMarkerPresent:true`
  로 **fail-closed**(dry-run 도 계획을 내놓지 않는다 — 금지된 상태에서 계획을 보여주면 그대로
  진행하게 된다). **override 플래그를 두지 않은 이유**: 이 상태에서 철거가 옳은 경우가 없고,
  탈출구를 만들면 정확히 그 파괴 경로가 다시 열린다. 공존 상태의 정리 절차는 §0 분기에 있다.

**회귀 테스트 18건**(단위 12 · 실파일 4 · 이행 end-to-end 2 — 불가침 가드 2건 포함). 수정 전 엔진에
걸어 **실제로 실패하는지 확인**했다(통합 5건 실패 · 단위 파일은 링크 실패). 이행 스모크에
"릴리스마다 upgrade 를 돌린 프로젝트" 시나리오를 추가해, `orphans == 0` 단언이 이제 그 상태를
실제로 통과한다.

#### 배포 전 정합 점검 반영 (2026-08-11)

`CLAUDE-core.md`(루트본·템플릿본 2벌)의 개정 근거 기록 포인터를 "변경 이력(README)" →
"하네스 레포의 `CHANGELOG.md`" 로 교정 — CHANGELOG 분리(`03077e8`) 이후 끊긴 포인터이고, 이
파일은 프로젝트로 렌더되므로 소비 프로젝트에는 README 가 존재하지 않는다. 같은 개정을 hcg-core
쪽에도 적용했다(위 0.1.1 항목 2). 레거시 이행 안내 문구는 이미 `/hcg-harness:upgrade` 자동
절차를 가리키고 있어 그대로 두고, 어긋나 있던 hcg-core 훅 쪽을 이쪽에 맞췄다.

### 0.2.2 — 2026-08-05

유지보수 라인(v0.2-maintenance) 패치 — CLAUDE-core 의 자기모순 해소 + 모델 배정 매트릭스 폐지. 기존 프로젝트는 `/hcg-harness:upgrade` 로 에이전트·CLAUDE-core 재동기화 권장. `.claude/project.md` 「모델 배정」은 사용자 소유라 수동 반영(해소표 삭제).

- **모델 배정 매트릭스 폐지 (전 에이전트 inherit)**: 0.2.0 의 MoSCoW×난이도 티어 강등은 실패 방향 분석이 반쪽이었다 — 규율을 *놓친* 방향(inherit)은 비용 증가에 그치지만, 규율을 *지킨* 방향(T1/T2 강등)이 품질 저하 → QA 재작업 루프였고 재작업 비용이 토큰 절감을 상회했다. Task 라인 `난이도:`·`티어:` 필드, qa 티어 상향 규칙, project.md 「모델 배정」 해소표 폐지. plan-agent·qa-agent·pipeline-phase 스킬(fast_path_log `tier:` 필드 포함) 동기 갱신. 워크플로·codex 게이트는 종전대로 이 체계 밖.
- **설계 승인 체크포인트 ①.5 조건부화**: 전 Phase 하드 블록 → §1 판정(가역성×비용) 연동. 되돌리기 어려운 결정(`contracts/` 신설·변경, 스키마/마이그레이션, auth·결제·데이터 삭제/이관·외부 부작용) 포함 시에만 승인 대기, 그 외에는 요약 고지 후 바로 dispatch(veto 가능). §1 "Asking on every ambiguity is its own failure mode" 와의 자기모순 해소.
- **QA 루프 상한**: "qa 통과할 때까지 ⑤⑥ 반복" 의 무한 루프에 상한 도입 — 동일 이슈 2회 연속 FAIL 시 사용자에게 설계 재검토 에스컬레이션(수렴하지 않는 QA 루프는 설계 결함 신호).
- **§0 사용자 오버라이드 명문화**: "직접 코드 작성 금지" 절대어와 §0("Explicit instructions from the user in chat always override these defaults")의 충돌 해소 — 사용자 명시 지시는 파이프라인 의무를 오버라이드하며, 오버라이드 시에도 검증 사다리(§4)는 적용.
- **fast-path veto 시맨틱 명확화**: 사전 고지 후 응답을 기다리지 않고 진행, veto 도착 시점부터 풀 파이프라인 전환(종전 문구는 대기 여부 미명세).
- **byte-verbatim 동결 해제**: 방법론 문서를 버전 관리되는 살아있는 문서로 전환 — §0~§5 개정 시 변경 이력에 근거를 남긴다.

### 0.2.1 — 2026-07-24

- **마커 harnessVersion 하드코딩 제거**: `bootstrap.mjs` CLI 가 마커에 찍는 `harnessVersion` 을 하드코딩 fallback 대신 **플러그인 자신의 `.claude-plugin/plugin.json` 에서 읽어** 기록한다(`readOwnPluginVersion`). 0.2.0 설치 테스트에서 발견 — 신규 init 마커가 구버전(0.1.5)으로 찍혀 doctor 가 version-skew 오경보를 냈고 upgrade 로도 해소되지 않았다. 이제 upgrade 도 plugin.json 버전으로 재도장해 skew 가 자가 해소되며, 릴리스마다 리터럴을 수동 범프할 필요가 없다(리터럴은 미가독 시 최후 방어로만 유지). 회귀 테스트 2건 추가(128 → 130).

### 0.2.0 — 2026-07-23

- **Task 기반 동적 모델 배정**: plan-agent 가 Task 생성 시 MoSCoW × 난이도로 티어(T0/T1/T2)를 도출해 Task 라인에 기록하고, 오케스트레이터가 spawn 시 `Agent` tool `model` 파라미터로 오버라이드한다(CLAUDE-core §모델 배정 매트릭스 신설). plan = T0 고정, qa = Phase 구현자 max +1 단계(상한 T0), fast-path 는 should 간주 + `fast_path_log.tier` 기록. 구체 모델 alias 는 project.md 「모델 배정」 해소표에만 존재(기본 T1=opus · T2=sonnet) — 모델명 하드코딩 없음(0.1.3 취지 유지). 에이전트 frontmatter 는 `model: inherit` 그대로.
- **기존 프로젝트 주의**: `.claude/project.md` 는 사용자 소유라 `/hcg-harness:upgrade` 가 덮어쓰지 않는다 — 「모델 배정」 해소표는 수동 반영(또는 `.new` 병합) 필요. 에이전트·CLAUDE-core 는 upgrade 로 재동기화된다.

### 0.1.5 — 2026-07-15

기존 프로젝트는 `apps/web/package.json` 이 user-owned 이므로 preinstall 가드·engines 를 수동 반영한다.

- **배포 서버 표준 스펙 명시 (HCG 규정)**: node 22.13.0 · npm 10.9.2 · pm2 7.0.3 — README·install.md §0 요구사항에 명문화. 생성 앱 engines 를 배포 타깃에 맞춰 `node>=22`(npm>=10 유지)로 상향.
- **npm 전용 이중 가드**: 생성 `package.json` 에 ① `"packageManager": "npm@10.9.2"`(배포 서버 npm 버전 고정 — pnpm 10 이 설치 시도 시 **아무것도 만들기 전에** 즉시 거부, 실측 검증) + ② preinstall `npx only-allow npm`(packageManager 필드를 무시하는 yarn 1.x 등 차단, 심층 방어 — 단 pnpm 은 preinstall 을 설치 후 실행하므로 ①이 1차 가드). 습관적 `pnpm install` 이 조용히 성공해 잠금·node_modules 를 오염시키는 함정 제거. `.npmrc` engine-strict 와 함께 npm 표준을 기계 강제.
- **버전 표기 동기화**: 0.1.5 (프로파일 0.1.3).

### 0.1.4 — 2026-07-15

기존 설치 프로젝트는 플러그인 업데이트(①·②) 후 ③ `/hcg-harness:upgrade` 권장 — managed 파일(CI·에이전트·스킬)의 npm 전환이 전파된다. **user-owned 파일은 수동 이관 필요**: `apps/web/package.json` engines(`npm>=10`), `.npmrc`(`engine-strict=true`) 추가, `pnpm-lock.yaml` 삭제 후 `npm install`로 `package-lock.json` 생성·커밋.

- **패키지 매니저 npm 전환 (pnpm → npm)**: 배포 파이프라인 규정(npm · 소스에서 설치)에 맞춰 HCG 프로파일 전환. `profile.json`(packageManager·setupCommands `npm install`/`npx …`) · CI 템플릿(`npm ci` + `package-lock.json` 캐시, pnpm/action-setup 제거) · codex 게이트 호출 규약(`npm run codex:review -- <base_sha>` — npm 은 인자 전달에 `--` 필요) · doctor 잠금 센티널(`package-lock.json`) · playwright webServer(`npm run dev`) 일괄 갱신.
- **engines 가드 강제 유지**: npm 은 engines 를 경고만 하므로 생성 앱에 `.npmrc`(`engine-strict=true`)를 동봉해 pnpm 시절의 버전 가드 강제성을 보존. engines 는 `node>=20` / `npm>=10`.
- **버전 표기 동기화**: 0.1.4 (프로파일 0.1.2).

### 0.1.3 — 2026-07-10

기존 설치 프로젝트는 플러그인 업데이트(①·②) 후 ③ `/hcg-harness:upgrade` 권장 — 에이전트 정의(managed)의 모델 고정 해제가 전파된다.

- **모델 고정 해제(`model: inherit`)**: 에이전트 5종 frontmatter 의 `opus`/`sonnet` 고정을 `inherit`(세션 모델 상속)로 교체 — 상위 모델 세션에서 서브에이전트가 구세대 모델로 강등되던 제약 제거. CLAUDE-core fast-path 의 "동급(Opus)" 규칙을 상대 티어 문구(**구현자와 같은 티어 이상**)로, project.md 「모델 배정」을 템플릿 기본값에서 **인스턴스 결정 슬롯**으로 전환(하위 티어 고정은 프로젝트별 선택).
- **harness doctor 슬림 v1**: `scripts/doctor.mjs` — marker(부트스트랩)·version-skew·layout·stale-sentinel(잠금 꺼짐)·codex-wiring(opt-out 인지)·ci·toolchain·placeholders 8종 진단, error 시 exit 1. `docs/install.md` §3 결정론 항목의 기계화(훅 발화 실측 등 라이브 항목은 수동 유지).
- **버전 표기 동기화**: 0.1.3.

### 0.1.2 — 2026-07-10

기존 설치 프로젝트는 위 **플러그인 업데이트** 절차로 반영한다(①·② 필수, init 템플릿 변경 포함이므로 부트스트랩된 프로젝트는 ③ `/hcg-harness:upgrade` 권장 — CI 워크플로가 새로 생성된다).

- **CI 이중화**: init 템플릿에 `.github/workflows/ci.yml` 렌더 — core(lint/tsc/test/build) + contract-drift(prisma validate·migrate diff `--exit-code`) 잡, E2E(MariaDB 서비스 컨테이너) 잡은 주석 opt-in. 에이전트의 수기 검증 기록(phase-meta)과 기계 재검증을 이중화한다. 플러그인 repo 자체에도 훅·bootstrap 테스트 CI 추가(ubuntu+windows 매트릭스).
- **contracts-guard G3 (셸 쓰기 차단)**: `echo x > contracts/…`·`tee`·in-place `sed`·`rm/mv/touch`·`cp`(dest)·PS `Set-Content` 류의 셸 쓰기를 Edit 와 동일 잠금으로 거부 — G1 의 가장 뻔한 우회를 폐쇄. PreToolUse matcher 에 `PowerShell` 추가, G2 에 `Remove-Item -Recurse -Force` 루트 패턴 추가.
- **세션 중 계약 잠금 해제 — 센티널**: `.claude/contracts-unlock` 파일 존재 = 해제. hook env 는 기동 시 고정이라 plan 역할이 세션 중 스스로 해제(생성)·재잠금(삭제)할 수 있는 유일한 경로. 기동 시 `HARNESS_CONTRACTS_WRITE=1` 은 대안으로 유지.
- **서브에이전트 훅 발화 실측**: PreToolUse 가 서브에이전트 tool call 에도 발화함을 실측 확인(2026-07-10, Windows·플러그인 훅) — contracts lock 이 위협 모델의 핵심인 구현 서브에이전트를 실제로 커버. `docs/install.md` §3 · `docs/portable-instance-boundary.md` 에 기록.
- **fix — userOwnedGlobs 토큰화**: `renderProfile` 이 `userOwnedGlobs` 에도 `{{APP_DIR}}` 등 토큰을 치환하고, hcg 프로파일 glob 을 `apps/web/**` → `{{APP_DIR}}/**` 로 교체(프로파일 0.1.1). 종전에는 init 에서 appDir 를 기본값과 다르게 고르면 앱 파일이 managed 로 잘못 분류되어 upgrade 가 사용자 앱 코드를 덮어쓸 수 있었다. 토큰 없는 리터럴 glob 은 종전대로 동작.
- **버전 표기 동기화**: `plugin.json` · `marketplace.json` · `package.json` · bootstrap 마커 fallback 을 0.1.2로 통일.

### 0.1.1 — 2026-07-07

0.1.0 표기 이후 누적된 변경분 릴리스. 기존 설치 프로젝트는 위 **플러그인 업데이트** 절차로 반영한다(①·②는 필수, 이번 릴리스는 init 템플릿 변경을 포함하므로 부트스트랩된 프로젝트는 ③ `/hcg-harness:upgrade`도 권장).

- **설계 승인 체크포인트(①.5)**: pipeline에 plan 완료 → 사용자 설계 승인 → 구현 dispatch 순서를 강제. 승인 전 구현 에이전트 투입 금지.
- **AX UI 표준 통합**: init이 AX 스킬 4종을 자동 설치(`install-ax`)하고, 내장 `ui-standard` 스킬 + `contracts/design-guide` 시드를 제공.
- **codex 리뷰 게이트 opt-in/out**: init에서 사용 여부를 선택. `--no-codex` 시 codex 관련 파일 렌더 제외, 선택이 마커에 기록되어 upgrade에도 지속, 게이트/훅이 opt-out을 인지.
- **engines 가드**: 생성되는 `package.json`에 `node>=20` / `pnpm>=9` 명시.
- **버전 표기 동기화**: `plugin.json` · `marketplace.json` · `package.json` · bootstrap 마커 fallback을 0.1.1로 통일.

### 0.1.0 — 2026-06-24

초기 릴리스 — 포터블 하네스(5 agent shell · 프로세스/스택 스킬 · 4 hooks · 5 workflows) + `/hcg-harness:init` · `:upgrade` 자동 부트스트랩(HCG 프로파일).
