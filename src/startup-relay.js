import net from "node:net";
import { localEndpoint } from "./config.js";

// 桌面在工具管道生成前就会连接。先保留 TCP 连接，运行时就绪后原样转发；
// 不解析 WebSocket，保留桌面原有的握手、压缩和消息边界，同时原生支持多客户端并发连入。
export async function startupRelay(endpoint) {
  const address = new URL(localEndpoint(endpoint));
  const clients = new Set();
  const waiting = new Set();
  let target;
  let closing;

  function forward(client) {
    waiting.delete(client);
    if (client.destroyed) return;
    const upstream = net.connect(target);
    client.once("close", () => upstream.destroy());
    upstream.once("error", () => client.destroy());
    upstream.once("close", () => client.destroy());
    upstream.once("connect", () => {
      client.pipe(upstream);
      upstream.pipe(client);
    });
  }

  const server = net.createServer({ pauseOnConnect: true }, (client) => {
    clients.add(client);
    client.on("error", () => {});
    client.once("close", () => {
      clients.delete(client);
      waiting.delete(client);
    });
    if (target) forward(client);
    else waiting.add(client);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(address.port), address.hostname.replace(/^\[|\]$/g, ""), resolve);
  });

  return {
    connect(runtimeEndpoint) {
      const runtime = new URL(localEndpoint(runtimeEndpoint));
      target = { host: runtime.hostname.replace(/^\[|\]$/g, ""), port: Number(runtime.port) };
      for (const client of waiting) forward(client);
    },
    close() {
      if (closing) return closing;
      for (const client of clients) client.destroy();
      closing = new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      return closing;
    },
  };
}
