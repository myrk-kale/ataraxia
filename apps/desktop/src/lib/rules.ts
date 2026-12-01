import { invoke } from "@tauri-apps/api/core";
import type { SessionId } from "./workspace";

/** How a shell command ended. `output` is what it printed, the tail when long. */
export type CommandOutcome = { ok: boolean; exit_code: number | null; output: string };

/** The rules as saved: plain objects, read into `Rule`s by `parseRules`. */
export const rulesList = () => invoke<unknown[]>("rules_list");
export const rulesSave = (rules: unknown[]) => invoke<unknown[]>("rules_save", { rules });
/** Runs action `index` of the saved rule `ruleId`, a shell command, in the folder of the chat. The app reads the command from the saved rule. */
export const rulesRunCommand = (ruleId: string, index: number, sessionId: SessionId) =>
  invoke<CommandOutcome>("rules_run_command", { ruleId, index, sessionId });
