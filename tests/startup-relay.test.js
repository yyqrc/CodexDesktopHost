import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
import crypto from "node:crypto";
import { once } from "node:events";
import { startupRelay } from "../src/startup-relay.js";
import { AppServerClient } from "../src/app-server-client.js";

async function unusedEndpoint() {
  const reservation = net.createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const endpoint = `ws://127.0.0.1:${reservation.address().port}`;
  await new Promise((resolve) => reservation.close(resolve));
  return endpoint;
}

function encodeWsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  const header = data.length < 126
    ? Buffer.from([0x80 | opcode, data.length])
    : Buffer.from([0x80 | opcode, 126, (data.length >> 8) & 0xff, data.length & 0xff]);
  return Buffer.concat([header, data]);
}

function createTinyWsServer(onMessage) {
  const sockets = new Set();
  const server = http.createServer();
  server.on("upgrade", (req, socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const key = req.headers["sec-websocket-key"];
    const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        let len = buffer[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          offset = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + len) return;
        const mask = masked ? buffer.subarray(offset, offset + 4) : null;
        const payload = Buffer.from(buffer.subarray(offset + maskLen, offset + maskLen + len));
        buffer = buffer.subarray(offset + maskLen + len);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        if (opcode === 0x8) { socket.end(encodeWsFrame(0x8, Buffer.alloc(0))); return; }
        if (opcode === 0x9) { socket.write(encodeWsFrame(0xa, payload)); continue; }
        if (opcode === 0x1 || opcode === 0x2) onMessage(socket, payload, opcode);
      }
    });
  });
  return {
    server,
    send(socket, opcode, payload) { socket.write(encodeWsFrame(opcode, payload)); },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("桌面早到连接保留握手，后续多客户端（企微 + Sacha）可并发接入共享底座", { timeout: 10_000 }, async () => {
  const endpoint = await unusedEndpoint();
  const relay = await startupRelay(endpoint);
  const early = new globalThis.WebSocket(endpoint);
  const earlyOpened = new Promise((resolve, reject) => {
    early.addEventListener("open", resolve, { once: true });
    early.addEventListener("error", () => reject(new Error("early ws error")), { once: true });
  });

  const wsServer = createTinyWsServer((socket, payload, opcode) => {
    if (opcode === 0x1) {
      const text = payload.toString("utf8");
      try {
        const msg = JSON.parse(text);
        if (msg.method === "initialize") {
          wsServer.send(socket, 0x1, JSON.stringify({ id: msg.id, result: { server: "fixture" } }));
          return;
        }
        if (msg.method === "thread/list") {
          wsServer.send(socket, 0x1, JSON.stringify({ id: msg.id, result: { data: [{ id: "t-1" }] } }));
          return;
        }
      } catch {}
    }
    wsServer.send(socket, opcode, payload);
  });

  const clientA = new AppServerClient({ endpoint, clientInfo: { name: "wc2codex", version: "2.0.0" } });
  const clientB = new AppServerClient({ endpoint, clientInfo: { name: "sacha-antigravity", version: "1.0.0" } });
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(early.readyState, globalThis.WebSocket.CONNECTING);
    wsServer.server.listen(0, "127.0.0.1");
    await once(wsServer.server, "listening");
    relay.connect(`ws://127.0.0.1:${wsServer.server.address().port}`);
    await earlyOpened;

    const echoPromise = new Promise((resolve) => early.addEventListener("message", (e) => resolve(e.data), { once: true }));
    early.send("desktop-ready");
    assert.equal(await echoPromise, "desktop-ready");

    await Promise.all([clientA.connect(), clientB.connect()]);
    const [resA, resB] = await Promise.all([
      clientA.request("thread/list", { limit: 1 }),
      clientB.request("thread/list", { limit: 1 }),
    ]);
    assert.deepEqual(resA, { data: [{ id: "t-1" }] });
    assert.deepEqual(resB, { data: [{ id: "t-1" }] });
  } finally {
    early.close();
    await clientA.close();
    await clientB.close();
    await relay.close();
    await wsServer.close();
  }
});

test("运行时启动失败时关闭等待连接并释放端口", { timeout: 5000 }, async () => {
  const endpoint = await unusedEndpoint();
  const relay = await startupRelay(endpoint);
  const client = net.connect({ host: "127.0.0.1", port: Number(new URL(endpoint).port) });
  client.on("error", () => {});
  try {
    await once(client, "connect");
    const closed = once(client, "close");
    await relay.close();
    await closed;
    const replacement = await startupRelay(endpoint);
    await replacement.close();
  } finally {
    client.destroy();
    await relay.close();
  }
});
