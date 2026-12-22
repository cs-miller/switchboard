import { describe, expect, test } from "vite-plus/test";
import { satisfiesFdc3Version } from "../src/index.ts";

describe("satisfiesFdc3Version", () => {
  test.each([
    ["3.0", true],
    ["2.2", false],
    ["=3.0", true],
    [">=2.2", true],
    ["<=2.3", false],
    ["> 2.2", true],
    ["~3.0", true],
    ["~2.3", false],
    ["^2.2", false],
    ["^3.0", true],
    [">=2.2 <3.0", false],
    [">=2.2\t<4.0", true],
    ["2.0 - 2.2", false],
    ["2.0 - 3.0", true],
    ["2.2 || ^3.0", true],
    ["2.1 || 2.2", false],
  ])("%s against 3.0 is %s", (range, expected) => {
    expect(satisfiesFdc3Version(range, "3.0")).toBe(expected);
  });

  test("caret on a zero major fixes the minor", () => {
    expect(satisfiesFdc3Version("^0.2", "0.2")).toBe(true);
    expect(satisfiesFdc3Version("^0.2", "0.3")).toBe(false);
  });

  test.each(["", "3", "3.0.0", "latest", ">>3.0", "3.0 -", "* "])(
    "%j is not a valid range",
    (range) => {
      expect(satisfiesFdc3Version(range, "3.0")).toBeUndefined();
    },
  );
});
