/**
 * Snapshots from Playwright's AI mode (`ariaSnapshotJSON({ mode: "ai" })`), rendered in its YAML-like text format.
 *
 * Every read takes a full snapshot and filters it here (`-i`, a scope, `--depth`, `find`). A ref resolves against the latest snapshot of its frame, so a scoped Playwright snapshot would break every ref outside the scope.
 */
import type { Page } from "playwright-core";

export type AriaNode = {
  role: string;
  name?: string;
  text?: string;
  ref?: string;
  cursor?: string;
  url?: string;
  children?: AriaNode[];
  [key: string]: unknown;
};

/**
 * Playwright prefixes refs with their document's frame number (`f2e12`), and a page's main document gets a new number when it navigates. We show the main document's refs without it (`e12`) and add back the prefix seen at the last snapshot when resolving them, so a ref from before a navigation fails instead of hitting the new page's `f3e12`
 */
const mainPrefixes = new WeakMap<Page, string>();

export function fullRef(page: Page, ref: string): string {
  return /^e\d+$/.test(ref) ? (mainPrefixes.get(page) ?? "") + ref : ref;
}

export function shortRef(page: Page, ref: string): string {
  const prefix = mainPrefixes.get(page);
  return prefix && ref.startsWith(`${prefix}e`)
    ? ref.slice(prefix.length)
    : ref;
}

export async function takeSnapshot(
  page: Page,
  signal?: AbortSignal,
): Promise<AriaNode[]> {
  signal?.throwIfAborted();
  const nodes = (await page.ariaSnapshotJSON({
    mode: "ai",
    timeout: 10_000,
  })) as AriaNode[];
  // A timed-out step must never remap refs to a document the caller did not see.
  signal?.throwIfAborted();
  const prefix = /^(f\d+)e\d+$/.exec(nodes[0]?.ref ?? "")?.[1] ?? "";
  mainPrefixes.set(page, prefix);
  if (prefix) {
    const refPrefix = `${prefix}e`;
    const stack = [nodes];
    while (stack.length) {
      const list = stack.pop()!;
      for (const node of list) {
        if (node.ref?.startsWith(refPrefix))
          node.ref = node.ref.slice(prefix.length);
        if (node.children?.length) stack.push(node.children);
      }
    }
  }
  return nodes;
}

const INTERACTIVE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
]);
const LANDMARKS = new Set([
  "banner",
  "main",
  "navigation",
  "contentinfo",
  "complementary",
  "region",
  "form",
  "search",
  "dialog",
  "alertdialog",
]);
const CELLS = new Set(["cell", "gridcell", "columnheader", "rowheader"]);
const TRANSPARENT = new Set(["generic", "none", "presentation"]);
/** Layout roles `-i` drops when unnamed, keeping their children */
const LAYOUT = new Set([
  ...TRANSPARENT,
  "rowgroup",
  "strong",
  "emphasis",
  "paragraph",
  "group",
  "table",
  "list",
  "article",
  "section",
]);
/** Grouping roles `-i` keeps when they hold more than one kept child, so related elements stay together */
const GROUPS = new Set(["row", "listitem"]);
const OWN_KEYS = new Set([
  "role",
  "name",
  "text",
  "ref",
  "children",
  "cursor",
  "box",
]);

/** What `-i` keeps: interactive elements, named landmarks, headings and cells (plus their ancestors) */
function isKept(node: AriaNode): boolean {
  if (INTERACTIVE.has(node.role) || node.cursor === "pointer") return true;
  if (LANDMARKS.has(node.role)) return !!node.name || node.role === "main";
  if (CELLS.has(node.role)) return !!(node.name || node.text);
  return node.role === "heading";
}

/** `-i`: drops what isn't kept and unnamed wrappers, keeping the ancestors of kept nodes */
export function interactiveOnly(nodes: AriaNode[]): AriaNode[] {
  const out: AriaNode[] = [];
  const stack: {
    nodes: AriaNode[];
    index: number;
    out: AriaNode[];
    node?: AriaNode;
  }[] = [{ nodes, index: 0, out }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index === frame.nodes.length) {
      stack.pop();
      if (frame.node)
        appendInteractive(frame.node, frame.out, stack[stack.length - 1].out);
      continue;
    }
    const node = frame.nodes[frame.index++];
    if (node.role === "text") continue;
    if (node.children?.length) {
      // Flatten unconditional wrappers directly into the parent. Otherwise a
      // wide subtree is copied once per enclosing layout node.
      if (
        !node.name &&
        !isKept(node) &&
        (LAYOUT.has(node.role) || CELLS.has(node.role))
      )
        stack.push({ nodes: node.children, index: 0, out: frame.out });
      else stack.push({ nodes: node.children, index: 0, out: [], node });
    } else appendInteractive(node, [], frame.out);
  }
  return out;
}

