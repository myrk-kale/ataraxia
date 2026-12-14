import type { ReactNode } from "react";
import { Boundary } from "./Boundary";
import { MenuProvider } from "./menu";
import { SnackbarProvider } from "./snackbar";

/** What every screen of the app's own interface shares: its menus, and the notices with Undo. Not the mirrored desktop, which has its own. */
export function Chrome({ children }: { children: ReactNode }) {
  return (
    <MenuProvider>
      <SnackbarProvider>
        <Boundary>{children}</Boundary>
      </SnackbarProvider>
    </MenuProvider>
  );
}
