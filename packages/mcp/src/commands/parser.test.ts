import { describe, expect, it } from "vitest";

import {
  commandName,
  parseArgs,
  parseCommands,
  ParseError,
  tokenize,
} from "@/commands/parser";

const texts = (line: string) => tokenize(line).map((token) => token.text);

describe("parseCommands", () => {
  it("skips blank lines and comments, and numbers the steps", () => {
    const lines = parseCommands(
      "# setup\n\ngoto example.com\n  # again\nsnapshot -i\n",
    );
    expect(lines.map((line) => [line.step, line.source])).toEqual([
      [1, "goto example.com"],
      [2, "snapshot -i"],
    ]);
  });

  it("doesn't tokenize, so a bad line is reported against its own line", () => {
    expect(parseCommands('get title\nfill e1 "hunt\\er2"')).toHaveLength(2);
  });

  it("accepts an array of lines, each possibly with several", () => {
    expect(
      parseCommands(["goto a", "click e1\npress Enter"]).map((l) => l.source),
    ).toEqual(["goto a", "click e1", "press Enter"]);
  });

  it("handles mixed LF, CRLF and CR lines without losing step order", () => {
    expect(
      parseCommands(["\r# setup\rgoto a\r\n", "\n click e1\rpress Enter\n"]),
    ).toEqual([
      { step: 1, source: "goto a" },
      { step: 2, source: "click e1" },
      { step: 3, source: "press Enter" },
    ]);
    expect(parseCommands([])).toEqual([]);
    expect(parseCommands(["\r\n", " # comment\r"])).toEqual([]);
  });
});

describe("commandName", () => {
  it("finds the first word after whitespace and handles empty input", () => {
    expect(commandName(" \t eval\tcode")).toBe("eval");
    expect(commandName("\u00a0snapshot -i")).toBe("snapshot");
    expect(commandName("click")).toBe("click");
    expect(commandName(" \t")).toBe("");
    expect(commandName("")).toBe("");
  });
});

describe("tokenize", () => {
  it("decodes double-quoted arguments as JSON strings", () => {
    expect(tokenize('fill e3 "He said \\"hi\\"\\n" --submit')).toEqual([
      { text: "fill", quoted: false },
      { text: "e3", quoted: false },
      { text: 'He said "hi"\n', quoted: true },
      { text: "--submit", quoted: false },
    ]);
  });

  it("keeps locators, attribute selectors and JSON whole", () => {
    expect(
      texts(`click getByRole('button', { name: 'Submit order' }).first()`),
    ).toEqual([
      "click",
      "getByRole('button', { name: 'Submit order' }).first()",
    ]);
    expect(texts(`click a[title="x y"]`)).toEqual(["click", 'a[title="x y"]']);
    expect(
      texts(
        `cdp Network.emulateNetworkConditions {"offline": true, "latency": 0}`,
      ),
    ).toEqual([
      "cdp",
      "Network.emulateNetworkConditions",
      '{"offline": true, "latency": 0}',
    ]);
    expect(texts(`click getByText(/sign (in|up)/i)`)).toEqual([
      "click",
      "getByText(/sign (in|up)/i)",
    ]);
    expect(texts(`click getByText('a ) b')`)).toEqual([
      "click",
      "getByText('a ) b')",
    ]);
  });

  it("fails on unbalanced brackets and quotes", () => {
    expect(() => tokenize(`click getByRole('button'`)).toThrow(ParseError);
    expect(() => tokenize(`fill e1 "abc`)).toThrow(/Missing closing/);
  });

  it("rejects adjacent text after quoted arguments without exposing their contents", () => {
    for (const line of [
      `fill e1 'it's fine'`,
      'fill e1 "secret"suffix',
      'type "secret""other"',
      'eval "() => 1"e1',
    ]) {
      expect(() => tokenize(line)).toThrow(/Expected whitespace.*column/);
      expect(() => tokenize(line)).not.toThrow(/secret|fine|suffix/);
    }
    expect(texts(`type it's`)).toEqual(["type", "it's"]);
    expect(texts(`fill e1 "it's fine"`)).toEqual(["fill", "e1", "it's fine"]);
    expect(texts('type "first"\t"second"')).toEqual([
      "type",
      "first",
      "second",
    ]);
  });

  it("rejects mismatched nested closers even when they later balance", () => {
    expect(() => tokenize("click locator([)] )")).toThrow(
      "Mismatched bracket at column 16: expected ]",
    );
    expect(() => tokenize('cdp Method {"items": [}]}')).toThrow(ParseError);
    expect(texts('cdp Method {"items": [{"value": 1}]}')).toEqual([
      "cdp",
      "Method",
      '{"items": [{"value": 1}]}',
    ]);
  });

  it("keeps slashes inside regex character classes within the locator", () => {
    for (const expression of [
      "getByText(/[a/b ]/i)",
      'getByText(/[/"]/)',
      String.raw`getByText(/[\]/ )]/)`,
      String.raw`getByText(/a\/b/)`,
      "getByText(/[/]/).filter({ hasText: /[x/y]/ })",
      "getByText(  /[/]/).filter({ hasText:    /[x/y]/ })",
    ]) {
      expect(texts(`click ${expression} --force`)).toEqual([
        "click",
        expression,
        "--force",
      ]);
    }
    expect(() => tokenize("click getByText(/[abc/)")).toThrow(
      "Missing closing /",
    );
  });

  it("gives a column, never the text, in errors", () => {
    expect(() => tokenize(`fill e1 "hunt\\er2"`)).toThrow(
      "Bad escaping in the quoted argument at column 9",
    );
    expect(() => tokenize(`fill e1 "hunter2`)).toThrow(
      'Missing closing " for the quote at column 9',
    );
    for (const line of [`fill e1 "hunt\\er2"`, `fill e1 "hunter2`]) {
      expect(() => tokenize(line)).not.toThrow(/hunt/);
    }
  });

  it("passes eval's code to JavaScript with its backslashes, decoding only the quote's escape", () => {
    expect(texts(`eval "() => [1].join('\\n') + /\\d/.source"`)).toEqual([
      "eval",
      "() => [1].join('\\n') + /\\d/.source",
    ]);
    expect(texts(`eval "() => \\"a\\\\nb\\u00a0\\""`)).toEqual([
      "eval",
      '() => "a\\\\nb\\u00a0"',
    ]);
    expect(texts(`eval '() => "x\\'y"' e1`)).toEqual([
      "eval",
      `() => "x'y"`,
      "e1",
    ]);
  });

  it("takes single-quoted arguments", () => {
    expect(tokenize(`fill getByLabel('Phone') 'hello world'`)).toEqual([
      { text: "fill", quoted: false },
      { text: "getByLabel('Phone')", quoted: false },
      { text: "hello world", quoted: true },
    ]);
    expect(texts(`type 'it\\'s "fine"\\n'`)).toEqual(["type", `it's "fine"\n`]);
  });

  it("preserves eval escapes after leading whitespace", () => {
    expect(texts(" \t" + String.raw`eval "() => /\d/.source"`)).toEqual([
      "eval",
      String.raw`() => /\d/.source`,
    ]);
  });
});