function appendInteractive(
  node: AriaNode,
  children: AriaNode[],
  out: AriaNode[],
) {
  const kept = isKept(node);
  if (!kept && children.length === 0) return;
  if (!kept && !node.name && GROUPS.has(node.role) && children.length === 1) {
    out.push(children[0]);
    return;
  }
  // Ancestors keep their role and name, not their text.
  const { text, ...rest } = node;
  const label =
    kept && !text && !node.name && node.cursor === "pointer"
      ? node.children
          ?.filter((child) => child.role === "text")
          .map((child) => child.text)
          .join(" ")
      : undefined;
  out.push({
    ...rest,
    ...(kept ? { text: label || text } : {}),
    name: kept ? node.name : truncate(node.name, 80),
    children,
  });
}

export function findByRef(
  nodes: AriaNode[],
  ref: string,
): AriaNode | undefined {
  const stack = [{ nodes, index: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index === frame.nodes.length) {
      stack.pop();
      continue;
    }
    const node = frame.nodes[frame.index++];
    if (node.ref === ref) return node;
    if (node.children?.length) stack.push({ nodes: node.children, index: 0 });
  }
}

export function nodeLine(node: AriaNode): string {
  if (node.role === "text") return `text: ${node.text ?? ""}`;
  let line = node.role;
  if (node.name) line += ` ${JSON.stringify(node.name)}`;
  for (const [key, value] of Object.entries(node)) {
    if (OWN_KEYS.has(key) || value === undefined || value === false) continue;
    line += value === true ? ` [${key}]` : ` [${key}=${String(value)}]`;
  }
  if (node.ref) line += ` [ref=${node.ref}]`;
  if (
    node.cursor === "pointer" &&
    node.role !== "link" &&
    node.role !== "button"
  ) {
    line += " [cursor=pointer]";
  }
  if (node.text) line += `: ${node.text}`;
  return line;
}

/** Renders nodes as `- role "name" [ref=e1]: text` lines, two spaces per level. Nodes below `depth` are cut, marked with `…` */
export function render(nodes: AriaNode[], depth = Infinity): string {
  const lines: string[] = [];
  const stack = [{ nodes, index: 0, level: 0, indent: "" }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index === frame.nodes.length) {
      stack.pop();
      continue;
    }
    const node = frame.nodes[frame.index++];
    const children = node.children;
    const hasChildren = !!children?.length;
    const cut = frame.level + 1 >= depth && hasChildren;
    lines.push(
      `${frame.indent}- ${nodeLine(node)}${cut ? " …" : hasChildren ? ":" : ""}`,
    );
    if (!cut && hasChildren)
      stack.push({
        nodes: children,
        index: 0,
        level: frame.level + 1,
        indent: `${frame.indent}  `,
      });
  }
  return lines.join("\n");
}

/** `find`: each node whose name, text or URL contains the text (ignoring case), with its ancestor path */
export function find(nodes: AriaNode[], query: string): string[] {
  const needle = query.toLowerCase();
  const matches: string[] = [];
  const path: string[] = [];
  const stack = [{ nodes, index: 0, pathLength: 0 }];
  const contains = (value: string | undefined) =>
    !!value && String(value).toLowerCase().includes(needle);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index === frame.nodes.length) {
      path.length = frame.pathLength;
      stack.pop();
      continue;
    }
    const node = frame.nodes[frame.index++];
    const children = node.children;
    if (node.role === "text") {
      // Nested fragments are already represented by their parent.
      if (stack.length === 1 && contains(node.text))
        matches.push(nodeLine(node));
    } else {
      const own =
        contains(node.name) || contains(node.text) || contains(node.url);
      // Search the joined text shown on the parent's line, including phrases across fragments.
      const fragments: string[] = [];
      for (const child of children ?? []) {
        if (child.role === "text") fragments.push(child.text ?? "");
      }
      const childText = fragments.length ? fragments.join(" ") : undefined;
      const textChildMatch =
        childText !== undefined && childText.toLowerCase().includes(needle);
      if (own || textChildMatch) {
        const text = textChildMatch && !node.text ? childText : undefined;
        const line = nodeLine(text && !node.text ? { ...node, text } : node);
        matches.push(path.length ? `${path.join(" > ")} > ${line}` : line);
      }
    }
    if (children?.length) {
      const pathLength = path.length;
      const label = pathLabel(node);
      if (label) path.push(label);
      stack.push({ nodes: children, index: 0, pathLength });
    }
  }
  return matches;
}

/** Ancestors shown in `find`'s paths: named elements and landmarks, not layout wrappers */
function pathLabel(node: AriaNode): string | undefined {
  if (node.name)
    return `${node.role} ${JSON.stringify(truncate(node.name, 40))}`;
  if (LANDMARKS.has(node.role) || node.role === "dialog") return node.role;
}

function truncate(text: string | undefined, max: number) {
  if (!text || text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
