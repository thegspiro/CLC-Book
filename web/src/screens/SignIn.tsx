import { Link, useLocation } from "react-router";
import { useAction } from "../action";
import { api } from "../api";
import { messageFor, messages } from "../messages";
import { passkeysWork, promptForPasskey, type Ceremony } from "../passkeys";
import { useSession, type Me } from "../session";
import { Button } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";

/** Shown in place of any page while signed out, so signing in needs no address to return to. */
export function SignIn({ expired }: { expired: boolean }) {
  const { signedIn } = useSession();
  const { busy, error, run } = useAction();
  const { pathname, search } = useLocation();

  const signIn = () =>
    run(async () => {
      const { challenge_id, options } = await api.post<Ceremony>("/auth/options");
      const credential = await promptForPasskey(options);
      if (credential === null) return;
      signedIn(await api.post<Me>("/auth/verify", { challenge_id, credential }), "passkey");
    });

  return (
    <Layout sheet>
      <Title>Sign in</Title>
      {expired && (
        <Notice tone="info">
          <p>{messages.not_signed_in}</p>
        </Notice>
      )}
      {passkeysWork() ? (
        <>
          <p>Your device will ask for your fingerprint, face, or screen lock.</p>
          <div className="actions">
            <Button kind="main" busy={busy} onClick={() => void signIn()}>
              Sign in
            </Button>
          </div>
        </>
      ) : (
        <Notice tone="attention">
          <p>
            This browser cannot use passkeys. Update it, or open the book in a recent version of
            Chrome, Edge, Firefox, or Safari.
          </p>
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>{messageFor(error)}</p>
        </Notice>
      )}
      <p className="other-way">
        <Link className="link" to="/recover" state={{ from: pathname + search }}>
          Use my recovery code
        </Link>
      </p>
    </Layout>
  );
}
