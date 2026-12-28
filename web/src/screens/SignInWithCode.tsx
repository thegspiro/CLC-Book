import { useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useAction } from "../action";
import { api } from "../api";
import { messageFor } from "../messages";
import { safePath } from "../safePath";
import { useSession, type Me } from "../session";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";

export function SignInWithCode() {
  const { signedIn } = useSession();
  const { busy, error, run } = useAction();
  const navigate = useNavigate();
  const state = useLocation().state as { from?: unknown } | null;
  const from = safePath(state?.from);
  const [code, setCode] = useState("");
  const [empty, setEmpty] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  const signIn = () => {
    if (code.trim() === "") {
      setEmpty(true);
      field.current?.focus();
      return;
    }
    void run(async () => {
      const me = await api.post<Me>("/auth/recover", { code });
      void navigate(from, { replace: true });
      signedIn(me, "recovery");
    });
  };
  const wrong = error === "bad_recovery_code";

  return (
    <Layout sheet>
      <Title>Use your recovery code</Title>
      <p>
        This is the code you printed when you set up the book. It works once, and you will get a new
        one to print.
      </p>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          signIn();
        }}
      >
        <Field
          ref={field}
          label="Recovery code"
          hint="Capital letters and dashes do not matter."
          error={
            empty ? "Type your recovery code, then sign in." : wrong ? messageFor(error) : null
          }
          value={code}
          onChange={(value) => {
            setCode(value);
            setEmpty(false);
          }}
          maxLength={100}
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
        />
        <div className="actions">
          <Button kind="main" type="submit" busy={busy}>
            Sign in
          </Button>
        </div>
        {error !== null && !wrong && (
          <Notice tone="error">
            <p>{messageFor(error)}</p>
          </Notice>
        )}
      </form>
      <p className="other-way">
        <Link className="link" to={from}>
          Use a passkey instead
        </Link>
      </p>
    </Layout>
  );
}
