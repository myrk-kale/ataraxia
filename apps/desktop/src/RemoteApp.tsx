import { I18nProvider } from "@heroui/react";
import { AppShell } from "./app/AppShell";
import { AppearanceProvider } from "./app/appearance/store";
import "./styles/index.css";

export default function RemoteApp() {
  return (
    <I18nProvider locale="en-US">
      <AppearanceProvider>
        <AppShell remote />
      </AppearanceProvider>
    </I18nProvider>
  );
}
