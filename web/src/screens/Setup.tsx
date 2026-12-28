import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useAction } from "../action";
import { api } from "../api";
import { messageFor, messages } from "../messages";
import {
  nextPasskeyName,
  passkeyMeaning,
  passkeysWork,
  promptForNewPasskey,
  validPasskeyName,
  type Ceremony,
} from "../passkeys";
import { useSession, type Me } from "../session";
import { forgetSetupToken, takeSetupToken } from "../setupToken";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOnce } from "../useOnce";

type SetupCeremony = Ceremony & { display_name: string };

/** Where a setup link leads: makes the first passkey, or a new one after losing the others. */
export function Setup() {
  const [token, setToken] = useState(takeSetupToken);
  useEffect(() => {
    // Another link pasted into this same tab changes only the fragment, and reloads nothing.
    const take = () => {
      setToken(takeSetupToken());
    };
    window.addEventListener("hashchange", take);
    return () => {
      window.removeEventListener("hashchange", take);
    };
  }, []);

  if (!passkeysWork())
    return (
      <Layout sheet>
        <Title>This browser cannot use passkeys</Title>
        <p>{passkeyMeaning}</p>
        <p>
          Update this browser, or open your setup link in a recent version of Chrome, Edge, Firefox,
          or Safari. The link still works.
        </p>
      </Layout>
    );
  if (token === null)
    return (
      <Layout sheet>
        <Title>Open your setup link again</Title>
        <p>
          For your safety, this page forgets the link when it is closed or reloaded. Open the link
          you were given once more. It works for one hour, until you have finished.
        </p>
        <AlreadyDone />
      </Layout>
    );
  return <SetupWith key={token} token={token} />;
}

function AlreadyDone() {
  return (
    <p>
      Already set up?{" "}
      <Link className="link link-tall" to="/">
        Go to the sign-in page
      </Link>
    </p>
  );
}

function SetupWith({ token }: { token: string }) {
  const { signedIn } = useSession();
  const navigate = useNavigate();
  const [person, setPerson] = useState<string | null>(null);
  const [label, setLabel] = useState(() => nextPasskeyName([]));
  const [badLabel, setBadLabel] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const checking = useAction();
  const creating = useAction();

  // Says at once if the link is no good, rather than after the person has filled in the form.
  const check = () =>
    checking.run(async () => {
      setPerson((await api.post<SetupCeremony>("/setup/options", { token })).display_name);
    });
  useOnce(check);

  const create = () => {
    if (!validPasskeyName(label)) {
      setBadLabel(true);
      field.current?.focus();
      return;
    }
    void creating.run(async () => {
      // Asked for again, because the first ones last only five minutes.
      const ceremony = await api.post<SetupCeremony>("/setup/options", { token });
      const credential = await promptForNewPasskey(ceremony.options);
      if (credential === null) return;
      const { challenge_id } = ceremony;
      const body = { token, challenge_id, credential, label: label.trim() };
      const me = await api.post<Me>("/setup/verify", body);
      forgetSetupToken();
      void navigate("/", { replace: true });
      signedIn(me, "setup");
    });
  };

  const error = checking.error ?? creating.error;
  if (error === "bad_setup_link" || error === "account_disabled")
    return (
      <Layout sheet>
        <Title>
          {error === "bad_setup_link" ? "This setup link no longer works" : "Setup is not possible"}
        </Title>
        <p>
          {error === "bad_setup_link"
            ? "A setup link works once, and for one hour. Ask the person who runs the server for a new one."
            : messages.account_disabled}
        </p>
        <AlreadyDone />
      </Layout>
    );
  if (person === null)
    return (
      <Layout sheet>
        {/* A new heading each time, to hold the focus when the button comes or goes. */}
        <Title key={checking.error === null ? "checking" : "failed"}>Set up the book</Title>
        {checking.error === null ? (
          <p className="loading" role="status">
            Checking your link
          </p>
        ) : (
          <>
            <p role="alert">{messageFor(checking.error)}</p>
            <div className="actions">
              <Button kind="main" onClick={() => void check()}>
                Try again
              </Button>
            </div>
          </>
        )}
      </Layout>
    );
  return (
    <Layout sheet>
      <Title>{`Welcome, ${person}`}</Title>
      <p>First, create a passkey on this device. {passkeyMeaning}</p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <Field
          ref={field}
          label="Name for this passkey"
          hint="So you can tell your devices apart later."
          error={badLabel ? messages.invalid_label : null}
          value={label}
          onChange={(value) => {
            setLabel(value);
            setBadLabel(false);
          }}
          autoComplete="off"
        />
        <div className="actions">
          <Button kind="main" type="submit" busy={creating.busy}>
            Create passkey
          </Button>
        </div>
        {creating.error !== null && (
          <Notice tone="error">
            <p>{messageFor(creating.error)}</p>
            {creating.error === "passkey_exists" && (
              <Link className="link link-tall" to="/">
                Go to the sign-in page
              </Link>
            )}
          </Notice>
        )}
      </form>
    </Layout>
  );
}
