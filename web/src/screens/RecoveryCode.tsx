import { useRef, useState } from "react";
import { useAction } from "../action";
import { apiFor } from "../api";
import { messageFor } from "../messages";
import { useMe, useSession } from "../session";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Layout, SignOutFailed, useSignOut } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOnce } from "../useOnce";

/** What has become of a code printed earlier. Unsure: an answer was lost, so nobody knows. */
type Older = "works" | "unsure" | "dead";

const olderCode: Record<Older, string> = {
  works: "Any older recovery code stops working once the new one is made.",
  unsure: "Any older recovery code may no longer work.",
  dead: "Any older recovery code no longer works.",
};

/**
 * Makes a new code when it opens, and lets the person go on once they say it is saved.
 * `wanted` means they asked for it in Settings, and their earlier code works until this one is
 * made, so they may still go back.
 */
export function RecoveryCode({ wanted }: { wanted: boolean }) {
  const { load, update } = useSession();
  const own = apiFor(useMe().user_key);
  // Only ever in memory: the server keeps no copy that could be shown again.
  const [code, setCode] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [askToTick, setAskToTick] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const making = useAction();
  const confirming = useAction();
  const [older, setOlder] = useState<Older>("works");
  const [leaving, setLeaving] = useState(false);
  const askToLeave = () => {
    setLeaving(true);
  };
  const replaced = confirming.error === "bad_recovery_code";

  const make = () =>
    making.run(async () => {
      setCode(null);
      try {
        setCode((await own.post<{ code: string }>("/recovery-code")).code);
      } catch (error) {
        setOlder((now) => (now === "dead" ? now : "unsure"));
        throw error;
      }
      setOlder("dead");
      setSaved(false);
    });
  useOnce(make);

  const goOn = () => {
    if (code === null) return;
    if (!saved) {
      setAskToTick(true);
      box.current?.focus();
      return;
    }
    void confirming.run(async () => {
      await own.post("/recovery-code/confirm", { code });
      update({ needs_recovery_code: false });
    });
  };

  if (leaving)
    return (
      <SignOutQuestion
        older={older}
        onStay={() => {
          setLeaving(false);
        }}
      />
    );

  if (making.error !== null || replaced)
    return (
      <Layout account sheet askBeforeSignOut={askToLeave}>
        <Title>Print your recovery code</Title>
        <Notice tone="error">
          <p>
            {making.error !== null
              ? messageFor(making.error)
              : "That code no longer works, because a newer one was made in another tab or window. Make a new code here, and throw the other one away."}
          </p>
        </Notice>
        <div className="actions">
          <Button
            kind="main"
            busy={making.busy}
            onClick={() => {
              confirming.clear();
              void make();
            }}
          >
            {replaced ? "Make a new code" : "Try again"}
          </Button>
          {/* Asks the server, for the new code may have been made after all. */}
          {wanted && !replaced && <Button onClick={() => void load()}>Back to settings</Button>}
        </div>
      </Layout>
    );

  return (
    <>
      <Layout account sheet askBeforeSignOut={askToLeave}>
        <Title>Print your recovery code</Title>
        <p>
          If you ever lose your device, this code lets you sign in. Print it and keep it somewhere
          safe, such as with your important papers.
        </p>
        <div className="code-box">
          {code === null ? (
            <p className="code-waiting" aria-hidden="true">
              <Groups code="00000-00000-00000-00000-000000" />
            </p>
          ) : (
            <p className="code">
              <Groups code={code} />
            </p>
          )}
          <p role="status" className={code === null ? "code-status" : "sr-only"}>
            {code === null ? "Making your code" : "Your code is ready"}
          </p>
        </div>
        <div className="code-tools">
          <Button
            busy={code === null}
            onClick={() => {
              window.print();
            }}
          >
            Print
          </Button>
          <Copy code={code} />
        </div>
        <p>If you printed a recovery code before, throw it away. Only this one works.</p>
        <label className="tick">
          <input
            ref={box}
            type="checkbox"
            checked={saved}
            disabled={code === null}
            aria-describedby="tick-help"
            aria-invalid={askToTick || undefined}
            onChange={(event) => {
              setSaved(event.target.checked);
              setAskToTick(false);
            }}
          />
          I have saved or printed this code
        </label>
        <p id="tick-help" className="field-error tick-help">
          {askToTick && <span role="alert">First save the code, then tick the box.</span>}
        </p>
        <div className="actions">
          <Button kind="main" busy={confirming.busy || code === null} onClick={goOn}>
            Continue
          </Button>
        </div>
        {confirming.error !== null && (
          <Notice tone="error">
            <p>{messageFor(confirming.error)}</p>
          </Notice>
        )}
      </Layout>
      {code !== null && (
        <div className="print-sheet">
          <p className="print-code">{code}</p>
          <p>{window.location.origin}</p>
          <p>
            To sign in without your device, open this address, choose “Use my recovery code”, and
            type the code above. It works once, and you will then get a new one to print.
          </p>
        </div>
      )}
    </>
  );
}

/** Signing out with a code unconfirmed can lock the person out, so it is asked about first. */
function SignOutQuestion({ older, onStay }: { older: Older; onStay: () => void }) {
  const { busy, error, signOut } = useSignOut();
  return (
    <Layout sheet>
      <Title>Sign out now?</Title>
      <p>{olderCode[older]}</p>
      <p>
        Without a saved recovery code or a passkey that works, you will need a new setup link to get
        back in.
      </p>
      <div className="actions">
        <Button kind="main" onClick={onStay}>
          Stay
        </Button>
        <Button busy={busy} onClick={signOut}>
          Sign out anyway
        </Button>
      </div>
      {error !== null && <SignOutFailed code={error} />}
    </Layout>
  );
}

/** Breaks between lines only after a dash. The text stays exactly the code. */
function Groups({ code }: { code: string }) {
  return code.split(/(?<=-)/).map((group, index) => <span key={index}>{group}</span>);
}

function Copy({ code }: { code: string | null }) {
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    if (code === null) return;
    try {
      await navigator.clipboard.writeText(code);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  };
  return (
    <>
      <Button busy={code === null} onClick={() => void copy()}>
        Copy
      </Button>
      <span className="copy-result" role="status">
        {result === "copied" && (
          <>
            <Icon name="check" />
            <span>Copied.</span>
          </>
        )}
        {result === "failed" && "It could not be copied. Print it instead."}
      </span>
    </>
  );
}
