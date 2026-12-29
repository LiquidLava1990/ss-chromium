import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

import { startHarness } from "./testing/harness";

it("keeps browser input working when page eval throws", async () => {
  const h = await startHarness();
  try {
    const session = h.openSession();
    await h.run(session, "goto " + h.fixtures.url("/misc"));
    const id = Number(/^\* (\d+)/m.exec(await h.run(session, "tab list"))?.[1]);
    const page = h.backend.pageOf(id);
    writeFileSync(path.join(h.root, "sample.txt"), "test");
    const url = h.fixtures.url("/restricted");
    await page.route(url, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `
    <button onclick="this.textContent=String(Number(this.textContent)+1)">0</button>
    <input type=checkbox id=c><input type=file onchange="document.title=this.files[0].name">
    <input type=text id=t><input type=checkbox id=h hidden><label for=h>Check me</label>
    <a id=download href="/files/data">Download</a>
    <div id=zone ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent+=event.dataTransfer.files[0].name">Zone</div>
    <input type=button id=choose value=Choose onclick="document.querySelector('[type=file]').click()">
    <input type=button id=restrict value=Restrict onclick="const m=document.createElement('meta');m.httpEquiv='Content-Security-Policy';m.content=&quot;connect-src 'none'&quot;;document.head.append(m)"><script>window.eval=()=>{throw Error("eval is disabled")}</script>`,
      }),
    );
    await page.goto(url);
    const times: number[] = [];
    for (let i = 1; i <= 10; i++) {
      const start = performance.now();
      const result = await h.call(session, "click button");
      times.push(Math.round(performance.now() - start));
      expect(result.isError, result.text).toBe(false);
      expect(await page.locator("button").textContent()).toBe(String(i));
    }
    console.log("SS click ms", times);
    for (const cmd of [
      "check #c",
      "check #h",
      "fill #t hello",
      "press End",
      "type x",
      "hover button",
      "screenshot",
      "screenshot button",
      "upload 'input[type=file]' sample.txt",
      "scroll down 50",
    ]) {
      const result = await h.call(session, cmd);
      expect(result.isError, result.text).toBe(false);
    }
    expect(await page.title()).toBe("sample.txt");
    writeFileSync(path.join(h.root, "second file.txt"), "second");
    await h.run(session, 'upload #choose "second file.txt"');
    expect(await page.title()).toBe("second file.txt");
    const tooMany = await h.call(
      session,
      'upload #choose sample.txt "second file.txt"',
    );
    expect(tooMany.text).toContain("accepts only one file");
    expect(await page.title()).toBe("second file.txt");
    await h.run(session, "drop #zone sample.txt");
    expect(await page.locator("#zone").textContent()).toBe("Zonesample.txt");
    for (const [target, file] of [
      ["#download", "link.json"],
      ["/files/data", "url.json"],
    ] as const) {
      await h.run(session, `download ${target} --path ${file}`);
      expect(readFileSync(path.join(h.root, file)).length).toBe(11);
    }
    await h.run(session, "click #restrict");
    expect(
      (await h.call(session, "download /files/data --path blocked.json"))
        .isError,
    ).toBe(true);
    expect(await page.locator("#c").isChecked()).toBe(true);
    expect(await page.locator("#h").isChecked()).toBe(true);
    expect(await page.locator("#t").inputValue()).toBe("hellox");
    expect(
      await page.locator("#__browsermcp_cursor").getAttribute("style"),
    ).toContain("visibility: visible");
    await page.reload();
    await expect
      .poll(() => page.locator("#__browsermcp_cursor").count())
      .toBe(1);
    await expect(page.evaluate(() => 1)).rejects.toThrow("eval is disabled");
  } finally {
    await h.close();
  }
}, 30000);
