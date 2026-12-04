import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moved } from "./redirects";

const page = (path: string) => existsSync(join(__dirname, "..", "app", "(app)", path.split("?")[0], "page.tsx"));

describe("the pages that moved", () => {
  it("leaves no page behind at an old address, which the redirect would hide", () => {
    expect(moved.filter((m) => page(m.source)).map((m) => m.source)).toEqual([]);
  });

  it("sends each to a page that exists", () => {
    expect(moved.filter((m) => !page(m.destination)).map((m) => m.destination)).toEqual([]);
  });
});
