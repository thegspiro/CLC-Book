import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../api";
import { whenCalm } from "../calm";
import { messageFor } from "../messages";
import { passkeysWork } from "../passkeys";
import { useMe, useSession, type Me } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useSignIn } from "../useSignIn";
import { useDesks } from "../writing/useDesks";

/**
 * Takes in whoever signs in over an open page. If it is someone else, the page is left, but not
 * before everything of the first person is kept, or before that is said.
 */
export function useComeBack(keep: () => Promise<boolean>): (me: Me) => void {
  const { signedIn, visited } = useSession();
  const { user_key } = useMe();
  const navigate = useNavigate();
  return (me) => {
    if (me.user_key === user_key) {
      signedIn(me, "passkey");
      return;
    }
    // It reads the text first, and then waits, which can take seconds. The page is hidden by then.
    const keeping = keep();
    const isStillThem = visited(me, false);
    void keeping.then((isKept) => {
      if (!isStillThem()) return;
      if (!isKept) {
        visited(me, true);
        return;
      }
      void navigate("/", { replace: true });
      signedIn(me, "passkey");
    });
  };
}

/** Over a page whose session has ended, and which stays as it is behind this. */
export function SignInAgain() {
  const { state, askToSignIn, needsSave } = useSession();
  const desks = useDesks();
  const comeBack = useComeBack(desks.keep);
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
        {needsSave()
          ? `You were signed out. What you changed on this page is still here, but it is not saved. To save it, press Save when you are back.${desks.isAtRisk() ? " What you wrote in a chapter is then saved by itself." : ""}`
          : "You were signed out. This page stays as it is, and whatever was being saved goes on as soon as you are back."}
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

/**
 * In place of the page, when someone else has signed in while its owner's last words are in this
 * window and nowhere else, or while that is not known yet. It shows nothing of them.
 */
export function WordsOfSomeoneElse(props: { visitor: Me; isAtRisk: boolean }) {
  const { visitor, isAtRisk } = props;
  const { signedIn } = useSession();
  const { display_name } = useMe();
  const comeBack = useComeBack(useDesks().keep);
  const { busy, error, signIn } = useSignIn(comeBack);
  const navigate = useNavigate();
  if (!isAtRisk)
    return (
      <Layout>
        <p className="loading" role="status">
          Opening the book
        </p>
      </Layout>
    );
  return (
    <Layout sheet>
      <Title>{`${display_name} has words here that are not saved`}</Title>
      <p>
        {`You are signed in as ${visitor.display_name}. This browser could not keep the last words that ${display_name} wrote, so they are only in this window, for as long as it is open. They are saved when ${display_name} signs in here again.`}
      </p>
      {error !== null && (
        <Notice tone="error">
          <p>{messageFor(error)}</p>
        </Notice>
      )}
      <div className="actions">
        <Button kind="main" busy={busy} onClick={signIn}>
          {`Sign in as ${display_name}`}
        </Button>
        <Button
          onClick={() => {
            void navigate("/", { replace: true });
            signedIn(visitor, "passkey");
          }}
        >
          {`Go on as ${visitor.display_name}`}
        </Button>
      </div>
    </Layout>
  );
}
