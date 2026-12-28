import { useEffect, useRef, useState } from "react";
import { Icon } from "../ui/Icon";
import type { SaveState as State } from "./saving";

interface Words {
  words: string;
  /** What it means for the person, where there is room for a second line. */
  more?: string;
  /** All of it in the bar of a phone, where there is room for about twenty letters. */
  short?: string;
}

function wordsFor({ is, code, kept }: State): Words {
  const here = kept ? { more: "Your words are kept on this device" } : {};
  switch (is) {
    case "saved":
      return { words: "All changes saved" };
    case "waiting":
      return { words: "Not saved yet" };
    case "saving":
      return { words: "Saving…" };
    case "offline": {
      const noConnection = code === "offline";
      return {
        words: `Not saved yet: ${noConnection ? "no connection" : "the server is not ready"}`,
        ...(kept
          ? { ...here, short: noConnection ? "Offline, kept here" : "Not sent, kept here" }
          : { more: "Keep this window open", short: "Not saved yet" }),
      };
    }
    case "signed_out":
      return { words: "Sign in to save", ...here };
    case "moved":
    case "changed":
      return { words: "No longer saved here" };
    case "refused":
      return { words: "Not saved" };
  }
}

const good = new Set(["saved", "waiting", "saving"]);

/** Always there, and always in words. A refusal is also said aloud, in the notice about it. */
export function SaveState({ state, reading }: { state: State; reading: boolean }) {
  const { words, more, short }: Words = reading ? { words: "Only to read here" } : wordsFor(state);
  const isGood = reading || good.has(state.is);
  return (
    <span className={isGood ? "save-state" : "save-state save-state-failed"}>
      {!reading && state.is === "saved" && <Icon name="check" />}
      {!isGood && <Icon name="attention" />}
      <span className="save-state-words">
        <span className={short === undefined ? undefined : "save-state-long"}>{words}</span>
        {short !== undefined && <span className="save-state-short">{short}</span>}
        {more !== undefined && <span className="save-state-more">{more}</span>}
      </span>
    </span>
  );
}

/** Says aloud that the connection is gone, and that it is back, but not every save. */
export function SaidAloud({ state: { is, kept } }: { state: State }) {
  const [said, setSaid] = useState("");
  const wasOffline = useRef(false);
  useEffect(() => {
    if (is === "offline" && !wasOffline.current) {
      wasOffline.current = true;
      setSaid(
        kept
          ? "Not saved yet. Your words are kept on this device until the server can be reached."
          : "Not saved yet. Keep this window open until the server can be reached.",
      );
    } else if (is === "saved" && wasOffline.current) {
      wasOffline.current = false;
      setSaid("All changes are saved again.");
    }
  }, [is, kept]);
  return (
    <p className="sr-only" aria-live="polite">
      {said}
    </p>
  );
}
