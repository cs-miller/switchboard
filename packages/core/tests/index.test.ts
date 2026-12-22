import { expect, test } from "vite-plus/test";
import { FDC3_VERSION } from "../src/index.ts";

test("targets FDC3 3.0", () => {
  expect(FDC3_VERSION).toBe("3.0");
});
