import type { Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";

import {
  type AriaNode,
  find,
  findByRef,
  fullRef,
  interactiveOnly,
  render,
  shortRef,
  takeSnapshot,
} from "@/commands/snapshot";

const tree: AriaNode[] = [
  {
    role: "generic",
    ref: "e1",
    children: [
      { role: "heading", name: "Shop", level: 1, ref: "e2" },
      { role: "paragraph", ref: "e3", text: "Welcome to the shop" },
      {
        role: "navigation",
        name: "Main",
        ref: "e4",
        children: [
          {
            role: "link",
            name: "Home",
            url: "/",
            ref: "e5",
            cursor: "pointer",
          },
          {
            role: "link",
            name: "New arrivals",
            url: "/new",
            ref: "e6",
            cursor: "pointer",
          },
        ],
      },
      {
        role: "generic",
        ref: "e7",
        children: [
          { role: "text", text: "Subscribe to news" },
          { role: "textbox", name: "Email", ref: "e8" },
          { role: "checkbox", name: "Agree", checked: true, ref: "e9" },
        ],
      },
    ],
  },
];

function deepTree(depth: number, leaf: AriaNode): AriaNode[] {
  let nodes = [leaf];
  for (let index = 0; index < depth; index++)
    nodes = [{ role: "generic", children: nodes }];
  return nodes;
}

describe("takeSnapshot", () => {
  it("ignores a late snapshot after the step is abandoned", async () => {
    const ariaSnapshotJSON = vi
      .fn()
      .mockResolvedValueOnce([{ role: "button", ref: "f2e1" }])
      .mockResolvedValueOnce([{ role: "button", ref: "f3e1" }]);
    const page = { ariaSnapshotJSON } as unknown as Page;
    await takeSnapshot(page);
    const controller = new AbortController();
    const pending = takeSnapshot(page, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fullRef(page, "e1")).toBe("f2e1");
    await expect(takeSnapshot(page, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(ariaSnapshotJSON).toHaveBeenCalledTimes(2);
  });

  it("strips main-frame refs throughout deep trees, preserving other frames", async () => {
    const leaf = { role: "button", ref: "f2e9" };
    const nodes = deepTree(15_000, leaf);
    nodes[0].ref = "f2e1";
    nodes.push({ role: "button", ref: "f20e2" });
    const ariaSnapshotJSON = vi.fn().mockResolvedValue(nodes);
    const page = { ariaSnapshotJSON } as unknown as Page;

    expect(await takeSnapshot(page)).toBe(nodes);
    expect(ariaSnapshotJSON).toHaveBeenCalledWith({
      mode: "ai",
      timeout: 10_000,
    });
    expect(leaf.ref).toBe("e9");
    expect(nodes[1].ref).toBe("f20e2");
    expect(fullRef(page, "e9")).toBe("f2e9");
    expect(shortRef(page, "f2e9")).toBe("e9");
    expect(shortRef(page, "f20e2")).toBe("f20e2");
  });
});

describe("findByRef", () => {
  it("finds a deep ref and returns undefined for missing refs", () => {
    const leaf = { role: "button", ref: "e99" };
    const nodes = deepTree(15_000, leaf);
    expect(findByRef(nodes, "e99")).toBe(leaf);
    expect(findByRef(nodes, "missing")).toBeUndefined();
  });

  it("preserves preorder and stops before reading later siblings", () => {
    const first = { role: "button", ref: "same" };
    const later: AriaNode = {
      role: "generic",
      get children(): never {
        throw new Error("unneeded subtree");
      },
    };
    expect(
      findByRef([{ role: "group", children: [first] }, later], "same"),
    ).toBe(first);
  });
});

describe("render", () => {
  it("renders Playwright's line format", () => {
    expect(render(tree)).toBe(`- generic [ref=e1]:
  - heading "Shop" [level=1] [ref=e2]
  - paragraph [ref=e3]: Welcome to the shop
  - navigation "Main" [ref=e4]:
    - link "Home" [url=/] [ref=e5]
    - link "New arrivals" [url=/new] [ref=e6]
  - generic [ref=e7]:
    - text: Subscribe to news
    - textbox "Email" [ref=e8]
    - checkbox "Agree" [checked] [ref=e9]`);
  });

  it("cuts at a depth, marking cut nodes", () => {
    expect(render(tree, 2)).toBe(`- generic [ref=e1]:
  - heading "Shop" [level=1] [ref=e2]
  - paragraph [ref=e3]: Welcome to the shop
  - navigation "Main" [ref=e4] …
  - generic [ref=e7] …`);
  });

  it("renders deep trees without exhausting the call stack", () => {
    const depth = 8_000;
    const output = render(deepTree(depth, { role: "button", name: "Deep" }));
    expect(output.startsWith("- generic:\n  - generic:")).toBe(true);
    expect(output.endsWith(`${"  ".repeat(depth)}- button "Deep"`)).toBe(true);
    expect(output.match(/\n/g)?.length).toBe(depth);
  });

  it("does not descend into cut nodes and preserves following siblings", () => {
    const hidden: AriaNode = {
      role: "generic",
      get children(): never {
        throw new Error("cut subtree");
      },
    };
    expect(
      render([{ role: "group", children: [hidden] }, { role: "button" }], 1),
    ).toBe("- group …\n- button");
  });
});

describe("interactiveOnly", () => {
  it("retains a clickable wrapper's visible text when it has no accessible name", () => {
    const nodes = [
      {
        role: "generic",
        cursor: "pointer",
        ref: "e5",
        children: [{ role: "text", text: "Archive" }, { role: "img" }],
      },
    ];
    expect(render(interactiveOnly(nodes))).toBe(
      "- generic [ref=e5] [cursor=pointer]: Archive",
    );
  });
  it("flattens deep layout around wide siblings without losing order or named groups", () => {
    const children = Array.from({ length: 10000 }, (_, i) => ({
      role: "button",
      name: String(i),
    }));
    const group = {
      role: "group",
      name: "Controls",
      children: deepTree(10000, { role: "cell", children }),
    };
    const nodes = interactiveOnly([group, { role: "link", name: "Next" }]);
    expect(nodes.map((node) => node.name)).toEqual(["Controls", "Next"]);
    expect(nodes[0].children?.map((node) => node.name)).toEqual(
      children.map((node) => node.name),
    );
  });
  it("keeps interactive elements, headings and named landmarks, dropping wrappers and text", () => {
    expect(render(interactiveOnly(tree)))
      .toBe(`- heading "Shop" [level=1] [ref=e2]
- navigation "Main" [ref=e4]:
  - link "Home" [url=/] [ref=e5]
  - link "New arrivals" [url=/new] [ref=e6]
- textbox "Email" [ref=e8]
- checkbox "Agree" [checked] [ref=e9]`);
  });

  it("promotes interactive nodes through deeply nested wrappers without mutation", () => {
    const leaf = { role: "button", name: "Deep", text: "keep", ref: "e99" };
    const nodes = deepTree(15_000, leaf);
    const output = interactiveOnly(nodes);
    expect(output).toEqual([{ ...leaf, children: [] }]);
    expect(output[0]).not.toBe(leaf);
    expect(nodes[0].children).toHaveLength(1);
    expect(leaf).not.toHaveProperty("children");
  });

  it("promotes wide wrappers without argument-limit errors or reordering", () => {
    const children = Array.from({ length: 130_000 }, (_, index) => ({
      role: "button",
      ref: `e${index}`,
    }));
    const output = interactiveOnly([{ role: "generic", children }]);
    expect(output).toHaveLength(children.length);
    expect(output[0].ref).toBe("e0");
    expect(output.at(-1)?.ref).toBe("e129999");
  });

  it("keeps related rows and strips ancestor text while preserving kept text", () => {
    expect(
      interactiveOnly([
        {
          role: "row",
          text: "ancestor",
          children: [
            { role: "button", text: "first" },
            { role: "button", text: "second" },
          ],
        },
        { role: "row", children: [{ role: "button", name: "single" }] },
        { role: "text", text: "drop", children: [{ role: "button" }] },
      ]),
    ).toEqual([
      {
        role: "row",
        name: undefined,
        children: [
          { role: "button", name: undefined, text: "first", children: [] },
          { role: "button", name: undefined, text: "second", children: [] },
        ],
      },
      { role: "button", name: "single", text: undefined, children: [] },
    ]);
  });
});

describe("find", () => {
  it("finds standalone text without duplicating nested fragments", () => {
    expect(
      find(
        [
          { role: "text", text: "Hi" },
          { role: "paragraph", children: [{ role: "text", text: "Hi" }] },
        ],
        "hi",
      ),
    ).toEqual(["text: Hi", "paragraph: Hi"]);
  });
  it("matches phrases spanning text fragments using the same text it displays", () => {
    const nodes: AriaNode[] = [
      {
        role: "main",
        children: [
          {
            role: "paragraph",
            ref: "e1",
            children: [
              { role: "text", text: "New" },
              { role: "text", text: "arrivals today" },
            ],
          },
          { role: "paragraph", children: [] },
          { role: "paragraph", children: [{ role: "button" }] },
        ],
      },
    ];
    expect(find(nodes, "NEW ARRIVALS")).toEqual([
      "main > paragraph [ref=e1]: New arrivals today",
    ]);
    expect(find(nodes, "today")).toEqual([
      "main > paragraph [ref=e1]: New arrivals today",
    ]);
    expect(find(nodes, "")).toEqual([
      "main > paragraph [ref=e1]: New arrivals today",
    ]);
  });

  it("prints matching lines with their named ancestors", () => {
    expect(find(tree, "ARRIVALS")).toEqual([
      'navigation "Main" > link "New arrivals" [url=/new] [ref=e6]',
    ]);
    expect(find(tree, "subscribe")).toEqual([
      "generic [ref=e7]: Subscribe to news",
    ]);
    expect(find(tree, "nothing")).toEqual([]);
  });

  it("searches deeply nested named ancestors without copying every path", () => {
    const nodes = deepTree(15_000, { role: "button", name: "Target" });
    let node = nodes[0];
    while (node.children?.[0]) {
      node.name = "branch";
      node = node.children[0];
    }
    expect(find(nodes, "absent")).toEqual([]);
    const matches = find(nodes, "target");
    expect(matches).toHaveLength(1);
    expect(matches[0]).toBe(
      `${'generic "branch" > '.repeat(15_000)}button "Target"`,
    );
  });

  it("restores ancestor paths between siblings and preserves text matching", () => {
    expect(
      find(
        [
          {
            role: "main",
            children: [
              {
                role: "group",
                name: "First",
                children: [{ role: "link", name: "Needle", url: "/needle" }],
              },
              {
                role: "group",
                name: "Second",
                children: [
                  {
                    role: "paragraph",
                    children: [
                      { role: "text", text: "Needle" },
                      { role: "text", text: "fragment" },
                    ],
                  },
                ],
              },
            ],
          },
          { role: "button", name: "Needle root" },
        ],
        "NEEDLE",
      ),
    ).toEqual([
      'main > group "First" > link "Needle" [url=/needle]',
      'main > group "Second" > paragraph: Needle fragment',
      'button "Needle root"',
    ]);
    expect(
      find([{ role: "paragraph", children: [{ role: "text" }] }], ""),
    ).toEqual(["paragraph"]);
  });
});
