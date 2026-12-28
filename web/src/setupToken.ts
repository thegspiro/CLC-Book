/** The secret in a setup link comes after "#", so that no server ever logs it. */

let token: string | null = null;

/** Moves the token from the address to memory, and leaves no trace of it in the history. */
export function takeSetupToken(): string | null {
  if (location.pathname === "/setup" && location.hash.length > 1) {
    token = location.hash.slice(1);
    history.replaceState(null, "", "/setup");
  }
  return token;
}

/** Once used, or when there is no use for it any more. */
export function forgetSetupToken(): void {
  token = null;
}
