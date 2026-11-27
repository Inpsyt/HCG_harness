// Prisma 7 은 드라이버 어댑터가 필수 — MariaDB/MySQL 은 @prisma/adapter-mariadb.
// 어댑터가 mysql:// URL 을 mariadb:// 로 재작성하므로 DATABASE_URL 은 mysql:// 그대로 쓴다.
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient } from "./generated/prisma/client";

// 커넥션 풀 기본값. 드라이버 기본은 minimumIdle = connectionLimit(10) 이라 유휴 회수가 꺼져
// 있다 — 트래픽이 없어도 프로세스마다 연결 10개를 계속 쥔다(공용 DB 서버의 max_connections 를
// 잠식). 한가할 때는 minimumIdle 까지 반납하도록 낮춘다. idleTimeout(초)은 서버 wait_timeout
// 보다 짧아야 한다. 배포별 조정은 코드가 아니라 DATABASE_URL 쿼리로 한다 — 거기 적힌 값이 이긴다
// (예: mysql://…/db?connectionLimit=5).
const POOL_DEFAULTS = { connectionLimit: "10", minimumIdle: "2", idleTimeout: "300" };

const poolUrl = () => {
  const raw = process.env.DATABASE_URL as string;
  try {
    const url = new URL(raw);
    for (const [key, value] of Object.entries(POOL_DEFAULTS)) {
      if (!url.searchParams.has(key)) url.searchParams.set(key, value);
    }
    return url.toString();
  } catch {
    return raw; // 파싱 불가한 값은 그대로 넘겨 어댑터가 원래 오류를 내게 한다.
  }
};

const createClient = () => new PrismaClient({ adapter: new PrismaMariaDb(poolUrl()) });

// dev 핫리로드마다 새 커넥션 풀이 생기지 않도록 globalThis 에 싱글턴을 유지한다.
const globalForPrisma = globalThis as unknown as { prisma?: ReturnType<typeof createClient> };

export const prisma = globalForPrisma.prisma ?? createClient();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
