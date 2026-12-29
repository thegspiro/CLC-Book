import { readFileSync } from "node:fs";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, test } from "vitest";
import { setDeviceDark } from "../testing";
import { schemes } from "./schemes";
import { readViewing, useViewing, ViewingProvider } from "./viewing";

function show(userKey?: string) {
  return renderHook(() => useViewing(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ViewingProvider userKey={userKey}>{children}</ViewingProvider>
    ),
  });
}
const schemeFor = (userKey: string) => readViewing(localStorage, userKey).scheme;
const html = document.documentElement;
const themeColor = () =>
  document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null;

beforeEach(() => {
  document.head.innerHTML = '<meta name="theme-color" content="" />';
  html.removeAttribute("data-scheme");
});

test("choosing a scheme turns off follow device", () => {
  const { result } = show("a");
  act(() => {
    result.current.setFollowDevice(true);
    result.current.setScheme("contrast");
  });
  expect(result.current).toMatchObject({ scheme: "contrast", followDevice: false });
});

test("two people on one browser keep their own schemes", () => {
  const a = show("a");
  act(() => {
    a.result.current.setScheme("dark");
  });
  a.unmount();
  const b = show("b");
  expect(b.result.current.scheme).toBe("light");
  act(() => {
    b.result.current.setScheme("light");
  });
  expect([schemeFor("a"), schemeFor("b")]).toEqual(["dark", "light"]);
});

test("blocked storage falls back to light", () => {
  const brokenStorage = {
    getItem: () => {
      throw new DOMException("blocked", "SecurityError");
    },
  };
  expect(readViewing(brokenStorage, "a").scheme).toBe("light");
});

test.each(["", "null", "7", "{", '{"scheme":"pink"}', '{"scheme":"constructor"}', "[]"])(
  "a stored value of %j falls back to light",
  (stored) => {
    localStorage.setItem("clc.viewing.a", stored);
    expect(readViewing(localStorage, "a")).toEqual({
      ...{ scheme: "light", followDevice: false, textSize: 18 },
    });
  },
);

test("the text size is one of five, and changes nothing else", () => {
  const { result } = show("a");
  expect(html.dataset.textSize).toBe("18");
  act(() => {
    result.current.setScheme("dark");
  });
  act(() => {
    result.current.setTextSize(22);
  });
  expect(html.dataset.textSize).toBe("22");
  expect(readViewing(localStorage, "a")).toMatchObject({ scheme: "dark", textSize: 22 });
  localStorage.setItem("clc.viewing.b", '{"scheme":"dark","textSize":300}');
  expect(readViewing(localStorage, "b")).toMatchObject({ scheme: "dark", textSize: 18 });
});

test("follow device takes light or dark from the device and keeps up with it", () => {
  const { result } = show("a");
  act(() => {
    result.current.setScheme("contrast");
    result.current.setFollowDevice(true);
  });
  expect(result.current).toMatchObject({ scheme: "light", followDevice: true });
  act(() => {
    setDeviceDark(true);
  });
  expect(result.current.scheme).toBe("dark");
  expect(html.dataset.scheme).toBe("dark");
  // Turning it off keeps what is on the screen.
  act(() => {
    result.current.setFollowDevice(false);
  });
  act(() => {
    setDeviceDark(false);
  });
  expect(result.current).toMatchObject({ scheme: "dark", followDevice: false });
});

test("the scheme is put on the page and on the browser's own bar", () => {
  const { result } = show("a");
  act(() => {
    result.current.setScheme("dark");
  });
  expect(html.dataset.scheme).toBe("dark");
  expect(themeColor()).toBe(schemes.dark.bg);
});

test("signed out keeps the scheme that was used last here", () => {
  const a = show("a");
  act(() => {
    a.result.current.setScheme("dark");
  });
  a.unmount();
  expect(show().result.current.scheme).toBe("dark");
});

test("signing in brings your own scheme, and signing out leaves it", () => {
  localStorage.setItem("clc.viewing.b", '{"scheme":"contrast","followDevice":false}');
  let userKey: string | undefined;
  const { result, rerender } = renderHook(() => useViewing(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ViewingProvider userKey={userKey}>{children}</ViewingProvider>
    ),
  });
  expect(result.current.scheme).toBe("light");
  userKey = "b";
  rerender();
  expect(result.current.scheme).toBe("contrast");
  userKey = undefined;
  rerender();
  expect(result.current.scheme).toBe("contrast");
  expect(show().result.current.scheme).toBe("contrast");
});

test("the script in index.html agrees with the app before anything is drawn", () => {
  const page = readFileSync("index.html", "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1] ?? "";
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function(script) as () => void;
  for (const [stored, deviceDark, expected] of [
    ['{"scheme":"dark","followDevice":false}', false, "dark"],
    ['{"scheme":"contrast","followDevice":false}', true, "contrast"],
    ['{"scheme":"light","followDevice":true}', true, "dark"],
    ['{"scheme":"dark","followDevice":true}', false, "light"],
    ["{", true, "light"],
    [null, true, "light"],
  ] as const) {
    localStorage.clear();
    if (stored !== null) localStorage.setItem("clc.viewing.last", stored);
    setDeviceDark(deviceDark);
    html.dataset.scheme = "light"; // as in the file
    document.querySelector("meta")?.setAttribute("content", schemes.light.bg);
    run();
    expect(html.dataset.scheme).toBe(expected);
    expect(themeColor()).toBe(schemes[expected].bg);
    expect(show().result.current.scheme).toBe(expected);
  }
  expect(page).toContain('data-scheme="light"');
  expect(page).toContain(`<meta name="theme-color" content="${schemes.light.bg}"`);
});
