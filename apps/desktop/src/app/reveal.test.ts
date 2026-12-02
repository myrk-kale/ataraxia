import { describe, expect, it } from "vitest";
import { absolutePath, revealLabel } from "./reveal";

describe("reveal", () => {
  it("names the file manager after the system", () => {
    expect(revealLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("Reveal in Finder");
    expect(revealLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Show in File Explorer");
    expect(revealLabel("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Show in File Manager");
  });

  it("joins a path in the project with the separator of its root", () => {
    expect(absolutePath("/home/me/app", "src/a.ts")).toBe("/home/me/app/src/a.ts");
    expect(absolutePath("/home/me/app/", "src")).toBe("/home/me/app/src");
    expect(absolutePath("C:\\work\\app", "src/a.ts")).toBe("C:\\work\\app\\src\\a.ts");
    expect(absolutePath("/home/me/app", "")).toBe("/home/me/app");
  });
});
