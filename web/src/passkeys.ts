/** The browser's part in making and using passkeys. */

import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";

export const passkeyMeaning =
  "A passkey lets you sign in with your fingerprint, face, or screen lock instead of a password.";

/** What the server sends to begin making or using a passkey. */
export interface Ceremony {
  challenge_id: string;
  options: object;
}

export class PasskeyError extends Error {
  readonly code: string;

  constructor(code: string, cause: unknown) {
    super(code, { cause });
    this.name = "PasskeyError";
    this.code = code;
  }
}

export const passkeysWork = (): boolean => browserSupportsWebAuthn();

const codes: Record<string, string> = {
  InvalidStateError: "passkey_exists",
  ConstraintError: "passkey_unsupported",
  NotSupportedError: "passkey_unsupported",
  SecurityError: "passkey_wrong_address",
};

/** The browser's answer, or null if the person cancelled or let it time out. */
async function prompt(ask: () => Promise<object>): Promise<object | null> {
  try {
    return await ask();
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "NotAllowedError" || name === "AbortError") return null;
    throw new PasskeyError(codes[name] ?? "passkey_failed", error);
  }
}

type NewOptions = Parameters<typeof startRegistration>[0]["optionsJSON"];
type SignInOptions = Parameters<typeof startAuthentication>[0]["optionsJSON"];

export const promptForNewPasskey = (options: object) =>
  prompt(() => startRegistration({ optionsJSON: options as NewOptions }));

export const promptForPasskey = (options: object) =>
  prompt(() => startAuthentication({ optionsJSON: options as SignInOptions }));

function deviceName(): string {
  const { userAgent, maxTouchPoints } = navigator;
  if (userAgent.includes("iPhone")) return "iPhone";
  // An iPad says it is a Mac, but no Mac has a touch screen.
  if (userAgent.includes("Mac")) return maxTouchPoints > 1 ? "iPad" : "Mac";
  if (userAgent.includes("Windows")) return "Windows computer";
  if (userAgent.includes("Android"))
    return userAgent.includes("Mobile") ? "Android phone" : "Android tablet";
  return "This computer";
}

/** A name to suggest, which none of these passkeys has yet. */
export function nextPasskeyName(taken: string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  const first = deviceName();
  let name = first;
  for (let number = 2; used.has(name.toLowerCase()); number++) name = `${first} ${number}`;
  return name;
}

/** Whether the server will take this name. Its own rule is the same. */
export function validPasskeyName(name: string): boolean {
  const trimmed = name.trim();
  // Counted as the server does, which takes an emoji as one.
  const { length } = Array.from(trimmed);
  // No control characters (a pasted tab, say) and no half characters.
  return length >= 1 && length <= 80 && !/[\p{Cc}\p{Cs}]/u.test(trimmed);
}
