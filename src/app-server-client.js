import { EventEmitter } from "node:events";
import { localEndpoint } from "./config.js";

export class AppServerClient extends EventEmitter {
  constructor({ endpoint, requestTimeoutMs = 15_000, clientInfo } = {}) {
    super();
    this.endpoint = localEndpoint(endpoint);
    this.requestTimeoutMs = requestTimeoutMs;
    this.clientInfo = clientInfo || { name: "codex-desktop-host", title: "Codex Desktop 共享底座", version: "1.0.0" };
    this.pending = new Map();
    this.nextId = 1;
    this.connected = false;
  }

  async connect() {
    if (this.connecting) return this.connecting;
    if (this.connected) return this.info;
    this.connecting = this.open().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async open() {
    if (typeof globalThis.WebSocket !== "function") {
      throw new Error("当前 Node.js 不支持原生 WebSocket，请使用 Node.js 22 或更新版本");
    }
    const socket = new globalThis.WebSocket(this.endpoint);
    this.socket = socket;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { socket.close(); } catch {}
        reject(new Error(`连接 Codex 共享接口超时：${this.endpoint}`));
      }, Math.min(this.requestTimeoutMs, 8000));
      const cleanup = () => {
        clearTimeout(timer);
        socket.removeEventListener("open", onOpen);
        socket.removeEventListener("error", onError);
        socket.removeEventListener("close", onClose);
      };
      const onOpen = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error(`无法连接 Codex 共享接口：${this.endpoint}`)); };
      const onClose = () => { cleanup(); reject(new Error(`Codex 共享接口连接已关闭：${this.endpoint}`)); };
      socket.addEventListener("open", onOpen, { once: true });
      socket.addEventListener("error", onError, { once: true });
      socket.addEventListener("close", onClose, { once: true });
    });

    socket.addEventListener("message", (event) => {
      const text = typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
      this.receive(text);
    });
    socket.addEventListener("close", () => {
      if (this.socket === socket) this.disconnected(new Error("Codex 共享连接已断开"));
    });
    socket.addEventListener("error", () => {});

    this.connected = true;
    try {
      this.info = await this.request("initialize", {
        clientInfo: this.clientInfo,
        capabilities: { experimentalApi: true },
      });
      this.notify("initialized", {});
      return this.info;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  receive(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method) {
      this.emit(message.id === undefined ? "notification" : "request", message);
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      const error = new Error(message.error.message || "Codex 请求失败");
      error.code = message.error.code;
      pending.reject(error);
    } else {
      pending.resolve(message.result);
    }
  }

  request(method, params = {}) {
    if (!this.connected || !this.socket) return Promise.reject(new Error("Codex 尚未连接"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex 请求超时：${method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params = {}) {
    if (this.connected && this.socket) {
      this.socket.send(JSON.stringify({ method, params }));
    }
  }

  disconnected(error) {
    const wasConnected = this.connected;
    this.connected = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (wasConnected) this.emit("disconnect", error);
  }

  async close() {
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState !== globalThis.WebSocket.CLOSED) {
      try { socket.close(); } catch {}
    }
    this.disconnected(new Error("Codex 连接已关闭"));
  }
}
