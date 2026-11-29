import { configFromEnv } from "./config";
import type { FaultPoint, TestHooks } from "./context";
import { createGateway } from "./server";

/**
 * 入口：tsx src/main.ts。配置见 config.ts。
 *
 * 故障注入（仅测试）：只有 COLLAB_GW_TEST_FAULTS=1 时才读取 COLLAB_GW_TEST_CRASH_AT，
 * 在定稿事务对应位置 SIGKILL 本进程（AC-10）。生产不设置这两个变量，路径默认关闭。
 */
const FAULT_POINTS: FaultPoint[] = ["after-attempt", "after-mktag", "after-prepare", "after-commit"];

function testHooksFromEnv(): TestHooks {
  if (process.env.COLLAB_GW_TEST_FAULTS !== "1") return {};
  const p = process.env.COLLAB_GW_TEST_CRASH_AT as FaultPoint | undefined;
  return p && FAULT_POINTS.includes(p) ? { crashAt: p } : {};
}

const gw = await createGateway(configFromEnv(), testHooksFromEnv());
console.log(`[git-gateway] listening on ${gw.port}`);

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    void gw.close().then(() => process.exit(0));
  });
}
