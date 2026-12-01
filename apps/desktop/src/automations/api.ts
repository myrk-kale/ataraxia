import { invoke } from "@tauri-apps/api/core";
import type { SessionId } from "../lib/workspace";

export type JobDraft = {
  name: string;
  prompt: string;
  template: SessionId;
  kind: "automation" | "bot";
  enabled: boolean;
  nextRun: number;
  everySecs: number | null;
};
export type Run = {
  id: string;
  session: SessionId;
  startedAt: number;
  finishedAt: number | null;
  status: "running" | "succeeded" | "failed" | "stopped" | "interrupted";
  error: string | null;
};
export type Job = JobDraft & {
  id: string;
  botSession: SessionId | null;
  runs: Run[];
  lastError?: string | null;
};
export const listJobs = (): Promise<Job[]> => invoke("automations_list");
export const saveJob = (id: string | null, draft: JobDraft): Promise<Job> =>
  invoke("automation_save", { id, draft });
export const deleteJob = (id: string): Promise<void> =>
  invoke("automation_delete", { id });
export const runJob = (id: string): Promise<SessionId> =>
  invoke("automation_run", { id });
export const stopJob = (id: string): Promise<void> =>
  invoke("automation_stop", { id });
