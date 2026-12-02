import { describe, expect, it } from "vitest";
import { PROVIDER_LABELS } from "./agent";

describe("provider labels", () => {
  it("shows the Cursor harness under its current name and keeps the saved id", () => {
    // Cursor became Grok Build on 2026-11-30; chats and settings still carry the id "cursor".
    expect(PROVIDER_LABELS.cursor).toBe("Grok Build");
  });
});
