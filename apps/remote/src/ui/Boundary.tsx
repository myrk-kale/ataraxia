import { Component, type ReactNode } from "react";
import { Button, Notice } from "./primitives";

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
      <main className="flex h-full items-center justify-center bg-canvas px-6 safe-top safe-bottom">
        <div className="w-full max-w-[420px]">
          <Notice
            tone="error"
            title="Something went wrong"
            action={
              <Button
                size="sm"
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
