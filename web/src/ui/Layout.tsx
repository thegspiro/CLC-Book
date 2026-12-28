import type { ReactNode } from "react";
import { NavLink, useNavigate } from "react-router";
import { useAction } from "../action";
import { api } from "../api";
import { messageFor } from "../messages";
import { useMe, useSession } from "../session";
import { Button } from "./Button";
import { Notice } from "./Notice";

interface Props {
  /** The links to the parts of the app, once signed in and set up. */
  menu?: boolean;
  /** Who is signed in, and the way out. */
  account?: boolean;
  /** Called by "Sign out" instead of signing out, on a screen that has to ask first. */
  askBeforeSignOut?: () => void;
  /** Puts the content on a sheet of its own, for the screens on the way in. */
  sheet?: boolean;
  children?: ReactNode;
}

/** The bar and the page below it, the same on every screen. */
export function Layout(props: Props) {
  const { menu = false, account = false, sheet = false, askBeforeSignOut, children } = props;
  return (
    <div className="app">
      <header className="bar">
        <span className="brand">CLC Book</span>
        {menu && (
          <nav aria-label="Main" className="menu">
            <NavLink to="/" end>
              Home
            </NavLink>
            <NavLink to="/settings">Settings</NavLink>
          </nav>
        )}
        {account && <Account ask={askBeforeSignOut} />}
      </header>
      {sheet ? (
        <main className="desk">
          <div className="sheet">{children}</div>
        </main>
      ) : (
        <main className="page">{children}</main>
      )}
    </div>
  );
}

export function useSignOut() {
  const { signedOut } = useSession();
  const { busy, error, run } = useAction();
  const navigate = useNavigate();
  const signOut = () =>
    void run(async () => {
      await api.post("/auth/sign-out");
      // So that the next person to sign in here starts at the front.
      void navigate("/");
      signedOut(false);
    });
  return { busy, error, signOut };
}

export function SignOutFailed({ code }: { code: string }) {
  return (
    <Notice tone="error">
      <p>You may still be signed in. {messageFor(code)}</p>
    </Notice>
  );
}

function Account({ ask }: { ask: (() => void) | undefined }) {
  const { display_name } = useMe();
  const { busy, error, signOut } = useSignOut();
  return (
    <>
      <div className="account">
        <span className="account-name">{display_name}</span>
        <Button busy={busy} onClick={ask ?? signOut}>
          Sign out
        </Button>
      </div>
      {error !== null && <SignOutFailed code={error} />}
    </>
  );
}
