"use strict";

window.canvasHost = (() => {
  const pending = new Map();
  let sequence = 0;
  let stopped = false;
  let ready = false;
  const send = message => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const request = (method, params) => new Promise((resolve, reject) => {
    if (stopped || window.parent === window) return reject(new Error("请在支持 MCP Apps 的 Agent 中打开 Canvas。"));
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} 超时，请刷新确认状态后再试。`));
    }, method === "ui/initialize" ? 15000 : 90000);
    pending.set(id, { resolve, reject, timer });
    send({ id, method, params });
  });
  const host = {
    request, context: {}, capabilities: {},
    async start({ onResult, onContext, onError, onClose }) {
      const resize = new ResizeObserver(entries => {
        if (!ready || stopped) return;
        const { width, height } = entries[0].contentRect;
        send({ method: "ui/notifications/size-changed", params: { width: Math.ceil(width), height: Math.ceil(height) } });
      });
      function receive(event) {
        if (stopped || event.source !== window.parent || event.source === window) return;
        const message = event.data;
        if (message?.jsonrpc !== "2.0" || Array.isArray(message)) return;
        const { id, method, params } = message;
        if (method === undefined && pending.has(id) && (Object.hasOwn(message, "result") !== Object.hasOwn(message, "error"))) {
          const task = pending.get(id);
          clearTimeout(task.timer);
          pending.delete(id);
          if (message.error) task.reject(new Error(message.error.data?.message ?? message.error.message));
          else task.resolve(message.result);
          return;
        }
        if (method === "ui/resource-teardown" && id !== undefined) {
          stopped = true;
          resize.disconnect();
          window.removeEventListener("message", receive);
          for (const task of pending.values()) {
            clearTimeout(task.timer);
            task.reject(new Error("Canvas 已关闭。"));
          }
          pending.clear();
          onClose();
          send({ id, result: {} });
          return;
        }
        if (method === "ping" && id !== undefined) { send({ id, result: {} }); return; }
        if (id !== undefined) {
          if (typeof method === "string") send({ id, error: { code: -32601, message: "Method not found" } });
          return;
        }
        if (!ready) return;
        if (method === "ui/notifications/tool-result") onResult(params);
        if (method === "ui/notifications/tool-cancelled") onError(new Error(params?.reason || "Agent 已取消操作。"));
        if (method === "ui/notifications/host-context-changed") {
          Object.assign(host.context, params);
          onContext(host.context);
        }
      }
      window.addEventListener("message", receive);
      const response = await request("ui/initialize", {
        appInfo: { name: "societas-canvas", version: "0.2.0" },
        appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] }, protocolVersion: "2026-01-26",
      });
      if (response.protocolVersion !== "2026-01-26") throw new Error("宿主未协商兼容的 MCP Apps 版本。");
      host.capabilities = response.hostCapabilities ?? {};
      host.context = response.hostContext ?? {};
      onContext(host.context);
      ready = true;
      send({ method: "ui/notifications/initialized", params: {} });
      resize.observe(document.getElementById("shell"));
    },
  };
  return host;
})();
