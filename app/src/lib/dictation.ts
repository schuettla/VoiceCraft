import { useEffect } from "react";
import { useT } from "@/i18n";
import { dictationApi, isTauri } from "./tauri";

/**
 * Hand the shell the tray menu's texts, and again whenever the language changes:
 * the menu is drawn by the shell, but all UI text goes through `app/src/i18n`.
 */
export function useDictationTrayLabels() {
  const t = useT();
  useEffect(() => {
    if (!isTauri()) return;
    void dictationApi
      .labels({
        open: t("dictation.tray.open"),
        pause: t("dictation.tray.pause"),
        copy: t("dictation.tray.copy"),
        quit: t("dictation.tray.quit"),
        tooltip: t("dictation.tray.tooltip"),
      })
      .catch(() => undefined);
  }, [t]);
}
