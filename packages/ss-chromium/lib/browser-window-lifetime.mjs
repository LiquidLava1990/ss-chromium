import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

import { verifyBrowser } from "./browser-process.mjs";

// SS starts without a window. Only start considering shutdown once a page has
// existed, so the first manual or agent request has time to create its window.
export async function closeAfterLastPage(debugPort, signal) {
  for (let attempt = 0; attempt < 40 && !signal.aborted; attempt++) {
    try {
      const endpoint = await verifyBrowser(debugPort);
      if (!signal.aborted) observeWindows(endpoint, signal);
      return;
    } catch {
      await delay(250, undefined, { signal }).catch(() => {});
    }
  }
}

function observeWindows(endpoint, signal) {
  const socket = new WebSocket(endpoint);
  const pages = new Set();
  let settle;
  let nextId = 0;
  let closingCheck;
  const send = (method, params = {}) => {
    const id = ++nextId;
    socket.send(JSON.stringify({ id, method, params }));
    return id;
  };
  const dispose = () => {
    clearTimeout(settle);
    signal.removeEventListener("abort", stop);
  };
  const stop = () => {
    dispose();
    socket.close();
  };
  signal.addEventListener("abort", stop, { once: true });
  socket.addEventListener("close", dispose, { once: true });
  socket.addEventListener("error", stop, { once: true });
  socket.addEventListener("open", () =>
    send("Target.setDiscoverTargets", { discover: true }),
  );
  socket.addEventListener("message", ({ data }) => {
    if (signal.aborted || socket.readyState !== WebSocket.OPEN) return;
    const message = JSON.parse(data);
    if (message.id && message.id === closingCheck) {
      closingCheck = undefined;
      if (
        pages.size === 0 &&
        message.result?.targetInfos.every((target) => target.type !== "page")
      ) {
        send("Browser.close");
      }
      return;
    }
    const target = message.params?.targetInfo;
    if (message.method === "Target.targetCreated" && target?.type === "page") {
      pages.add(target.targetId);
      clearTimeout(settle);
    }
    if (
      message.method === "Target.targetDestroyed" &&
      pages.delete(message.params.targetId) &&
      pages.size === 0
    ) {
      // A popup or a new window can replace the final page. Recheck after
      // Chromium settles, including targets created during that transition.
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (socket.readyState === WebSocket.OPEN && pages.size === 0)
          closingCheck = send("Target.getTargets");
      }, 1500);
    }
  });
}
