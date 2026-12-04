import { setTimeout as delay } from "node:timers/promises";

import { verifyBrowser } from "./browser-process.mjs";

// Gracefully quit the process verified by the caller, allowing the profile to flush.
export async function closeBrowser(
  { browserPid, debugPort },
  Socket = WebSocket,
) {
  const socket = new Socket(await verifyBrowser(debugPort));
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out connecting to SS Chromium")),
        5000,
      );
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timeout);
          socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timeout);
          reject(new Error("Could not connect to SS Chromium to close it"));
        },
        { once: true },
      );
    });
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        process.kill(browserPid, 0);
      } catch (error) {
        if (error.code === "ESRCH") return;
        throw error;
      }
      await delay(100);
    }
    throw new Error(
      "SS Chromium is still running. Check for a browser dialog.",
    );
  } finally {
    socket.close();
  }
}
