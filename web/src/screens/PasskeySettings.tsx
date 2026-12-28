import { useEffect, useId, useRef, useState } from "react";
import { useAction } from "../action";
import { api, ApiError } from "../api";
import { messageFor, messages } from "../messages";
import {
  nextPasskeyName,
  passkeyMeaning,
  passkeysWork,
  promptForNewPasskey,
  validPasskeyName,
  type Ceremony,
} from "../passkeys";
import { useMe, useSession } from "../session";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOnce } from "../useOnce";

interface Passkey {
  id: number;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

const day = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format(new Date(time));

export function PasskeySettings() {
  const { update } = useSession();
  const { passkey_count } = useMe();
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null);
  const [asking, setAsking] = useState<Passkey | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const loading = useAction();
  const removing = useAction();

  // The list as it is now, for work that began when it was different. Null if it is not known.
  const current = useRef<Passkey[] | null>(null);

  const show = (list: Passkey[]) => {
    current.current = list;
    setPasskeys(list);
    update({ passkey_count: list.length });
  };
  // Whether the list is being fetched, and how often passkeys have been added.
  const fetching = useRef(false);
  const additions = useRef(0);
  const load = async () => {
    fetching.current = true;
    try {
      let list: Passkey[];
      let asked: number;
      do {
        asked = additions.current;
        list = await api.get<Passkey[]>("/passkeys");
      } while (asked !== additions.current);
      show(list);
    } finally {
      fetching.current = false;
    }
  };
  useOnce(() => loading.run(load));

  const remove = (passkey: Passkey) =>
    removing.run(async () => {
      setRemoved(null);
      try {
        await api.delete(`/passkeys/${passkey.id}`);
      } catch (error) {
        const code = error instanceof ApiError ? error.code : "";
        if (code === "last_passkey") await load(); // others went meanwhile, in another window
        if (code !== "not_found") throw error;
      }
      show((current.current ?? []).filter((p) => p.id !== passkey.id));
      setRemoved(`${passkey.label} was removed.`);
      listHeading.current?.focus(); // the button that had it is gone
    });

  return (
    <>
      <Title>Passkeys</Title>
      <p>{passkeyMeaning} Keep one on each device you use for the book.</p>
      <section>
        <h2 ref={listHeading} tabIndex={-1}>
          Your passkeys
        </h2>
        {loading.error !== null ? (
          <>
            <Notice tone="error">
              <p>{messageFor(loading.error)}</p>
            </Notice>
            <Button
              onClick={() => {
                listHeading.current?.focus(); // this button goes away meanwhile
                void loading.run(load);
              }}
            >
              Try again
            </Button>
          </>
        ) : (
          <ul className="passkeys" aria-busy={passkeys === null}>
            {passkeys === null
              ? // As many empty rows as there will be, so that nothing moves.
                Array.from({ length: passkey_count }, (_, index) => (
                  <li key={index} aria-hidden="true" />
                ))
              : passkeys.map((passkey) => (
                  <li key={passkey.id}>
                    <div>
                      <strong>{passkey.label}</strong>
                      <span className="quiet">
                        Added {day(passkey.created_at)}.{" "}
                        {passkey.last_used_at === null
                          ? "Not used since."
                          : `Last used ${day(passkey.last_used_at)}.`}
                      </span>
                    </div>
                    {passkeys.length > 1 && (
                      <Button
                        aria-label={`Remove ${passkey.label}`}
                        onClick={() => {
                          setAsking(passkey);
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </li>
                ))}
          </ul>
        )}
        {(passkeys?.length ?? passkey_count) === 1 && (
          <p className="quiet">{messages.last_passkey}</p>
        )}
        {removing.error !== null && (
          <Notice tone="error">
            <p>{messageFor(removing.error)}</p>
          </Notice>
        )}
        <div role="status">
          {removed !== null && (
            <Notice tone="done">
              <p>{removed}</p>
            </Notice>
          )}
        </div>
      </section>
      <Add
        taken={passkeys}
        waiting={passkeys === null && loading.error === null}
        onAdded={(passkey) => {
          setRemoved(null);
          if (current.current !== null) show([...current.current, passkey]);
          // A list still on its way may have been read before this passkey was saved.
          additions.current += 1;
          if (current.current === null && !fetching.current) void loading.run(load);
        }}
      />
      {asking !== null && (
        <AskToRemove
          passkey={asking}
          onClose={(sure) => {
            setAsking(null);
            if (sure) void remove(asking);
          }}
        />
      )}
    </>
  );
}

function Add(props: {
  taken: Passkey[] | null;
  waiting: boolean;
  onAdded: (passkey: Passkey) => void;
}) {
  const { taken, waiting, onAdded } = props;
  const suggested = nextPasskeyName((taken ?? []).map((p) => p.label));
  const [typed, setTyped] = useState<string | null>(null); // null until the person changes it
  const [badLabel, setBadLabel] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();
  const label = typed ?? suggested;

  const add = () => {
    if (!validPasskeyName(label)) {
      setBadLabel(true);
      field.current?.focus();
      return;
    }
    void run(async () => {
      setAdded(null);
      const { challenge_id, options } = await api.post<Ceremony>("/passkeys/options");
      const credential = await promptForNewPasskey(options);
      if (credential === null) return;
      const body = { challenge_id, credential, label: label.trim() };
      const passkey = await api.post<Passkey>("/passkeys/verify", body);
      onAdded(passkey);
      setTyped(null);
      setAdded(`${passkey.label} was added.`);
    });
  };

  return (
    <section>
      <h2>Add another</h2>
      {passkeysWork() ? (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <p>
            Save one on this device, or on a phone or tablet: your browser can show a code to scan
            with it.
          </p>
          <Field
            ref={field}
            label="Name for the new passkey"
            hint="Name it after the device you save it on."
            error={badLabel ? messages.invalid_label : null}
            value={label}
            onChange={(value) => {
              setTyped(value);
              setBadLabel(false);
            }}
            autoComplete="off"
          />
          <div className="actions">
            <Button kind="main" type="submit" busy={busy || waiting}>
              Add a passkey
            </Button>
          </div>
          {error !== null && (
            <Notice tone="error">
              <p>{messageFor(error)}</p>
            </Notice>
          )}
          <div role="status">
            {added !== null && (
              <Notice tone="done">
                <p>{added}</p>
              </Notice>
            )}
          </div>
        </form>
      ) : (
        <p>This browser cannot use passkeys. Open the book in another browser to add one.</p>
      )}
    </section>
  );
}

function AskToRemove(props: { passkey: Passkey; onClose: (sure: boolean) => void }) {
  const { passkey, onClose } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close(); // gives the focus back to the button that opened it
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onClose(false);
      }}
    >
      <h2 id={id}>Remove “{passkey.label}”?</h2>
      <p>
        That passkey will stop working for good. This also signs you out in every other browser.
        Your recovery code keeps working.
      </p>
      <div className="actions">
        <Button
          onClick={() => {
            onClose(false);
          }}
        >
          Keep it
        </Button>
        <Button
          kind="main"
          onClick={() => {
            onClose(true);
          }}
        >
          Remove passkey
        </Button>
      </div>
    </dialog>
  );
}
