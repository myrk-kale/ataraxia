import { expect, type BrowserContext, type Page } from "@playwright/test";

export function trackPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
}

/**
 * Opens the desktop app in Vite dev mode (backed by `tauriMock.ts`) and dismisses the
 * dev-only welcome tour unless `keepTour` is set.
 */
export async function openDesktop(
  page: Page,
  options: { query?: string; keepTour?: boolean } = {},
): Promise<{ errors: string[] }> {
  const errors = trackPageErrors(page);
  const query = options.query ? (options.query.startsWith("?") ? options.query : `?${options.query}`) : "";
  await page.goto(`/${query}`);

  const tour = page.getByRole("dialog", { name: "Welcome to Ataraxia" });
  if (!options.keepTour) {
    await expect(tour).toBeVisible();
    await tour.getByRole("button", { name: "Skip the tour" }).click();
    await expect(tour).toBeHidden();
  }

  await expect(page.getByRole("banner")).toBeVisible();
  return { errors };
}

/**
 * Attaches a virtual WebAuthn PRF authenticator to the Chromium context and opens the
 * remote PWA in `#demo` mode, waiting until pairing and initial overview load succeed.
 */
export async function openRemoteDemo(
  page: Page,
  context: BrowserContext,
): Promise<{ errors: string[] }> {
  const errors = trackPageErrors(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto("/#demo");
  // Wait for `demoHost` to publish its pairing link and `Pair` to mount.
  await page.waitForFunction(() => Boolean((window as unknown as { __demo?: { link?: string } }).__demo?.link), undefined, {
    timeout: 15_000,
  });
  const pairButton = page.getByRole("button", { name: "Pair device" });
  // If `demoHost` set `location.hash` before `Pair` mounted its `hashchange` listener, re-apply it cleanly.
  if (!(await pairButton.isVisible())) {
    await page.evaluate(() => {
      const link = (window as unknown as { __demo?: { link?: string } }).__demo?.link;
      if (link) {
        const nextHash = new URL(link).hash;
        location.hash = "";
        location.hash = nextHash;
      }
    });
  }
  await expect(pairButton).toBeVisible({ timeout: 10_000 });
  await pairButton.click();

  // Wait for the demo host to approve and the phone to land on the sessions list.
  await expect(page.getByText("Add remote mode").first()).toBeVisible({ timeout: 20_000 });
  return { errors };
}
