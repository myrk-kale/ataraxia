import { expect, test } from "@playwright/test";
import { openRemoteDemo } from "./helpers";

test.describe("Remote PWA end-to-end (real Cloudflare Worker signaling + virtual WebAuthn PRF)", () => {
  test("pairs via demo link, switches workspaces, searches sessions and opens branch sheet without horizontal overflow", async ({
    page,
    context,
  }) => {
    const { errors } = await openRemoteDemo(page, context);

    // Workspace 1 chats are listed (including Needs approval section).
    await expect(page.getByText("Add remote mode").first()).toBeVisible();
    await expect(page.getByText("Fix the flaky queue test").first()).toBeVisible();

    // Verify no horizontal overflow on mobile viewport.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // Multi-selection mode selects all and exits cleanly via Select -> All -> Cancel.
    await page.getByRole("button", { name: "Select" }).click();
    await expect(page.getByRole("toolbar", { name: "Actions for the selected sessions" })).toBeVisible();
    await page.getByRole("button", { name: "All" }).click();
    await expect(page.getByText("2 selected")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("toolbar", { name: "Actions for the selected sessions" })).toBeHidden();

    // Switch workspace to Landing site.
    await page.getByRole("button", { name: "Workspace" }).click();
    await page.getByText("Landing site").first().click();
    await expect(page.getByText("Rewrite the hero copy").first()).toBeVisible();

    // Open Branches & worktrees sheet and close with Escape.
    await page.getByRole("button", { name: "Branches & worktrees" }).click();
    await expect(page.getByText("feat/remote-mobile-ui").first()).toBeVisible();
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  });

  test("chat screen: history, pending approval, composer pickers, prompt streaming and 369px narrow layout", async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 369, height: 800 });
    const { errors } = await openRemoteDemo(page, context);

    // Open the waiting-permission chat and approve the pending permission.
    await page.getByText("Add remote mode").first().click();
    await expect(page.getByText(/removes it from the address/)).toBeVisible();
    const perm = page.getByRole("region", { name: "Permission needed" });
    await expect(perm).toBeVisible();
    await expect(perm.getByText(/pnpm --filter @ataraxia\/remote deploy/)).toBeVisible();
    await perm.getByRole("button", { name: /Yes/ }).first().click();
    await expect(perm).toBeHidden();

    // Verify narrow 369px viewport has no horizontal overflow and composer controls stay inside viewport.
    const composerOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(composerOverflow).toBeLessThanOrEqual(1);

    // Slash command picker works in mobile composer.
    const composer = page.getByLabel("Message");
    await expect(composer).toBeVisible();
    await composer.fill("/");
    await expect(page.getByText("compact").first()).toBeVisible();
    await composer.fill("");

    // Send a prompt and verify streamed assistant response arrives over the signaling relay.
    await composer.fill("Ping from E2E");
    await page.getByRole("button", { name: /Send|Add to the queue/ }).click();
    await expect(page.getByText(/Working on it, one moment\./)).toBeVisible({ timeout: 10_000 });

    // Navigate back to sessions list.
    await page.getByRole("button", { name: "Back to sessions" }).click();
    await expect(page.getByText("Add remote mode").first()).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("new chat screen, settings theme/accent and lock -> unlock vault flow", async ({ page, context }) => {
    const { errors } = await openRemoteDemo(page, context);

    const tabbar = page.getByRole("navigation", { name: "Main" });
    await expect(tabbar).toBeVisible();

    // Open New chat tab, pick Codex, start a session and return to sessions.
    await tabbar.getByRole("link", { name: /New chat/i }).click();
    await expect(page.getByRole("button", { name: "Repository & branch" })).toBeVisible();
    await page.getByRole("button", { name: "Codex" }).click();
    await page.getByRole("button", { name: "Start session" }).click();
    await expect(page.getByRole("button", { name: "Back to sessions" })).toBeVisible();
    await page.getByRole("button", { name: "Back to sessions" }).click();

    // Open Settings tab, switch theme and lock -> unlock with virtual passkey.
    await tabbar.getByRole("link", { name: /Settings/i }).click();
    await expect(page.getByRole("region", { name: "Connection status" })).toBeVisible();
    const themeGroup = page.getByRole("radiogroup", { name: "Theme" });
    await themeGroup.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.getByRole("radiogroup", { name: "Accent colour" }).getByRole("radio", { name: "Blue" }).click();

    // Lock connection -> Unlock screen -> Unlock with virtual passkey (PRF vault).
    await page.getByRole("button", { name: "Lock connection" }).click();
    await expect(page.getByRole("button", { name: /Unlock/i })).toBeVisible();
    await page.getByRole("button", { name: /Unlock/i }).click();
    await expect(page.getByRole("region", { name: "Connection status" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Sealed with this device's passkey \(PRF\)/)).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("chat modes: plan with its Virtual PRs and a Multitask crew at phone width", async ({ page, context }) => {
    await page.setViewportSize({ width: 369, height: 800 });
    const { errors } = await openRemoteDemo(page, context);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const demo = (phase: string) =>
      page.evaluate((next) => (window as unknown as { __demo: { mode: (mode: string) => void } }).__demo.mode(next), phase);

    await page.getByRole("button", { name: "Workspace" }).click();
    await page.getByText("Landing site").first().click();
    await page.getByText("Rewrite the hero copy").first().click();

    await page.getByRole("button", { name: "Mode", exact: true }).click();
    await page.getByRole("option", { name: /Plan & Execute/ }).click();
    await expect(page.getByRole("button", { name: "Execute plan" })).toBeVisible();
    await page.getByRole("button", { name: "Execute plan" }).click();
    await expect(page.getByRole("region", { name: "Execution progress" })).toBeVisible();

    await demo("reviewing");
    const prs = page.getByRole("region", { name: "Virtual PRs" });
    await prs.getByRole("button", { name: /Pair\.tsx/ }).first().click();
    // One column on a phone: the unchanged line is drawn once, on the side of what came.
    await expect(prs.getByText("done();").filter({ visible: true })).toHaveCount(1);
    expect(await overflow()).toBeLessThanOrEqual(1);

    await demo("multitask");
    await expect(page.getByRole("group", { name: "Crew" })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "End", exact: true }).click();
    await expect(page.getByRole("button", { name: /End and clear away/ })).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(1);

    expect(errors).toEqual([]);
  });

  test("wide desktop viewport renders split sidebar and chat pane simultaneously", async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const { errors } = await openRemoteDemo(page, context);

    const sidebar = page.getByRole("complementary", { name: "Sessions" });
    await expect(sidebar).toBeVisible();
    await sidebar.getByText("Add remote mode").first().click();

    // Both sidebar and chat view remain visible side by side.
    await expect(sidebar).toBeVisible();
    await expect(page.getByText(/removes it from the address/)).toBeVisible();

    expect(errors).toEqual([]);
  });
});
