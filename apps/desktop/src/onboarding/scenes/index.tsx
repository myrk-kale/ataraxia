import { Player } from "@remotion/player";
import type { ComponentType } from "react";
import { AntigravityQuotasScene, AntigravityReviewScene } from "./antigravity";
import { ChatBranchesScene } from "./branches";
import { RemoteDesktopScene } from "./remote-desktop";
import { RemoteAgentScene, RemoteAwayScene } from "./release48";
import { AgentUpdatesScene, CrewInChatScene } from "./release49";
import { AgentChecksScene, ChatChecklistScene, ManagerDelegatesScene } from "./release50";
import { HarnessPermissionsScene } from "./release53";
import { TerminalTabsScene } from "./release52";
import { RulesSendNowScene } from "./release54";
import { RemoteModesScene } from "./release55";
import { PlanAndExecuteScene, VirtualPrsScene } from "./release51";
import { ChatChangesScene, HandoffCommandScene, RemotePushScene, ThinkingLimitScene } from "./release47";
import { RemotePhoneScene } from "./remote-phone";
import { SCENE } from "./kit";
import { BrowserScene, MemoryScene, YoursScene } from "./more";
import { ContextScene, FilesScene, HandoffScene, MantaScene, McpScene, McpToolsScene, MonitorsScene, SubagentsScene, MultitaskScene, PreviewScene, RemoteScene, RulesScene, ScheduledScene, WindowsScene } from "./new";
import { ChatScene, WelcomeScene, WorkflowScene } from "./start";
import { BtwScene, DecisionsScene, ReviewScene } from "./work";

export type SceneId = "welcome" | "workflow" | "chat" | "review" | "decisions" | "btw" | "browser" | "memory" | "yours" | "manta" | "windows" | "multitask" | "scheduled" | "rules" | "files" | "preview" | "context" | "monitors" | "mcp" | "handoff" | "mcptools" | "subagents" | "antigravity-review" | "antigravity-quotas" | "remote" | "chat-branches" | "remote-desktop" | "remote-phone" | "chat-changes" | "handoff-command" | "thinking-limit" | "remote-push" | "remote-away" | "remote-agent" | "agent-updates" | "crew-in-chat" | "agent-checks" | "chat-checklist" | "manager-delegates" | "harness-permissions" | "plan-and-execute" | "virtual-prs" | "terminal-tabs" | "rules-send-now" | "remote-modes";

const SCENES: Record<SceneId, { component: ComponentType; seconds: number; still: number }> = {
  welcome: { component: WelcomeScene, seconds: 5, still: 110 },
  workflow: { component: WorkflowScene, seconds: 7, still: 170 },
  chat: { component: ChatScene, seconds: 8, still: 190 },
  review: { component: ReviewScene, seconds: 8, still: 200 },
  decisions: { component: DecisionsScene, seconds: 7, still: 165 },
  btw: { component: BtwScene, seconds: 7, still: 175 },
  browser: { component: BrowserScene, seconds: 8, still: 200 },
  memory: { component: MemoryScene, seconds: 8, still: 190 },
  yours: { component: YoursScene, seconds: 8, still: 190 },
  manta: { component: MantaScene, seconds: 7, still: 140 },
  windows: { component: WindowsScene, seconds: 7, still: 170 },
  multitask: { component: MultitaskScene, seconds: 8, still: 200 },
  scheduled: { component: ScheduledScene, seconds: 7, still: 175 },
  rules: { component: RulesScene, seconds: 7, still: 190 },
  files: { component: FilesScene, seconds: 7, still: 175 },
  preview: { component: PreviewScene, seconds: 6, still: 150 },
  context: { component: ContextScene, seconds: 7, still: 170 },
  monitors: { component: MonitorsScene, seconds: 7, still: 170 },
  mcp: { component: McpScene, seconds: 7, still: 150 },
  handoff: { component: HandoffScene, seconds: 8, still: 200 },
  mcptools: { component: McpToolsScene, seconds: 8, still: 190 },
  "antigravity-review": { component: AntigravityReviewScene, seconds: 6, still: 140 },
  "antigravity-quotas": { component: AntigravityQuotasScene, seconds: 6, still: 140 },
  subagents: { component: SubagentsScene, seconds: 8, still: 190 },
  remote: { component: RemoteScene, seconds: 7, still: 170 },
  "chat-branches": { component: ChatBranchesScene, seconds: 7, still: 170 },
  "remote-desktop": { component: RemoteDesktopScene, seconds: 7, still: 170 },
  "remote-phone": { component: RemotePhoneScene, seconds: 7, still: 170 },
  "chat-changes": { component: ChatChangesScene, seconds: 7, still: 170 },
  "handoff-command": { component: HandoffCommandScene, seconds: 7, still: 150 },
  "thinking-limit": { component: ThinkingLimitScene, seconds: 8, still: 190 },
  "remote-push": { component: RemotePushScene, seconds: 6, still: 120 },
  "remote-away": { component: RemoteAwayScene, seconds: 7, still: 150 },
  "remote-agent": { component: RemoteAgentScene, seconds: 6, still: 120 },
  "agent-updates": { component: AgentUpdatesScene, seconds: 7, still: 170 },
  "crew-in-chat": { component: CrewInChatScene, seconds: 7, still: 150 },
  "agent-checks": { component: AgentChecksScene, seconds: 7, still: 170 },
  "chat-checklist": { component: ChatChecklistScene, seconds: 7, still: 170 },
  "manager-delegates": { component: ManagerDelegatesScene, seconds: 7, still: 170 },
  "harness-permissions": { component: HarnessPermissionsScene, seconds: 7, still: 165 },
  "terminal-tabs": { component: TerminalTabsScene, seconds: 7, still: 120 },
  "rules-send-now": { component: RulesSendNowScene, seconds: 7, still: 150 },
  "plan-and-execute": { component: PlanAndExecuteScene, seconds: 7, still: 160 },
  "virtual-prs": { component: VirtualPrsScene, seconds: 7, still: 160 },
  "remote-modes": { component: RemoteModesScene, seconds: 7, still: 170 },
};

/**
 * The animation of a slide, drawn with Remotion and played in a loop. It is made of the
 * interface's own colours, so it follows the theme. With reduced motion in the system it is
 * a still frame from the moment everything is on screen.
 */
export default function SlideScene({ scene, still }: { scene: SceneId; still: boolean }) {
  const { component, seconds, still: frame } = SCENES[scene];
  return (
    <Player
      autoPlay={!still}
      component={component}
      compositionHeight={SCENE.height}
      compositionWidth={SCENE.width}
      controls={false}
      durationInFrames={seconds * SCENE.fps}
      fps={SCENE.fps}
      initialFrame={still ? frame : 0}
      loop
      numberOfSharedAudioTags={0}
      style={{ width: "100%", height: "100%" }}
    />
  );
}
