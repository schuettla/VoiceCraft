import audio from "./audio";
import components from "./components";
import dictation from "./dictation";
import editor from "./editor";
import generate from "./generate";
import library from "./library";
import models from "./models";
import profiles from "./profiles";
import settings from "./settings";
import ui from "./ui";
import shell from "./shell";
import studio from "./studio";
import transcribe from "./transcribe";

/** Every message, merged. Add a new area's file here. */
export const messages = {
  ...shell,
  ...components,
  ...audio,
  ...settings,
  ...models,
  ...profiles,
  ...generate,
  ...library,
  ...editor,
  ...ui,
  ...studio,
  ...transcribe,
  ...dictation,
} as const;

type Keys = keyof typeof messages;

/** `fmt.seconds_one` / `fmt.seconds_other` are looked up as `fmt.seconds` with a `count`. */
type Base<K extends string> = K extends `${infer B}_${"one" | "other" | "zero" | "two" | "few" | "many"}`
  ? B
  : K;

export type MessageKey = Base<Keys & string>;
