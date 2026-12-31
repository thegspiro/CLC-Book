import { useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import { useAction } from "../action";
import { api } from "../api";
import { useSendingFiles } from "../attached/AttachedProvider";
import { useBackups } from "../backups";
import { messageFor } from "../messages";
import { useSendingPhotos } from "../photos/PhotosProvider";
import { useMe, useSession } from "../session";
import { useLeaving } from "../useLeaving";
import { useMedia } from "../useMedia";
import { CalledOff, type Writing } from "../writing/CalledOff";
import { may } from "../writing/places";
import { forgetTaken } from "../writing/taken";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { Menu } from "./Menu";
import { Notice } from "./Notice";
import { NotSaved, onlyInWindow } from "./NotSaved";
import { useKeyboard } from "./useKeyboard";

interface Props {
  /** The links to the parts of the app, once signed in and set up. */
  menu?: boolean;
  /** Who is signed in, and the way out. */
  account?: boolean;
  /** Called by "Sign out" with what it would do, on a screen that has to ask first. */
  askBeforeSignOut?: (signOut: () => void) => void;
  /** Before the account: whether the work is saved. */
  state?: ReactNode;
  /** All that is in the bar, on a screen that needs the room for something else. */
  bar?: ReactNode;
  /** Puts the content on a sheet of its own, for the screens on the way in. */
  sheet?: boolean;
  /** The chapter on this screen, for what was typed on the way to one. */
  writing?: Writing;
  children?: ReactNode;
}

/** The bar and the page below it, the same on every screen. */
export function Layout(props: Props) {
  const { menu = false, account = false, sheet = false, askBeforeSignOut, children } = props;
  const { state, bar, writing } = props;
  useKeyboard();
  return (
    <div className="app">
      <header className="bar">
        {bar ?? (
          <>
            <span className="brand">CLC Book</span>
            {menu && <Areas />}
            {state}
            {account && <Account ask={askBeforeSignOut} besideMenu={menu} />}
          </>
        )}
      </header>
      <BackupWarning />
      {menu && <CalledOff writing={writing} />}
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

/** A phone, or a narrow window, has no room for everything beside the links. What is left out is in the account menu. */
const ROOMY = "(width >= 48rem)";

function Areas() {
  const { pathname } = useLocation();
  const { role } = useMe();
  const isRoomy = useMedia(ROOMY);
  // The outline belongs to writing, but the link leads from it to the page.
  const writes = /^\/write(\/|$)/.test(pathname) ? "page" : pathname === "/outline" && "true";
  return (
    <nav aria-label="Main" className="menu">
      <Link to="/write" aria-current={writes || undefined}>
        Write
      </Link>
      <NavLink to="/sources">Sources</NavLink>
      {may(role, "work in a chapter") && (
        <>
          <NavLink to="/people">
            {/* A phone has no room to show all of it, but it is still read aloud. */}
            <span>
              People<span className="menu-rest"> and places</span>
            </span>
          </NavLink>
          <NavLink to="/photos">Photos</NavLink>
          <NavLink to="/export">Export</NavLink>
        </>
      )}
      {role === "admin" && isRoomy && <NavLink to="/sharing">Sharing</NavLink>}
      {isRoomy && <NavLink to="/settings">Settings</NavLink>}
    </nav>
  );
}

/** Stays until the backups work again. There is no way to put it aside. */
function BackupWarning() {
  const backups = useBackups();
  if (backups === null) return null;
  const { status, error } = backups;
  let words: string;
  if (status?.needs_attention) {
    words = {
      ok: "",
      failed: "The last backup failed.",
      late: "The last backup is more than a day old.",
      never: "No backup has been made yet.",
    }[status.state];
  } else if (error !== null && error !== "offline") {
    words = "The backups could not be checked.";
  } else {
    return null; // with no connection, nothing else works either, and says so
  }
  return (
    <section className="warning" aria-label="Backups need attention">
      <Icon name="attention" />
      <p>
        {words} <Link to="/settings/backups">See what to do</Link>
      </p>
    </section>
  );
}

export function useSignOut() {
  const { signedOut } = useSession();
  const { user_key } = useMe();
  const { busy, error, run } = useAction();
  const navigate = useNavigate();
  const signOut = () =>
    void run(async () => {
      await api.post("/auth/sign-out");
      forgetTaken(user_key);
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

function Account(props: { ask: Props["askBeforeSignOut"]; besideMenu: boolean }) {
  const { ask, besideMenu } = props;
  // A phone has no room for both beside the links, and a second line would take it from the page.
  const isFolded = !useMedia(ROOMY) && besideMenu;
  const { display_name, role } = useMe();
  const toSharing = useRef<HTMLAnchorElement>(null);
  const { busy, error, signOut } = useSignOut();
  const { isAtRisk } = useSession();
  const { askAboutForms, question } = useLeaving();
  const [asks, setAsks] = useState(false);
  const isSending = useSendingFiles();
  const navigate = useNavigate();
  const isSendingPhotos = useSendingPhotos();
  const [asksForFiles, setAsksForFiles] = useState(false);
  const askAndSignOut = () => {
    if (isSending() || isSendingPhotos()) setAsksForFiles(true);
    else askForWords();
  };
  const askForWords = () => {
    askAboutForms(() => {
      if (ask !== undefined) ask(signOut);
      else if (isAtRisk()) setAsks(true);
      else signOut();
    });
  };
  return (
    <>
      <div className="account">
        {isFolded ? (
          <Menu
            label="Account"
            className="account-button"
            off={busy}
            items={() => [
              role === "admin"
                ? [
                    {
                      label: "Sharing",
                      // Through the link, as a page with something unsaved asks before a link is followed.
                      onSelect: () => toSharing.current?.click(),
                    },
                  ]
                : [],
              [
                {
                  label: "Settings",
                  onSelect: () => void navigate("/settings"),
                },
              ],
              [
                {
                  label: "Sign out",
                  about: `Signed in as ${display_name}`,
                  onSelect: askAndSignOut,
                },
              ],
            ]}
          >
            <Icon name="person" />
          </Menu>
        ) : (
          <>
            <span className="account-name">{display_name}</span>
            <Button busy={busy} onClick={askAndSignOut}>
              Sign out
            </Button>
          </>
        )}
      </div>
      {isFolded && role === "admin" && (
        <Link ref={toSharing} to="/sharing" hidden>
          Sharing
        </Link>
      )}
      {error !== null && <SignOutFailed code={error} />}
      {asksForFiles && (
        <NotSaved
          title="Files are still being sent"
          words="They are only in this window. If you sign out now, they do not arrive, and you have to send them again."
          go="Sign out"
          onGo={askForWords}
          onClose={() => {
            setAsksForFiles(false);
          }}
        />
      )}
      {question}
      {asks && (
        <NotSaved
          words={onlyInWindow}
          go="Sign out"
          onGo={signOut}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
    </>
  );
}
