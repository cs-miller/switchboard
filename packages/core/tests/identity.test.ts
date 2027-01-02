import { describe, expect, test } from "vite-plus/test";
import { matchUrlParts } from "../src/index.ts";
import type { DirectoryApp } from "../src/index.ts";
import { createAgent, identityRequest } from "./fixtures.ts";

function app(url: string, appId = "app"): DirectoryApp {
  return { appId, title: appId, type: "web", details: { url } };
}

function matches(recordUrl: string, identityUrl: string): boolean {
  return matchUrlParts(new URL(identityUrl), app(recordUrl)) > 0;
}

describe("matchUrlParts", () => {
  test.each([
    ["the same URL", "https://a.example/app/", "https://a.example/app/"],
    ["a missing trailing slash in the record", "https://a.example/app", "https://a.example/app/"],
    ["a missing trailing slash in the app", "https://a.example/app/", "https://a.example/app"],
    ["a record without a path", "https://a.example", "https://a.example/any/page"],
    ["extra search parameters", "https://a.example/?id=1", "https://a.example/?x=2&id=1"],
    ["a repeated search parameter", "https://a.example/?id=1", "https://a.example/?id=2&id=1"],
    ["a fragment only in the app", "https://a.example/app", "https://a.example/app#top"],
    ["the same fragment", "https://a.example/#one", "https://a.example/#one"],
  ])("accepts %s", (_, recordUrl, identityUrl) => {
    expect(matches(recordUrl, identityUrl)).toBe(true);
  });

  test.each([
    ["another origin", "https://a.example/app", "https://b.example/app"],
    ["another port", "https://a.example/app", "https://a.example:8443/app"],
    ["another path", "https://a.example/app", "https://a.example/other"],
    ["a longer path", "https://a.example/app", "https://a.example/app/page"],
    ["a missing search parameter", "https://a.example/?id=1", "https://a.example/"],
    ["another search parameter value", "https://a.example/?id=1", "https://a.example/?id=2"],
    ["another fragment", "https://a.example/#one", "https://a.example/#two"],
  ])("rejects %s", (_, recordUrl, identityUrl) => {
    expect(matches(recordUrl, identityUrl)).toBe(false);
  });

  test("rejects an app that is not a web app", () => {
    const native: DirectoryApp = {
      appId: "native",
      title: "Native",
      type: "native",
      details: { path: "/usr/bin/native" },
    };
    expect(matchUrlParts(new URL("https://a.example/"), native)).toBe(0);
  });
});

test("an app is matched to the most specific of several records", () => {
  const agent = createAgent({
    apps: [
      app("https://a.example/", "site"),
      app("https://a.example/app", "app"),
      app("https://a.example/app?view=grid", "grid"),
    ],
  });
  const appIdFor = (url: string) => {
    const result = agent.connect(identityRequest(url), "https://a.example", () => {});
    return result.type === "WCP5ValidateAppIdentityResponse" && result.payload.appId;
  };
  expect(appIdFor("https://a.example/app/?view=grid&x=1")).toBe("grid");
  expect(appIdFor("https://a.example/app/?view=list")).toBe("app");
  expect(appIdFor("https://a.example/help")).toBe("site");
});
