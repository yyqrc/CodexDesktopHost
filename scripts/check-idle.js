import { AppServerClient } from "../src/app-server-client.js";
import { config, localEndpoint } from "../src/config.js";
import { safeError } from "../src/security.js";

let client;
try {
  const endpoint = localEndpoint(process.argv[2] || config.endpoint);
  client = new AppServerClient({ endpoint, requestTimeoutMs: 5000 });
  await client.connect();
  let cursor;
  let active = 0;
  do {
    const page = await client.request("thread/loaded/list", { ...(cursor ? { cursor } : {}) });
    for (const id of page.data || []) {
      const result = await client.request("thread/read", { threadId: id, includeTurns: false });
      if (result.thread?.status?.type === "active") active++;
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (active) throw new Error(`共享底座还有 ${active} 个任务运行，请先等待完成或在桌面明确停止。`);
} catch (error) {
  process.stderr.write(`无法确认共享底座空闲状态：${safeError(error)}\n`);
  process.exitCode = 1;
} finally {
  await client?.close();
}
