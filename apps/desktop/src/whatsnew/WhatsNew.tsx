import { useMemo } from "react";
import { TourDialog } from "../onboarding/TourDialog";
import { PAGES } from "./pages";
import { markWhatsNewSeen, unseenPages } from "./store";

/**
 * What is new, for whoever has been through the welcome tour: the same dialog, with a page for each
 * thing added since, and only the pages not seen yet. Each page is marked when it comes on screen, and
 * skipping or finishing marks the rest. `all` shows every page again, seen or not (the replay from
 * the keyboard shortcuts).
 */
export function WhatsNew({ isOpen, all = false, onClose }: { isOpen: boolean; all?: boolean; onClose: () => void }) {
  // The list is taken when it opens: a page that is marked while it is read must not leave it.
  const pages = useMemo(() => (isOpen ? (all ? PAGES : unseenPages()) : []), [isOpen, all]);

  function close() {
    markWhatsNewSeen(pages.map((page) => page.id));
    onClose();
  }

  if (pages.length === 0) {
    return null;
  }
  return (
    <TourDialog
      finishLabel="Got it"
      isOpen={isOpen}
      label="What's new in Ataraxia"
      noun="Page"
      skipLabel="Close what's new"
      slides={pages}
      onClose={close}
      onView={(page) => markWhatsNewSeen([page.id])}
    />
  );
}
