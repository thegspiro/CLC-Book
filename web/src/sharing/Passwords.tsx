import { useId, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { counted } from "../writing/words";
import { Copy } from "./Copy";
import { NewPassword } from "./NewPassword";
import type { GuestPassword } from "./types";
import { addressFor, day, usedWords } from "./words";

/** The guest passwords: how much each is used, and the way to cancel it. */
export function Passwords(props: {
  passwords: readonly GuestPassword[];
  busy: boolean;
  /** Fetches the list with the new one. */
  added: () => void;
  cancel: (password: GuestPassword) => Promise<unknown>;
}) {
  const { passwords, busy, added, cancel } = props;
  const [asking, setAsking] = useState<GuestPassword | null>(null);
  const [isOpen, setOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const working = passwords.filter(({ canceled_at }) => canceled_at === null);
  const canceled = passwords.filter(({ canceled_at }) => canceled_at !== null);
  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1}>
        Guest passwords
      </h2>
      <p>
        Each password opens everything that is set to Guests. If one gets into the wrong hands,
        cancel it, and the others go on.
      </p>
      <div className="share-address">
        <p>
          Guests type it at <span className="copy-by-hand">{addressFor()}</span>, or on the page of
          any part that is for guests.
        </p>
        <Copy quiet text={addressFor()}>
          Copy this address
        </Copy>
      </div>
      {working.length > 0 && (
        <ul className="passkeys">
          {working.map((one) => (
            <li key={one.id}>
              <div>
                <strong>{one.label}</strong>
                <span className="quiet">
                  Made {day(one.created_at)}. {usedWords(one)}
                </span>
              </div>
              <Button
                aria-label={`Cancel ${one.label}`}
                busy={busy}
                onClick={() => {
                  setAsking(one);
                }}
              >
                Cancel
              </Button>
            </li>
          ))}
        </ul>
      )}
      <NewPassword added={added} />
      {canceled.length > 0 && (
        <div>
          <button
            type="button"
            className="below-open"
            aria-expanded={isOpen}
            aria-controls={isOpen ? `${id}-canceled` : undefined}
            onClick={() => {
              setOpen(!isOpen);
            }}
          >
            <Icon name={isOpen ? "down" : "right"} />
            {counted(canceled.length, "canceled password")}
          </button>
          {isOpen && (
            <ul id={`${id}-canceled`} className="passkeys">
              {canceled.map((one) => (
                <li key={one.id}>
                  <div>
                    <strong>{one.label}</strong>
                    <span className="quiet">
                      {one.canceled_at !== null && `Canceled ${day(one.canceled_at)}. `}
                      {usedWords(one)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {asking !== null && (
        <Dialog
          title={`Cancel “${asking.label}”?`}
          onClose={() => {
            setAsking(null);
          }}
        >
          <p>
            It closes at once for everybody who uses it, and they need another password to read on.
            It cannot be brought back. Your other passwords go on.
          </p>
          <div className="actions">
            <Button
              data-focus=""
              onClick={() => {
                setAsking(null);
              }}
            >
              Keep it
            </Button>
            <Button
              kind="main"
              onClick={() => {
                setAsking(null);
                // The button that had the focus goes away.
                void cancel(asking).then(() => heading.current?.focus());
              }}
            >
              Cancel the password
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
