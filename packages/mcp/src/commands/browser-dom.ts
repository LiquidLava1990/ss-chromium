import {
  type Frame,
  type ElementHandle,
  type Locator,
  type Page,
} from "playwright-core";

// Internal DOM work belongs in Playwright's utility world, where a page cannot
// replace builtins. Keep user-requested eval in the page's own world.
interface UtilityFrame {
  utilityContext(): Promise<{
    evaluate<T>(fn: Function, arg: unknown): Promise<T>;
  }>;
}
function implementation<T>(client: object): T {
  const { _connection } = client as {
    _connection: { toImpl(value: object): T };
  };
  return _connection.toImpl(client);
}

export async function pageDom<T, A = undefined>(
  page: Page,
  fn: (arg: A) => T,
  arg?: A,
): Promise<Awaited<T>> {
  const frame = implementation<UtilityFrame>(page.mainFrame());
  return (await frame.utilityContext()).evaluate<Awaited<T>>(fn, arg);
}

export async function elementDom<T, A = undefined>(
  target: ElementHandle | Locator,
  fn: (args: [Element, A]) => T,
  arg?: A,
  options: { timeout?: number } = {},
): Promise<Awaited<T>> {
  const temporary = "elementHandle" in target;
  const handle = temporary
    ? await target.elementHandle({ timeout: options.timeout ?? 5000 })
    : target;
  try {
    const node = implementation<{ _frame: UtilityFrame }>(handle);
    return await (
      await node._frame.utilityContext()
    ).evaluate<Awaited<T>>(fn, [node, arg]);
  } finally {
    if (temporary) await handle.dispose();
  }
}

// Resolve hidden controls only when needed. Verify association again after
// obtaining the browser handle because the page may have changed meanwhile.
export async function visibleLabel(handle: ElementHandle<Element>) {
  const index = await elementDom(handle, ([el]) => {
    if (!(el instanceof HTMLInputElement)) return -1;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (
      box.width &&
      box.height &&
      style.visibility !== "hidden" &&
      style.opacity !== "0"
    )
      return -1;
    const label = Array.from(el.labels ?? []).find(
      (item) => item.getBoundingClientRect().width > 0,
    );
    if (!label) return -1;
    return Array.from(document.querySelectorAll("label")).indexOf(label);
  });
  if (index < 0) return null;
  const frame = elementFrame(handle);
  const label = await frame
    ?.locator("css:light=label")
    .nth(index)
    .elementHandle({ timeout: 1000 });
  if (!label) return null;
  const node = implementation<{ _frame: UtilityFrame }>(handle);
  const context = await node._frame.utilityContext();
  const matches = await context.evaluate<boolean>(
    ([input, candidate]: [Element, HTMLLabelElement]) =>
      candidate.control === input,
    [node, implementation(label)],
  );
  if (matches) return label;
  await label.dispose();
  throw new Error("Control label changed before input");
}
export function elementFrame(handle: ElementHandle): Frame {
  const parent = (handle as unknown as { _parent: Frame })._parent;
  const owner = implementation<{ _frame: UtilityFrame }>(handle)._frame;
  if (implementation(parent) === owner) return parent;
  const frame = parent
    .page()
    .frames()
    .find((candidate) => implementation(candidate) === owner);
  if (!frame) throw new Error("Element frame changed before input");
  return frame;
}
