/** The same for many photos at once. A field that is left empty changes nothing. */

import { useId, useMemo, useRef, useState } from "react";
import { useAction } from "../action";
import { photoMessage } from "../messages";
import { DateField } from "../sources/DateField";
import { useSubjects } from "../subjects/SubjectsProvider";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { NotSaved } from "../ui/NotSaved";
import { newId } from "../writing/ids";
import { counted } from "../writing/words";
import { contentOf, emptyForm, labels, problemsOf, type Form } from "./form";
import { PeoplePick, PlacePick, useNames } from "./Picks";
import { usePhotos } from "./PhotosProvider";
import type { Fill, Short } from "./types";

type FieldOfMany = "taken" | "place_id" | "credit" | "permission";
const has: Record<FieldOfMany, (photo: Short) => boolean> = {
  taken: ({ dated }) => dated,
  place_id: ({ place_id }) => place_id !== null,
  credit: ({ credit }) => credit !== "",
  permission: ({ permitted }) => permitted,
};

/** What is refused for all of them because of one. */
const meanwhile: Record<string, string> = {
  photo_changed:
    "Some of these were changed in another place meanwhile, so nothing was saved. What you typed is still here: look at what they have now, and save again.",
  photo_removed:
    "Some of these were removed meanwhile, so nothing was saved. They are left out now, and you can save again.",
};

export function ManyForm(props: { photos: Short[]; onClose: () => void; onDone: () => void }) {
  const { photos, onClose, onDone } = props;
  const { fill, tell } = usePhotos(false);
  const { busy, error, run } = useAction();
  const nameOf = useNames();
  const id = useId();
  useSubjects(); // for the names
  const [form, setForm] = useState<Form>(emptyForm);
  /** Those to take out of all of them. */
  const [out, setOut] = useState<readonly number[]>([]);
  const [tried, setTried] = useState(false);

  const there = useMemo(() => {
    const times = new Map<number, number>();
    for (const one of photos.flatMap(({ people }) => people))
      times.set(one, (times.get(one) ?? 0) + 1);
    return [...times].sort((a, b) => b[1] - a[1]);
  }, [photos]);
  const goes = out.filter((one) => there.some(([id]) => id === one));

  const { credit, taken, place_id, permission, people } = contentOf(form, null);
  const set: Fill["set"] = {
    ...(credit !== "" && { credit }),
    ...(taken !== null && { taken }),
    ...(place_id !== null && { place_id }),
    ...(permission !== "" && { permission }),
  };
  const isEmpty = Object.keys(set).length === 0 && people.length === 0 && goes.length === 0;
  const problems = problemsOf(form);
  const [wrong] = problems.keys();
  const why = isEmpty
    ? "Fill in at least one of these first."
    : wrong !== undefined
      ? `“${labels[wrong]}” needs a look before this can be saved.`
      : null;

  const about = (field: FieldOfMany, one: string): string | undefined => {
    const many = photos.filter(has[field]).length;
    if (many === 0) return undefined;
    const [have, they] = many === 1 ? ["has", "It"] : ["have", "They"];
    return `${many} of them ${have} ${one} already.${field in set ? ` ${they} will be replaced.` : ""}`;
  };
  // The same again is the same change, as when the answer to the first try was lost.
  const last = useRef<{ what: string; key: string } | null>(null);
  const send = () => {
    setTried(true);
    if (why !== null || photos.length === 0) return;
    const what = JSON.stringify([photos.map(({ id }) => id), set, people, goes]);
    if (last.current?.what !== what) last.current = { what, key: newId() };
    const { key } = last.current;
    void run(async () => {
      const changed = await fill({
        ...{ key, photos: photos.map(({ id, revision }) => ({ id, revision })) },
        ...{ set, add_people: people, remove_people: goes },
      });
      onDone();
      tell(
        changed.length === 0
          ? { words: "They had all of this already, so nothing was changed." }
          : {
              words: `${counted(changed.length, "photo")} ${changed.length === 1 ? "was" : "were"} filled in.`,
              undo: changed,
            },
      );
    });
  };
  const [asks, setAsks] = useState(false);
  const leave = () => {
    if (busy) return; // it is on its way, and what came of it is said then
    if (isEmpty) onClose();
    else setAsks(true);
  };
  const alarm = error !== null ? (meanwhile[error] ?? photoMessage(error)) : tried ? why : null;
  const permissionHelp = about("permission", "a permission");
  return (
    <Dialog title={`Fill in ${counted(photos.length, "photo")}`} onClose={leave}>
      <div className="photo-many">
        <p>
          Only what you fill in is changed, in all of them. What you leave empty stays as it is.
        </p>
        <PeoplePick
          label="People to add"
          people={form.people}
          error={tried ? (problems.get("people") ?? null) : null}
          onChange={(people) => {
            setForm({ ...form, people });
            setOut(out.filter((one) => !people.includes(one)));
          }}
        />
        {there.length > 0 && (
          <fieldset className="photo-out">
            <legend>People to take out</legend>
            <div>
              {there.map(([one, times]) => (
                <label key={one} className="tick">
                  <input
                    type="checkbox"
                    checked={out.includes(one)}
                    onChange={({ target }) => {
                      setOut(target.checked ? [...out, one] : out.filter((other) => other !== one));
                      if (target.checked)
                        setForm({ ...form, people: form.people.filter((other) => other !== one) });
                    }}
                  />
                  <span>
                    <span dir="auto">{nameOf(one)}</span>, in {times} of them
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <DateField
          label={labels.taken}
          hint={about("taken", "a date") ?? "A day, a month, or a year: June 1951, or about 1950"}
          unread="This is not a date that can be read, so it is kept as you typed it."
          error={tried ? (problems.get("taken") ?? null) : null}
          value={form.taken}
          onChange={(taken) => {
            setForm({ ...form, taken });
          }}
        />
        {taken !== null && photos.some(has.taken) && (
          <p className="quiet" role="status">
            {about("taken", "a date")}
          </p>
        )}
        <PlacePick
          place={form.place_id}
          help={about("place_id", "a place")}
          onChange={(place_id) => {
            setForm({ ...form, place_id });
          }}
        />
        <Field
          label={labels.credit}
          hint={
            about("credit", "a credit") ??
            "Who took it or owns it, as it is printed after the caption"
          }
          error={tried ? (problems.get("credit") ?? null) : null}
          value={form.credit}
          autoComplete="off"
          dir="auto"
          onChange={(credit) => {
            setForm({ ...form, credit });
          }}
        />
        <div className="field">
          <label htmlFor={id}>{labels.permission}</label>
          <textarea
            id={id}
            rows={2}
            dir="auto"
            aria-describedby={`${id}-help`}
            value={form.permission}
            onChange={(event) => {
              setForm({ ...form, permission: event.target.value });
            }}
          />
          <p id={`${id}-help`} className="quiet">
            {permissionHelp ?? "Who allowed you to print it, and when. It is never printed."}
          </p>
        </div>
      </div>
      {alarm !== null && (
        <Notice tone="error">
          <p>{alarm}</p>
        </Notice>
      )}
      <div className="actions">
        <Button kind="main" busy={busy} onClick={send}>
          Save for {counted(photos.length, "photo")}
        </Button>
        <Button onClick={leave}>Cancel</Button>
      </div>
      {asks && (
        <NotSaved
          title="What you filled in is not saved"
          words="If you close this now, it is gone."
          go="Throw it away"
          onGo={onClose}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
    </Dialog>
  );
}
