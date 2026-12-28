import { Icon } from "../ui/Icon";
import type { SaveState as State } from "./saving";

/** Always there, and always in words. A failure is also said aloud, in the notice about it. */
export function SaveState({ state, reading }: { state: State; reading: boolean }) {
  const words = {
    saved: "All changes saved",
    waiting: "Not saved yet",
    saving: "Saving…",
    failed: "Not saved",
  }[state.is];
  return (
    <span className={`save-state save-state-${reading ? "reading" : state.is}`}>
      {!reading && state.is === "saved" && <Icon name="check" />}
      {!reading && state.is === "failed" && <Icon name="attention" />}
      {reading ? "Only to read here" : words}
    </span>
  );
}
