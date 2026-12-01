import { describe, expect, it } from "vitest";
import { advance, isShowable, withoutUnshown } from "./autocomplete";

const word = (text: string) => ({ text, kind: "word" as const });

describe("keeping a suggestion while the person types it", () => {
  it("returns the suggestion for the text it was made for", () => {
    expect(advance({ draft: "corr", suggestion: word("igir") }, "corr")).toEqual(word("igir"));
  });

  it("shortens it as the suggested letters are typed", () => {
    expect(advance({ draft: "corr", suggestion: word("igir") }, "corri")).toEqual(word("gir"));
    expect(advance({ draft: "por fa", suggestion: { text: "vor revise", kind: "phrase" } }, "por favor")).toEqual({
      text: " revise",
      kind: "phrase",
    });
  });

  it("drops it when something else is typed, deleted, or it was all typed", () => {
    expect(advance({ draft: "corr", suggestion: word("igir") }, "corre")).toBeNull();
    expect(advance({ draft: "corr", suggestion: word("igir") }, "cor")).toBeNull();
    expect(advance({ draft: "corr", suggestion: word("igir") }, "corrigir")).toBeNull();
  });

  it("has nothing to keep when there was no suggestion", () => {
    expect(advance(null, "corr")).toBeNull();
    expect(advance({ draft: "corr", suggestion: null }, "corr")).toBeNull();
  });
});

describe("suggestions that show as blanks or boxes", () => {
  it("never offers one that is only blank or holds an unshown character", () => {
    for (const text of ["", " ", "\u200b", "\uf703", "palavra\uf703", "\u0000x", "x\ufffc", "\u2028"]) {
      expect(isShowable(text)).toBe(false);
      expect(advance({ draft: "inter", suggestion: word(text) }, "inter")).toBeNull();
    }
  });

  it("keeps offering words and phrases with accents and spaces", () => {
    expect(isShowable("nos")).toBe(true);
    expect(isShowable("ção de erro")).toBe(true);
    expect(isShowable(" revise")).toBe(true);
  });

  it("takes arrow-key code points and zero-width marks out of what was typed, not line breaks", () => {
    expect(withoutUnshown("internos\uf703\uf703\u200b")).toBe("internos");
    expect(withoutUnshown("a\nb\tc")).toBe("a\nb\tc");
    expect(withoutUnshown("ação")).toBe("ação");
  });
});
