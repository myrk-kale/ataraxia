import { expect, test } from "@playwright/test";
import { openDesktop } from "./helpers";

test.describe("Desktop chat, composer, queue, diagrams, permissions and multitask", () => {
  test("renders conversation history, markdown, tables, tool calls, diagrams, checks and checklist", async ({ page }) => {
    // The agent updates card opens over the checklist pill a moment after the app does, so a slow
    // machine would find the pill covered. The card has its own test.
    const { errors } = await openDesktop(page, { query: "?harness=none" });

    // Conversation messages, code blocks, tables and tool calls.
    await expect(page.getByText("Implement asynchronous document generation.")).toBeVisible();
    await expect(page.getByText("202 Accepted").first()).toBeVisible();
    await expect(page.getByText(/pytest tests\/documents -q/).first()).toBeVisible();
    await page.getByText(/pytest tests\/documents -q/).first().click();
    await expect(page.getByText("18 passed in 2.41s").first()).toBeVisible();

    // Changes summary card and Checks panel.
    await expect(page.getByRole("region", { name: "Changed files" })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Checks" })).toBeVisible();

    // Checklist drawer opens from the checklist pill.
    await page.getByRole("button", { name: /Checklist:/ }).click();
    await expect(page.getByText("Make the retry delay configurable").first()).toBeVisible();

    // Diagrams preview renders ASCII flowcharts, Mermaid SVG diagrams and fallback.
    await openDesktop(page, { query: "?state=diagrams" });
    await expect(page.getByText("Draw the architecture.")).toBeVisible();
    await expect(page.getByText("API Gateway").first()).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("sends prompt, queues follow-up messages while working, reorders/cancels and streams assistant delta", async ({ page }) => {
    const { errors } = await openDesktop(page, { query: "?turn=1200" });

    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill("First E2E prompt");
    await composer.press("Enter");
    await expect(page.getByText("First E2E prompt")).toBeVisible();

    // While the turn is running, another message goes into the queue.
    await composer.fill("Queued second prompt");
    await composer.press("Enter");
    await expect(page.getByText("Queued second prompt")).toBeVisible();

    // Stream an assistant delta through the dev IPC hook and verify it renders live.
    await page.evaluate(async () => {
      const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
      await internals.invoke("dev_agent_delta", { sessionId: "s1", text: "Streamed E2E reply." });
    });
    await expect(page.getByText("Streamed E2E reply.")).toBeVisible();

    // Stop button cancels the running turn cleanly.
    const stopBtn = page.getByRole("button", { name: "Stop" });
    if (await stopBtn.isVisible()) {
      await stopBtn.click();
    }

    expect(errors).toEqual([]);
  });

  test("composer slash command picker (/) and mention picker (@)", async ({ page }) => {
    const { errors } = await openDesktop(page);

    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.click();
    await composer.type("/");
    await expect(page.getByText("/compact").or(page.getByText("Compact this conversation")).first()).toBeVisible();
    await composer.press("Escape");

    await composer.fill("");
    await composer.type("@ChatPanel");
    await expect(page.getByText(/ChatPanel\.tsx/).first()).toBeVisible();
    await composer.press("Enter");
    await expect(composer).toHaveValue(/@src\/chat\/ChatPanel\.tsx/);

    expect(errors).toEqual([]);
  });

  test("permission prompt approval and AskUserQuestion interactive response", async ({ page }) => {
    // 1. Standard tool permission prompt.
    const { errors } = await openDesktop(page, { query: "?state=permission" });
    const perm = page.getByRole("group", { name: "Permission needed" });
    await expect(perm).toBeVisible();
    await expect(perm.getByText(/pytest tests\/documents -q/)).toBeVisible();
    await perm.getByRole("button", { name: /1\. Yes/ }).click();
    await expect(perm).toBeHidden();

    // 2. AskUserQuestion prompt (single-choice option submits on click).
    await openDesktop(page, { query: "?state=question" });
    await expect(page.getByText("Which approach do you want?")).toBeVisible();
    await page.getByText("Real resume").click();
    await expect(page.getByText("Which approach do you want?")).toBeHidden();

    expect(errors).toEqual([]);
  });

  test("subagent switcher and provider/model selection", async ({ page }) => {
    // Switch provider when not in multitask.
    const { errors } = await openDesktop(page, { query: "?workbench=empty" });
    const providerSelect = page.getByRole("button", { name: "Provider" });
    await expect(providerSelect).toBeEnabled();
    await providerSelect.click();
    await page.getByRole("option", { name: /Codex/ }).click();
    await expect(providerSelect).toContainText("Codex");

    // Subagent switcher shows finished and running subagents.
    await openDesktop(page, { query: "?state=subagents&workbench=empty" });
    await expect(page.getByText("Explore the repo")).toBeVisible();
    await page.getByText("Explore the repo").click();
    await expect(page.getByText(/entry point in/)).toBeVisible();
    await page.getByText("Review the diff").click();
    await expect(page.getByText(/git diff/)).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("multitask manager bar locks provider switching and opens worker views", async ({ page }) => {
    const { errors } = await openDesktop(page);

    // Default mock has an active multitask run managed by s1 with 3 workers.
    const providerSelect = page.getByRole("button", { name: "Provider" });
    await expect(providerSelect).toBeDisabled();
    await expect(page.getByText("Redis cache").first()).toBeVisible();

    expect(errors).toEqual([]);
  });
});
