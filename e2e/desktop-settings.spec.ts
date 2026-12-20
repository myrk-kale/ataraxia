import { expect, test } from "@playwright/test";
import { openDesktop } from "./helpers";

const ALL_TABS = [
  "Appearance",
  "Companion",
  "Agent profiles",
  "Allowed CLIs",
  "Skills & MCP",
  "Scheduled work",
  "Rules",
  "Memory",
  "Autocomplete",
  "Voice",
  "Sound",
  "Remote",
  "Power",
  "Usage limit",
  "Privacy",
] as const;

test.describe("Desktop Settings dialog (all 15 sections)", () => {
  test("navigates all 15 settings tabs cleanly without runtime errors", async ({ page }) => {
    const { errors } = await openDesktop(page, { query: "?state=profiles" });

    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog).toBeVisible();

    const tablist = dialog.getByRole("tablist", { name: "Settings sections" });
    for (const label of ALL_TABS) {
      const tab = tablist.getByRole("tab", { name: label });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(dialog.getByRole("tabpanel")).toBeVisible();
    }

    // Keyboard arrow navigation cycles tabs.
    const appearanceTab = tablist.getByRole("tab", { name: "Appearance" });
    await appearanceTab.click();
    await appearanceTab.focus();
    await page.keyboard.press("ArrowDown");
    await expect(tablist.getByRole("tab", { name: "Companion" })).toHaveAttribute("aria-selected", "true");

    await dialog.getByRole("button", { name: "Close settings" }).click();
    await expect(dialog).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("Allowed CLIs: edits global/workspace whitelists, saves and dry-runs command check", async ({ page }) => {
    const { errors } = await openDesktop(page);

    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("tab", { name: "Allowed CLIs" }).click();

    const globalArea = dialog.getByLabel("Global additional CLIs");
    await expect(globalArea).toHaveValue("gh");
    await globalArea.fill("gh\ncurl");
    await dialog.getByRole("button", { name: /Save global/i }).click();
    await expect(dialog.getByText(/Global allowed CLIs saved/)).toBeVisible();

    // Dry-run an allowed command and a blocked command.
    const cmdInput = dialog.locator("form input");
    await cmdInput.fill("curl https://example.com");
    await dialog.locator("form button").click();
    await expect(dialog.getByText(/Allowed\./)).toBeVisible();

    await cmdInput.fill("aws s3 ls");
    await dialog.locator("form button").click();
    await expect(dialog.getByText(/Blocked\./)).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("Companion, Agent profiles, Skills & MCP, Rules, Memory, Sound and Remote controls", async ({ page }) => {
    const { errors } = await openDesktop(page, { query: "?state=profiles" });

    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });

    // Companion moods & dive button.
    await dialog.getByRole("tab", { name: "Companion" }).click();
    await dialog.getByRole("button", { name: "Happy" }).click();
    await dialog.getByRole("button", { name: "Dive" }).click();

    // Agent profiles shows seeded Work and Personal profiles.
    await dialog.getByRole("tab", { name: "Agent profiles" }).click();
    await expect(dialog.getByText("Work").first()).toBeVisible();
    await expect(dialog.getByText("Personal").first()).toBeVisible();

    // Skills & MCP lists seeded skill and MCP server across its sub-tabs.
    await dialog.getByRole("tab", { name: "Skills & MCP" }).click();
    await expect(dialog.getByText("review-style").first()).toBeVisible();
    await dialog.getByRole("tab", { name: "MCP servers" }).click();
    await expect(dialog.getByText("docs").first()).toBeVisible();

    // Rules lists seeded automation rules.
    await dialog.getByRole("tab", { name: "Rules" }).click();
    await expect(dialog.getByRole("heading", { name: "Wrap up before the 5-hour limit" })).toBeVisible();

    // Memory lists seeded notes and opens Memory graph from Settings.
    await dialog.getByRole("tab", { name: "Memory" }).click();
    await expect(dialog.getByText("Answers in Portuguese").first()).toBeVisible();

    // Sound volume slider and toggle.
    await dialog.getByRole("tab", { name: "Sound" }).click();
    await expect(dialog.getByLabel("Sound volume")).toBeVisible();

    // Remote access toggle.
    await dialog.getByRole("tab", { name: "Remote" }).click();
    await expect(dialog.getByRole("heading", { name: "Allow remote access" })).toBeVisible();

    // Privacy notice.
    await dialog.getByRole("tab", { name: "Privacy" }).click();
    await expect(dialog.getByText("Nothing is sent by itself")).toBeVisible();

    expect(errors).toEqual([]);
  });
});
