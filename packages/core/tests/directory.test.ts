import { describe, expect, test } from "vite-plus/test";
import { AppDirectory } from "../src/index.ts";
import type { DirectoryApp } from "../src/index.ts";

const app = (appId: string, fdc3Version?: string): DirectoryApp => ({
  appId,
  title: appId,
  type: "web",
  details: { url: `https://${appId}.example.com/` },
  ...(fdc3Version !== undefined && { fdc3Version }),
});

describe("AppDirectory", () => {
  test("leaves out apps whose fdc3Version excludes the agent's version, and says why", () => {
    const excluded: Array<[string, string]> = [];
    const directory = new AppDirectory(
      [app("any"), app("current", ">=3.0"), app("old", "2.2"), app("broken", "latest")],
      { fdc3Version: "3.0", onExcluded: ({ appId }, reason) => excluded.push([appId, reason]) },
    );
    expect(directory.all().map(({ appId }) => appId)).toEqual(["any", "current"]);
    expect(excluded).toEqual([
      ["old", 'fdc3Version "2.2" excludes 3.0'],
      ["broken", 'invalid fdc3Version range "latest"'],
    ]);
  });

  test("rejects duplicate appIds", () => {
    expect(() => new AppDirectory([app("a"), app("a")], { fdc3Version: "3.0" })).toThrow(
      "Duplicate appId",
    );
  });

  test("prefers an exact match for an appId containing @", () => {
    const directory = new AppDirectory([app("a"), app("a@appd.example.com")], {
      fdc3Version: "3.0",
    });
    expect(directory.get("a@appd.example.com")?.appId).toBe("a@appd.example.com");
    expect(directory.get("a@other.example.com")?.appId).toBe("a");
  });
});
