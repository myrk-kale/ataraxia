import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { useIsHostWindow } from "../lib/useHostWindow";
import type { SessionId } from "../lib/workspace";
import { PET_EVENTS, type PetCommand, type PetOpen, type PetView } from "./bridge";
import { savePlace } from "./config";
import { useAttentionQueue } from "./queue";
import { updatePet, usePet } from "./store";

const inApp = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Back to where it starts, wherever it was left. */
export function resetPetPlace(): void {
  savePlace(null);
  if (inApp()) void emit(PET_EVENTS.command, "reset-place" satisfies PetCommand);
}

/**
 * The companion has a window of its own, which floats over the whole desktop (see `PetWindow`).
 * This is the app's side of it: it opens or closes that window with the setting, works out what
 * waits for the person and sends it over, and answers when they press a request there by taking
 * them to its chat. Only the first window does it, so a second window does not tell it twice.
 */
export function PetBridge({
  chats,
  viewing,
  onOpenChat,
  onCustomize,
}: {
  chats: readonly { id: SessionId; title: string }[];
  /** The chat on screen, if the chat space is. */
  viewing: SessionId | null;
  onOpenChat: (id: SessionId) => void;
  onCustomize: () => void;
}) {
  const pet = usePet();
  const { queue, working, dismiss } = useAttentionQueue(chats, viewing);
  const hosts = useIsHostWindow();
  const first = inApp() && hosts;
  const on = first && pet.mode === "pet";

  const view: PetView = { config: pet, queue, working };
  const latest = useRef(view);
  latest.current = view;
  const handlers = useRef({ dismiss, onOpenChat, onCustomize });
  handlers.current = { dismiss, onOpenChat, onCustomize };

  useEffect(() => {
    if (first) void invoke("pet_window", { on }).catch(() => undefined);
  }, [first, on]);

  useEffect(() => {
    if (on) void emit(PET_EVENTS.view, { config: pet, queue, working } satisfies PetView);
  }, [on, pet, queue, working]);

  useEffect(() => {
    if (!on) return;
    const stops: Promise<UnlistenFn>[] = [
      listen(PET_EVENTS.ready, () => void emit(PET_EVENTS.view, latest.current)),
      listen<PetOpen>(PET_EVENTS.open, (event) => {
        handlers.current.dismiss(event.payload.key);
        handlers.current.onOpenChat(event.payload.sessionId as SessionId);
        void showApp();
      }),
      listen<PetCommand>(PET_EVENTS.command, (event) => {
        if (event.payload === "hide") updatePet({ mode: "off" });
        else if (event.payload === "settings") {
          handlers.current.onCustomize();
          void showApp();
        } else if (event.payload === "show-app") void showApp();
      }),
    ];
    return () => {
      stops.forEach((stop) => void stop.then((off) => off()));
    };
  }, [on]);

  return null;
}

/** Brings the app's window to the front. */
async function showApp(): Promise<void> {
  const window = getCurrentWindow();
  await window.show();
  await window.unminimize();
  await window.setFocus();
}
