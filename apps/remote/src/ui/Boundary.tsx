import { Component, type ReactNode } from "react";
import { AtaraxiaMark, Button, Notice } from "./primitives";

/** A screen that fails to draw must not leave the phone with a white page: say so, and offer to start over. */
export class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("The screen failed to draw", error);
  }

  render() {
    if (!this.state.failed) {
      return this.props.children;
    }
    return (
      <main className="cg-ambient-glow flex h-full items-center justify-center bg-canvas px-4 safe-top safe-bottom">
        <div className="w-full max-w-[420px] space-y-5 rounded-[28px] border border-line bg-panel p-6 shadow-float">
          <div className="flex items-center gap-3">
            <AtaraxiaMark size={28} />
            <span className="text-[15px] font-semibold text-ink">Ataraxia</span>
          </div>
          <Notice
            tone="error"
            title="Something went wrong"
            action={
              <Button
                variant="primary"
                size="sm"
                className="w-full"
                onClick={() => {
                  location.hash = "/";
                  location.reload();
                }}
              >
                Start again
              </Button>
            }
          >
            This screen could not be drawn. Your sessions on the computer are not affected.
          </Notice>
        </div>
      </main>
    );
  }
}
