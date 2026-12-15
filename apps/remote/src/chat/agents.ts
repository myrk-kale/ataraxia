import type { Overview, RemoteChat, RemoteProvider } from "@ataraxia/remote-core";
import { PROVIDER_LABELS } from "../lib/format";

/**
 * One thing a chat can run on: a harness, with the profile (usually an account) it starts under.
 * `display` is what the trigger says: nothing for a harness (its mark says it, and the header names
 * it), the profile's name for a profile. A phone has no room for more.
 */
export type AgentChoice = { value: string; provider: RemoteProvider; profile: string | null; label: string; display: string };

const SEPARATOR = "|";

export function agentValue(provider: RemoteProvider, profile: string | null): string {
  return `${provider}${SEPARATOR}${profile ?? ""}`;
}

export function parseAgentValue(value: string): { provider: RemoteProvider; profile: string | null } {
  const [provider = "", profile = ""] = value.split(SEPARATOR);
  return { provider: provider as RemoteProvider, profile: profile || null };
}

/**
 * The harnesses of the computer that can be used, each one followed by its profiles, plus the one
 * the chat is on even when it is not offered (a harness removed since, a profile deleted).
 */
export function agentChoices(overview: Overview | null, chat: Pick<RemoteChat, "provider" | "profile"> | null): AgentChoice[] {
  const choices: AgentChoice[] = [];
  const profiles = overview?.profiles ?? [];
  for (const provider of overview?.providers ?? []) {
    if (!provider.available || provider.kind === "fake") continue;
    const name = PROVIDER_LABELS[provider.kind];
    choices.push({ value: agentValue(provider.kind, null), provider: provider.kind, profile: null, label: name, display: "" });
    for (const profile of profiles.filter((item) => item.provider === provider.kind)) {
      choices.push({
        value: agentValue(provider.kind, profile.id),
        provider: provider.kind,
        profile: profile.id,
        label: `${name} · ${profile.name}`,
        display: profile.name,
      });
    }
  }
  if (chat && !choices.some((item) => item.value === agentValue(chat.provider, chat.profile ?? null))) {
    const name = PROVIDER_LABELS[chat.provider];
    choices.push({ value: agentValue(chat.provider, chat.profile ?? null), provider: chat.provider, profile: chat.profile ?? null, label: name, display: "" });
  }
  return choices;
}
