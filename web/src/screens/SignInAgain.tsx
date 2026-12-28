import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../api";
import { whenCalm } from "../calm";
import { messageFor } from "../messages";
import { passkeysWork } from "../passkeys";
import { useMe, useSession, type Me } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Notice } from "../ui/Notice";
import { useSignIn } from "../useSignIn";

/** Takes in whoever signs in over an open page. If it is someone else, the page is left. */
export function useComeBack(): (me: Me) => void {
  const { signedIn } = useSession();
  const { user_key } = useMe();
  const navigate = useNavigate();
  return (me) => {
    if (me.user_key !== user_key) void navigate("/", { replace: true });
    signedIn(me, "passkey");
  };
}

/** Over a page whose session has ended, and which stays as it is behind this. */
export function SignInAgain() {
  const { state, askToSignIn } = useSession();
  const comeBack = useComeBack();
  const { busy, error, signIn } = useSignIn(comeBack);
  const [shown, setShown] = useState(false);
  const expired = state.status === "in" ? state.expired : undefined;

  useEffect(() => {
    if (expired !== "ask") return;
    const callOff = whenCalm(() => {
      setShown(true);
    });
    return () => {
      callOff();
      setShown(false);
    };
  }, [expired]);

  // They may have signed in in another window meanwhile. Not while this one is at it, as the
  // answer could bring the older cookie back.
  const look = useRef<() => void>(undefined);
  useEffect(() => {
    look.current = () => {
      if (expired === undefined || busy || document.visibilityState === "hidden") return;
      api.get<Me>("/me").then(comeBack, () => undefined);
    };
  });
  useEffect(() => {
    const onReturn = () => look.current?.();
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, []);

  if (!shown || expired !== "ask") return null;
  const later = () => {
    askToSignIn(false);
  };
  return (
    <Dialog calm title="Sign in to go on" onClose={later}>
      <p>
        You were signed out. This page stays as it is, and what is not saved yet is saved as soon as
        you are back.
      </p>
      {!passkeysWork() && (
        <Notice tone="attention">
          <p>This browser cannot use passkeys. Update it, or use your recovery code.</p>
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>{messageFor(error)}</p>
        </Notice>
      )}
      <a className="link link-tall" href="/recover" target="_blank" rel="noreferrer">
        Use my recovery code in a new tab
      </a>
      <div className="actions">
        <Button onClick={later}>Not now</Button>
        {passkeysWork() && (
          <Button kind="main" busy={busy} onClick={signIn}>
            Sign in
          </Button>
        )}
      </div>
    </Dialog>
  );
}
