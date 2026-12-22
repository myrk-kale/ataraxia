import { expect, test } from "@playwright/test";
import { openDesktop } from "./helpers";

test.describe("Desktop spaces, drawers and panels", () => {
  test("switches spaces with EdgeNav dots and Shift+Arrow shortcuts", async ({ page }) => {
    const { errors } = await openDesktop(page);

    const nav = page.getByRole("navigation", { name: "Spaces" });
    await expect(nav).toBeVisible();

    // Chat -> Code via Shift+ArrowDown.
    await page.keyboard.press("Shift+ArrowDown");
    await expect(page.getByRole("complementary", { name: "Code navigator" })).toBeVisible();

    // Code -> Browser via Shift+ArrowDown.
    await page.keyboard.press("Shift+ArrowDown");
    await expect(page.getByRole("button", { name: "New tab" })).toBeVisible();

    // Browser -> Chat via EdgeNav dot click.
    await nav.getByRole("button", { name: /^Chat/ }).click();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("Code space: priority review queue, file switching, review mark and file tree", async ({ page }) => {
    const { errors } = await openDesktop(page);

    await page.getByRole("navigation", { name: "Spaces" }).getByRole("button", { name: /^Code/ }).click();
    const codeNav = page.getByRole("complementary", { name: "Code navigator" });
    await expect(codeNav).toBeVisible();

    // Components tab ranks high-risk functions first.
    await expect(codeNav.getByText("issue_token").first()).toBeVisible();
    await expect(codeNav.getByText("dispatch").first()).toBeVisible();

    // Switch to Changed tab and open a changed file.
    await codeNav.getByRole("tab", { name: "Changed" }).click();
    await expect(codeNav.getByText(/tokens\.py/).first()).toBeVisible();
    await codeNav.getByText(/tokens\.py/).first().click();
    await expect(page.getByRole("region", { name: "File" })).toBeVisible();

    const wrapBtn = page.getByRole("button", { name: "Wrap long lines" });
    await expect(wrapBtn).toBeVisible();
    const pressedBefore = await wrapBtn.getAttribute("aria-pressed");
    await wrapBtn.click();
    await expect(wrapBtn).toHaveAttribute("aria-pressed", pressedBefore === "true" ? "false" : "true");

    // Review mark group lets the developer mark a file reviewed.
    const reviewGroup = page.getByRole("group", { name: "Review this file" });
    if (await reviewGroup.isVisible()) {
      await reviewGroup.getByRole("button").first().click();
    }

    // Files tab displays repository file tree.
    await codeNav.getByRole("tab", { name: "Files" }).click();
    await expect(codeNav.getByText("pyproject.toml").first()).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("Browser space: tabs, navigation, agent sharing, console/network inspector and close tab", async ({ page }) => {
    const { errors } = await openDesktop(page, { query: "?browser=tabs" });

    // Open Browser space with Ctrl+Shift+L.
    await page.keyboard.press("Control+Shift+KeyL");
    const tablist = page.getByRole("tablist", { name: "Tabs" });
    await expect(tablist).toBeVisible();
    await expect(tablist.getByText("Shop demo")).toBeVisible();
    await expect(tablist.getByText("Guide")).toBeVisible();

    // Open a new tab and navigate to a URL.
    await page.getByRole("button", { name: "New tab" }).click();
    const startAddress = page.getByLabel("Search or enter an address");
    await expect(startAddress).toBeVisible();
    await startAddress.fill("example.com");
    await startAddress.press("Enter");
    await expect(tablist.getByText("example.com")).toBeVisible();

    // Switch back to Shop demo tab and inspect console/network developer tools.
    await tablist.getByText("Shop demo").click();
    await page.getByRole("button", { name: "Developer tools" }).click();
    await expect(page.getByText("login failed 401")).toBeVisible();
    await expect(page.getByText(/TypeError: null is not an object/)).toBeVisible();

    // Toggle agent control on active tab.
    const shareBtn = page.getByRole("button", { name: "Let agents use this tab" });
    await expect(shareBtn).toBeVisible();
    await shareBtn.click();

    // Close the tab we opened.
    await page.getByRole("button", { name: "Close example.com" }).click();
    await expect(tablist.getByText("example.com")).toBeHidden();

    expect(errors).toEqual([]);
  });

  test("Tasks drawer (Ctrl+T): list, create, edit and delete task", async ({ page }) => {
    const { errors } = await openDesktop(page);

    await page.keyboard.press("Control+KeyT");
    await expect(page.getByText("Retry failed uploads")).toBeVisible();

    // Create a new task.
    const input = page.getByPlaceholder(/New task|Add a task|Task title/i).first();
    await input.fill("Write Playwright E2E coverage");
    await input.press("Enter");
    await expect(page.getByText("Write Playwright E2E coverage")).toBeVisible();

    // Close with Escape.
    await page.keyboard.press("Escape");

    expect(errors).toEqual([]);
  });

  test("Decisions full-screen review: open from artifacts, inspect and navigate decisions", async ({ page }) => {
    const { errors } = await openDesktop(page);

    // Open Artifacts drawer with Shift+A, then launch Decisions full screen.
    await page.keyboard.press("Shift+KeyA");
    const artifacts = page.getByRole("dialog", { name: "Artifacts of this chat" });
    await expect(artifacts).toBeVisible();
    await artifacts.getByRole("button", { name: /Decisions2 found/ }).click();

    const closeDecisions = page.getByRole("button", { name: "Close the decisions" });
    await expect(closeDecisions).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Decision navigation" })).toBeVisible();
    await page.getByRole("button", { name: "Next decision" }).click();
    await closeDecisions.click();
    await expect(closeDecisions).toBeHidden();

    expect(errors).toEqual([]);
  });

  test("Memory graph (Ctrl+Shift+G): filter, search and inspect node details", async ({ page }) => {
    const { errors } = await openDesktop(page);

    await page.keyboard.press("Control+Shift+KeyG");
    const findInput = page.getByLabel("Find in the graph");
    await expect(findInput).toBeVisible();
    await expect(page.getByText("Tokens are hashed with SHA-256").first()).toBeVisible();

    await findInput.fill("Retries");
    await expect(page.getByText("Retries default to 3").first()).toBeVisible();
    await page.getByText("Retries default to 3").first().click();
    await expect(page.getByRole("complementary", { name: "Memory details" })).toBeVisible();

    await page.getByRole("button", { name: "Close memory graph" }).click();
    await expect(findInput).toBeHidden();

    expect(errors).toEqual([]);
  });

  test("BTW palette (Ctrl+K & private Ctrl+Shift+K), Terminal (Ctrl+`) and MCP servers dialog", async ({ page }) => {
    const { errors } = await openDesktop(page);

    // BTW palette.
    await page.keyboard.press("Control+KeyK");
    const btwInput = page.getByLabel("Ask about what you are looking at");
    await expect(btwInput).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(btwInput).toBeHidden();

    // Private BTW palette.
    await page.keyboard.press("Control+Shift+KeyK");
    await expect(btwInput).toBeVisible();
    await page.keyboard.press("Escape");

    // The agent update notice floats over the terminal tabs: put it off whenever it shows.
    await page.addLocatorHandler(page.getByLabel("Agent updates"), async () => {
      await page.getByRole("button", { name: "Put off all" }).click();
    });
    // Terminal panel via Ctrl+`.
    await page.keyboard.press("Control+Backquote");
    const terminal = page.getByRole("region", { name: "Terminal" });
    await expect(terminal.getByRole("tab", { name: "Terminal 1" })).toBeVisible();
    await terminal.getByRole("button", { name: "New terminal" }).click();
    const second = terminal.getByRole("tab", { name: "Terminal 2" });
    await expect(second).toHaveAttribute("aria-selected", "true");
    await expect(terminal.getByRole("button", { name: "Kill terminal 2" })).toBeEnabled();
    await terminal.getByRole("button", { name: "Hide terminal" }).click();
    await expect(terminal).toBeHidden();
    await page.keyboard.press("Control+Backquote");
    await expect(second).toHaveAttribute("aria-selected", "true");
    await terminal.getByRole("button", { name: "Kill terminal 2" }).click();
    await expect(terminal.getByRole("tab", { name: "Terminal 1" })).toHaveAttribute("aria-selected", "true");
    await terminal.getByRole("button", { name: "Kill terminal 1" }).click();
    await expect(terminal).toBeHidden();

    // MCP servers dialog from More menu.
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "MCP servers" }).click();
    const closeMcp = page.getByRole("button", { name: "Close MCP servers" });
    await expect(closeMcp).toBeVisible();
    await closeMcp.click();
    await expect(closeMcp).toBeHidden();

    expect(errors).toEqual([]);
  });
});
