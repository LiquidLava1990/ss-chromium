import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

import { verifyBrowser } from "./browser-process.mjs";

// SS starts without a window. Only start considering shutdown once a page has
// existed, so the first manual or agent request has time to create its window.
export async function closeAfterLastPage(debugPort, signal) {
  const lifetime = { sawPage: false };
  while (!signal.aborted) {
    try {
      const endpoint = await verifyBrowser(debugPort);
      if (!signal.aborted) await observeWindows(endpoint, signal, lifetime);
    } catch {}
    if (!signal.aborted)
      await delay(250, undefined, { signal }).catch(() => {});
  }
}

function observeWindows(endpoint, signal, lifetime) {
  return new Promise((resolve) => {
    const socket = new WebSocket(endpoint);
    const pages = new Set();
    let settle;
    let nextId = 0;
    let closingCheck;
    let discovery;
    let stopped = false;
    const send = (method, params = {}) => {
      if (stopped || signal.aborted || socket.readyState !== WebSocket.OPEN)
        return;
      const id = ++nextId;
      try {
        socket.send(JSON.stringify({ id, method, params }));
      } catch {
        stop();
        return;
      }
      return id;
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(settle);
      signal.removeEventListener("abort", stop);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("close", stop);
      // Keep the error listener until close completes, including CONNECTING sockets.
      try {
        socket.close();
      } catch {}
      resolve();
    };
    const scheduleCheck = () => {
      clearTimeout(settle);
      closingCheck = undefined;
      if (!lifetime.sawPage || pages.size !== 0) return;
      settle = setTimeout(() => {
        if (pages.size === 0) closingCheck = send("Target.getTargets");
      }, 1500);
    };
    const onOpen = () => {
      discovery = send("Target.setDiscoverTargets", { discover: true });
    };
    const onMessage = ({ data }) => {
      if (stopped || signal.aborted || socket.readyState !== WebSocket.OPEN)
        return;
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        stop();
        return;
      }
      if (message.id && message.id === discovery) {
        discovery = undefined;
        if (message.error) {
          stop();
          return;
        }
        // Discovery replays live pages. An empty replay after reconnect may mean
        // the final page closed while this observer was disconnected.
        scheduleCheck();
        return;
      }
      if (message.id && message.id === closingCheck) {
        closingCheck = undefined;
        const targets = message.result?.targetInfos;
        if (!Array.isArray(targets)) {
          stop();
          return;
        }
        if (
          pages.size === 0 &&
          targets.every((target) => target.type !== "page")
        ) {
          send("Browser.close");
        }
        return;
      }
      const target = message.params?.targetInfo;
      if (
        message.method === "Target.targetCreated" &&
        target?.type === "page"
      ) {
        lifetime.sawPage = true;
        pages.add(target.targetId);
        clearTimeout(settle);
        closingCheck = undefined;
      }
      if (
        message.method === "Target.targetDestroyed" &&
        pages.delete(message.params.targetId)
      ) {
        // A replacement invalidates an in-flight check even if it also closes
        // before that check's response arrives.
        scheduleCheck();
      }
    };
    signal.addEventListener("abort", stop, { once: true });
    socket.addEventListener("close", stop, { once: true });
    socket.addEventListener("error", stop, { once: true });
    socket.addEventListener("open", onOpen);
    socket.addEventListener("message", onMessage);
    if (signal.aborted) stop();
  });
}
