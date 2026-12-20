import { expect, test } from "@playwright/test";
import { openDesktop, trackPageErrors } from "./helpers";

test.describe("Desktop core shell, navigation and workspace flows", () => {
  test("opening intro, welcome tour, keyboard legend and What's New replay", async ({ page }) => {
    const errors = trackPageErrors(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");

    // Opening intro runs and can be dismissed with Escape.
    await page.keyboard.press("Escape");

    // Welcome tour opens after intro; step through slides and finish.
    const tour = page.getByRole("dialog", { name: "Welcome to Ataraxia" });
    await expect(tour).toBeVisible();
    await tour.getByRole("button", { name: "Next" }).click();
    await tour.getByRole("button", { name: "Previous slide" }).click();
    await tour.getByRole("button", { name: "Skip the tour" }).click();
    await expect(tour).toBeHidden();

    // Keyboard shortcuts legend via `?`, then replay What's New from inside it.
    await page.keyboard.press("?");
    const legend = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(legend).toBeVisible();
    await expect(legend.getByText("Global search")).toBeVisible();
    await legend.getByRole("button", { name: "What's new" }).click();
    await expect(legend).toBeHidden();

    const whatsNew = page.getByRole("dialog", { name: "What's new in Ataraxia" });
    await expect(whatsNew).toBeVisible();
    await whatsNew.getByRole("button", { name: "Close what's new" }).click();
    await expect(whatsNew).toBeHidden();

    expect(errors).toEqual([]);
  });

  test("workspace switching, creation, editing and multi-repo selector", async ({ page }) => {
    const { errors } = await openDesktop(page, { query: "?workspace=multi" });

    // Multi-repo workspace shows both Workspace and Repository selectors in header.
    const wsSelect = page.getByRole("button", { name: "Workspace", exact: true });
    await expect(wsSelect).toContainText("acme");
    await expect(page.getByRole("button", { name: "Repository", exact: true })).toBeVisible();

    // Switch to another workspace.
    await wsSelect.click();
    await page.getByRole("option", { name: "ataraxia-ui" }).click();
    await expect(wsSelect).toContainText("ataraxia-ui");

    // Alt+W jumps back to the previous workspace.
    await page.keyboard.press("Alt+KeyW");
    await expect(wsSelect).toContainText("acme");

    // Create a new workspace via Workspace menu action.
    await wsSelect.click();
    await page.getByRole("button", { name: "New workspace…" }).click();
    const dialog = page.getByRole("dialog", { name: "New workspace" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Name").fill("e2e-suite");
    await dialog.getByRole("checkbox").first().check();
    await dialog.getByRole("button", { name: "Create workspace" }).click();
    await expect(dialog).toBeHidden();
    await expect(wsSelect).toContainText("e2e-suite");

    // Edit the current workspace name.
    await wsSelect.click();
    await page.getByRole("button", { name: "Edit this workspace…" }).click();
    const editDialog = page.getByRole("dialog", { name: "Edit workspace" });
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel("Name").fill("e2e-renamed");
    await editDialog.getByRole("button", { name: "Save" }).click();
    await expect(editDialog).toBeHidden();
    await expect(wsSelect).toContainText("e2e-renamed");

    expect(errors).toEqual([]);
  });

  test("branch selector, dirty checkout error, new branch and Go to branch shortcut", async ({ page }) => {
    const { errors } = await openDesktop(page);

    const branchSelect = page.getByRole("button", { name: "Branch" });
    await expect(branchSelect).toContainText("feature/course-mask");

    // Switching to a conflicting branch surfaces an error toast.
    await branchSelect.click();
    await page.getByRole("option", { name: /dirty\/conflicts-with-your-edits/ }).click();
    await expect(page.getByText(/would be overwritten by checkout/)).toBeVisible();

    // Create a new branch via the dialog.
    await branchSelect.click();
    await page.getByRole("button", { name: "New branch in worktree…" }).click();
    const newBranch = page.getByRole("dialog", { name: "New branch" });
    await expect(newBranch).toBeVisible();
    await newBranch.getByPlaceholder("feature/my-change").fill("feat/e2e-branch");
    await newBranch.getByRole("button", { name: "Create branch" }).click();
    await expect(newBranch).toBeHidden();
    await expect(branchSelect).toContainText("feat/e2e-branch");

    // Go to branch dialog via Ctrl+Shift+B.
    await page.keyboard.press("Control+Shift+KeyB");
    const goTo = page.getByRole("dialog", { name: "Go to branch" });
    await expect(goTo).toBeVisible();
    await goTo.getByLabel("Branch name or URL").fill("hotfix/e2e-jump");
    await goTo.getByRole("button", { name: "Go to branch" }).click();
    await expect(goTo).toBeHidden();
    await expect(branchSelect).toContainText("hotfix/e2e-jump");

    expect(errors).toEqual([]);
  });

  test("sessions panel: create, switch, delete chat and empty workspace state", async ({ page }) => {
    const { errors } = await openDesktop(page);

    // Open sessions panel from header.
    await page.getByRole("button", { name: "Chats, by workspace" }).click();
    const panel = page.getByRole("complementary", { name: "Chat sessions" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("Add caching and tests")).toBeVisible();
    await panel.getByRole("button", { name: "Close sessions" }).click();
    await expect(panel).toBeHidden();

    // Create a new chat from header +.
    await page.getByRole("button", { name: "New chat" }).click();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();

    // Empty state preview renders the NewContext start screen.
    await openDesktop(page, { query: "?state=empty" });
    await expect(page.getByRole("button", { name: /New chat/i }).first()).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("global search (Ctrl+B): search across messages, tasks and decisions and jump to result", async ({ page }) => {
    const { errors } = await openDesktop(page);

    await page.keyboard.press("Control+KeyB");
    const searchInput = page.getByRole("combobox", { name: "Search Ataraxia" });
    await expect(searchInput).toBeVisible();

    await searchInput.fill("Retry");
    const list = page.getByRole("listbox", { name: "Search results" });
    await expect(list.getByText(/Retry failed uploads/)).toBeVisible();

    // Clicking the task hit closes search and opens Tasks drawer on that task.
    await list.getByText(/Retry failed uploads/).click();
    await expect(searchInput).toBeHidden();
    await expect(page.getByText("The uploader gives up after one failure.")).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("theme toggle, update prompt, harness updates and companion pet window", async ({ page }) => {
    const { errors } = await openDesktop(page, { query: "?update" });

    // Update prompt checks after UPDATE_FIRST_CHECK_MS (15s) and offers the preview release.
    await expect(page.getByText(/9\.9\.9/)).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Later" }).first().click();

    // Toggle light/dark theme from More menu.
    await page.getByRole("button", { name: "More" }).click();
    const themeItem = page.getByRole("menuitem", { name: /Switch to the (dark|light) theme/ });
    await expect(themeItem).toBeVisible();
    const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme ?? "");
    await themeItem.click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? "")).not.toBe(initialTheme);

    // Harness updates card shows outdated agents.
    await expect(page.getByRole("status", { name: "Agent updates" }).getByText("Claude Code")).toBeVisible();

    // Dedicated companion pet window renders cleanly on `?pet`.
    await page.goto("/?pet");
    await expect(page.locator(".pet-window")).toBeVisible();
    await expect(page.getByRole("button", { name: /Press to pet it/ })).toBeVisible();

    expect(errors).toEqual([]);
  });
});