describe("parseArgs", () => {
  it("splits flags from positional arguments", () => {
    const args = parseArgs("snapshot", tokenize("e5 -i --depth 3"), {
      i: false,
      depth: true,
    });
    expect(args.positional.map((t) => t.text)).toEqual(["e5"]);
    expect(args.flags).toEqual({ i: true, depth: "3" });
  });

  it("treats quoted text that looks like a flag as an argument", () => {
    const args = parseArgs("fill", tokenize('e1 "--submit"'), {
      submit: false,
    });
    expect(args.positional.map((t) => t.text)).toEqual(["e1", "--submit"]);
    expect(args.flags).toEqual({});
  });

  it("rejects equals syntax without exposing the supplied value", () => {
    expect(() =>
      parseArgs("snapshot", tokenize("--max=500"), { max: true }),
    ).toThrow("Separate the flag");
    expect(
      parseArgs("find", tokenize('"--max=500"'), {}).positional[0].text,
    ).toBe("--max=500");
  });

  it("names the command's help for unknown flags", () => {
    expect(() => parseArgs("click", tokenize("e1 --force"), {})).toThrow(
      "click has no --force flag. Run `help click`",
    );
  });

  it("rejects inherited properties instead of accepting them as declared flags", () => {
    expect(() =>
      parseArgs("snapshot", tokenize("--constructor value"), {}),
    ).toThrow("snapshot has no --constructor flag");
    expect(() =>
      parseArgs(
        "snapshot",
        tokenize("--depth 3"),
        Object.create({ depth: true }),
      ),
    ).toThrow("snapshot has no --depth flag");
    expect(
      parseArgs("test", tokenize("--constructor value"), { constructor: true })
        .flags,
    ).toEqual({
      constructor: "value",
    });
  });

  it("rejects another unquoted flag in place of a required value", () => {
    for (const input of ["--depth", "--depth -i", "--depth --unknown"]) {
      expect(() =>
        parseArgs("snapshot", tokenize(input), {
          depth: true,
          i: false,
        }),
      ).toThrow("--depth needs a value");
    }
  });

  it("accepts quoted flag-shaped values, empty values and negative numbers", () => {
    for (const [input, expected] of [
      ['--text "--submit"', "--submit"],
      ['--text ""', ""],
      ["--text -1", "-1"],
    ]) {
      expect(parseArgs("find", tokenize(input), { text: true }).flags).toEqual({
        text: expected,
      });
    }
  });
});
