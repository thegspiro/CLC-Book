/** How the app looks: each person's choice, kept in this browser. */

import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { schemes, type Scheme } from "./schemes";

/** The size of the words on the page while writing, in pixels at the browser's usual size. */
export const textSizes = [16, 18, 20, 22, 24] as const;
export type TextSize = (typeof textSizes)[number];

interface Choice {
  scheme: Scheme;
  followDevice: boolean;
  textSize: TextSize;
}

interface Viewing extends Choice {
  setScheme: (scheme: Scheme) => void;
  setFollowDevice: (on: boolean) => void;
  setTextSize: (size: TextSize) => void;
}

const standard: Choice = { scheme: "light", followDevice: false, textSize: 18 };
// The one used last in this browser, for the screens before signing in and for the script in
// index.html. A user key is 86 characters long, so it can never be "last".
const LAST = "last";
const storageName = (key: string) => `clc.viewing.${key}`;

/** What this person chose here, or the standard choice if there is none or it cannot be read. */
export function readViewing(storage: Pick<Storage, "getItem">, userKey: string): Choice {
  try {
    const stored = JSON.parse(storage.getItem(storageName(userKey)) ?? "null") as unknown;
    if (typeof stored !== "object" || stored === null || !("scheme" in stored)) return standard;
    const { scheme } = stored;
    if (typeof scheme !== "string" || !Object.hasOwn(schemes, scheme)) return standard;
    const followDevice = "followDevice" in stored && stored.followDevice === true;
    const size = "textSize" in stored ? stored.textSize : null;
    const textSize = textSizes.find((one) => one === size) ?? standard.textSize;
    return { scheme: scheme as Scheme, followDevice, textSize };
  } catch {
    return standard;
  }
}

// Reading window.localStorage throws by itself where storage is blocked, so only here, late.
const browserStorage: Pick<Storage, "getItem"> = {
  getItem: (key) => window.localStorage.getItem(key),
};

function write(key: string, choice: Choice): void {
  try {
    window.localStorage.setItem(storageName(key), JSON.stringify(choice));
  } catch {
    // Blocked or full: the choice still holds until the page is closed.
  }
}

const deviceIsDark = () => window.matchMedia("(prefers-color-scheme: dark)");
const deviceScheme = (): Scheme => (deviceIsDark().matches ? "dark" : "light");

const Context = createContext<Viewing | null>(null);

export function ViewingProvider(props: { userKey: string | undefined; children: ReactNode }) {
  const { userKey, children } = props;
  const [choice, setChoice] = useState(() => readViewing(browserStorage, userKey ?? LAST));
  const [device, setDevice] = useState(deviceScheme);
  const [shownFor, setShownFor] = useState(userKey);
  if (shownFor !== userKey) {
    setShownFor(userKey);
    // Signing out leaves the screen as it is.
    if (userKey !== undefined) setChoice(readViewing(browserStorage, userKey));
  }
  const scheme = choice.followDevice ? device : choice.scheme;

  useLayoutEffect(() => {
    const query = deviceIsDark();
    const update = () => {
      setDevice(deviceScheme());
    };
    query.addEventListener("change", update);
    return () => {
      query.removeEventListener("change", update);
    };
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.scheme = scheme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", schemes[scheme].bg);
  }, [scheme]);

  useLayoutEffect(() => {
    document.documentElement.dataset.textSize = String(choice.textSize);
  }, [choice.textSize]);

  useLayoutEffect(() => {
    if (userKey !== undefined) write(LAST, choice);
  }, [userKey, choice]);

  const choose = (next: Choice) => {
    setChoice(next);
    if (userKey !== undefined) write(userKey, next);
  };
  const viewing: Viewing = {
    scheme,
    followDevice: choice.followDevice,
    textSize: choice.textSize,
    setScheme: (chosen) => {
      choose({ ...choice, scheme: chosen, followDevice: false });
    },
    // Keeps what is on the screen, so that turning it off again changes nothing.
    setFollowDevice: (on) => {
      choose({ ...choice, scheme: on ? deviceScheme() : scheme, followDevice: on });
    },
    setTextSize: (textSize) => {
      choose({ ...choice, textSize });
    },
  };
  return <Context value={viewing}>{children}</Context>;
}

export function useViewing(): Viewing {
  const viewing = useContext(Context);
  if (viewing === null) throw new Error("useViewing needs a ViewingProvider");
  return viewing;
}
