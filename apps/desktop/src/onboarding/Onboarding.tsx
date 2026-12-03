import { markWhatsNewSeen } from "../whatsnew/store";
import { SLIDES } from "./slides";
import { TourDialog } from "./TourDialog";
import { markOnboardingSeen } from "./store";

/**
 * The welcome tour, for whoever has not seen it. It is shown once (the mark is kept when it is
 * closed, finished or skipped), and can be opened again from the keyboard shortcuts. The tour always
 * describes the app as it is now, so finishing it also counts every page of What's new as seen.
 */
export function Onboarding({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  function close() {
    markOnboardingSeen();
    markWhatsNewSeen();
    onClose();
  }

  return <TourDialog finishLabel="Start using Ataraxia" isOpen={isOpen} label="Welcome to Ataraxia" skipLabel="Skip the tour" slides={SLIDES} onClose={close} />;
}
