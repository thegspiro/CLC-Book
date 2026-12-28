import { afterEach, expect, test, vi } from "vitest";
import { messages } from "./messages";
import {
  nextPasskeyName,
  PasskeyError,
  promptForNewPasskey,
  promptForPasskey,
  validPasskeyName,
} from "./passkeys";

const browser = vi.hoisted(() => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
  browserSupportsWebAuthn: () => true,
}));
vi.mock("@simplewebauthn/browser", () => browser);

const named = (name: string) => Object.assign(new Error("from the browser"), { name });
const code = async (work: Promise<unknown>) => {
  const error = await work.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PasskeyError);
  return (error as PasskeyError).code;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

test.each(["NotAllowedError", "AbortError"])("%s means the person cancelled", async (name) => {
  browser.startRegistration.mockRejectedValue(named(name));
  browser.startAuthentication.mockRejectedValue(named(name));
  expect(await promptForNewPasskey({})).toBeNull();
  expect(await promptForPasskey({})).toBeNull();
});

test.each([
  ["InvalidStateError", "passkey_exists"],
  ["ConstraintError", "passkey_unsupported"],
  ["NotSupportedError", "passkey_unsupported"],
  ["SecurityError", "passkey_wrong_address"],
  ["UnknownError", "passkey_failed"],
])("%s is explained", async (name, expected) => {
  browser.startRegistration.mockRejectedValue(named(name));
  expect(await code(promptForNewPasskey({}))).toBe(expected);
});

test.each([
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)", 5, "iPhone"],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5, "iPad"],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0, "Mac"],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", 10, "Windows computer"],
  ["Mozilla/5.0 (Linux; Android 10; K) Chrome/148.0 Mobile Safari/537.36", 5, "Android phone"],
  ["Mozilla/5.0 (Linux; Android 10; K) Chrome/148.0 Safari/537.36", 5, "Android tablet"],
  ["Mozilla/5.0 (X11; Linux x86_64)", 0, "This computer"],
])("suggests a name for %s", (userAgent, maxTouchPoints, expected) => {
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints });
  expect(nextPasskeyName([])).toBe(expected);
});

test("does not suggest a name twice", () => {
  vi.stubGlobal("navigator", { userAgent: "Windows NT", maxTouchPoints: 0 });
  expect(nextPasskeyName(["Windows computer", "Phone"])).toBe("Windows computer 2");
  expect(nextPasskeyName(["Windows computer", "windows computer 2"])).toBe("Windows computer 3");
});

test.each([
  ["a tab inside", "My\tphone", false],
  ["a newline inside", "My\nphone", false],
  ["a delete character", "My\u007fphone", false],
  ["half a character", "My\ud800phone", false],
  ["an emoji", "My phone \u{1f600}", true],
  ["80 emoji", "\u{1f600}".repeat(80), true],
  ["81 emoji", "\u{1f600}".repeat(81), false],
  ["only spaces", "   ", false],
  ["a tab at the end, which is cut off", "Phone\t", true],
])("takes a name with %s as the server does", (_, name, expected) => {
  expect(validPasskeyName(name)).toBe(expected);
});

test("says what a name may not hold", () => {
  expect(messages.invalid_label).toContain("no tabs or line breaks");
});
