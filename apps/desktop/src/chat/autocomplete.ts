import { useEffect, useState } from "react";
import { autocompleteSuggest, type AutocompleteSuggestion } from "../lib/agent";
import type { SessionId } from "../lib/workspace";

/** Time given to a burst of typing before the suggestion is asked for. */
const WAIT_MS = 40;

type Known = { draft: string; suggestion: AutocompleteSuggestion | null };

/**
 * Characters that take a place in the field and show nothing, or a box where the font has no glyph:
 * controls, zero-width marks, private-use code points (macOS writes its arrow keys as U+F700..U+F703)
 * and the object and replacement marks.
 */
const UNSHOWN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\u2028\u2029\ufffc\ufffd]/gu;

/** Whether a suggestion is worth showing and accepting: it has something to read and nothing unshown. */
export function isShowable(text: string): boolean {
  return text.trim() !== "" && !new RegExp(UNSHOWN.source, "u").test(text);
}

/** What was typed or pasted without the characters that show as blanks or boxes; line breaks and tabs stay. */
export function withoutUnshown(text: string): string {
  return text.replace(UNSHOWN, (mark) => (mark === "\n" || mark === "\t" || mark === "\r" ? mark : ""));
}

/**
 * The suggestion that still holds once more has been typed: typing what it suggested shortens it
 * instead of making it vanish until the next answer arrives.
 */
export function advance(known: Known | null, draft: string): AutocompleteSuggestion | null {
  if (!known?.suggestion || !isShowable(known.suggestion.text)) {
    return null;
  }
  if (draft === known.draft) {
    return known.suggestion;
  }
  if (draft.length > known.draft.length && draft.startsWith(known.draft)) {
    const typed = draft.slice(known.draft.length);
    const { text } = known.suggestion;
    if (text.length > typed.length && text.startsWith(typed)) {
      return { ...known.suggestion, text: text.slice(typed.length) };
    }
  }
  return null;
}

/**
 * What the app suggests after `draft`, learned from what has been written and from the names in
 * the code. The work happens in the app; this asks, and drops an answer that arrives late.
 */
export function useSuggestion(sessionId: SessionId, draft: string, active: boolean): AutocompleteSuggestion | null {
  const [known, setKnown] = useState<Known | null>(null);

  useEffect(() => {
    if (!active || draft.trim() === "") {
      return;
    }
    let stale = false;
    const timer = window.setTimeout(() => {
      autocompleteSuggest(sessionId, draft).then(
        (suggestion) => {
          if (!stale) {
            setKnown({ draft, suggestion });
          }
        },
        () => {
          if (!stale) {
            setKnown(null);
          }
        },
      );
    }, WAIT_MS);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [sessionId, draft, active]);

  return active ? advance(known, draft) : null;
}
