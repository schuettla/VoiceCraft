import { LANGUAGES, getSystemLanguage, useLanguage, useT, type LanguagePreference } from "@/i18n";
import { OptionSelect } from "./common";

/**
 * Interface-language chooser for places that can't reach Settings yet (the
 * first-run setup). Same store as the Settings page, so the two stay in step.
 */
export function LanguagePicker({ className }: { className?: string }) {
  const t = useT();
  const { preference, setPreference } = useLanguage();
  return (
    <OptionSelect
      size="sm"
      className={className}
      value={preference}
      onChange={(value) => setPreference(value as LanguagePreference)}
      options={[
        {
          value: "system",
          label: t("settings.language.system", {
            language: LANGUAGES.find((language) => language.code === getSystemLanguage())?.name ?? "",
          }),
        },
        ...LANGUAGES.map((language) => ({ value: language.code, label: language.name })),
      ]}
    />
  );
}
