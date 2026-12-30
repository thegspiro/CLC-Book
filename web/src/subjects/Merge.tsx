/** Two records of the same person, place, or thing are made one. */

import { useId, useMemo, useState, type ReactNode } from "react";
import { useAction } from "../action";
import { messageFor, messages } from "../messages";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { useOnce } from "../useOnce";
import { count } from "../writing/words";
import { Facts } from "./Facts";
import { alike, MOST_OTHERS } from "./form";
import { isListed, searchSubjects } from "./search";
import { subjectsServer } from "./server";
import { useSubjects } from "./SubjectsProvider";
import type { Content, Subject } from "./types";
import { useReading } from "./useReading";
import { kindOf } from "./words";

/** So many are listed. Whoever looks for another one types more of it. */
const MOST = 8;

/** How many other names the one that stays has afterward. */
export function namesTogether(stays: Content, goes: Content): number {
  const there = new Set([stays.name, ...stays.others.map(({ name }) => name)].map(alike));
  const added = new Set([goes.name, ...goes.others.map(({ name }) => name)].map(alike));
  return stays.others.length + [...added].filter((name) => !there.has(name)).length;
}

interface Props {
  subject: Subject;
  /** Told which one went into which. */
  onMerged: (goes: Subject, stays: Subject) => void;
  onClose: () => void;
}

export function Merge({ subject, onMerged, onClose }: Props) {
  const { user_key } = useMe();
  const { subjects, reload, merge } = useSubjects(false);
  useOnce(reload); // so that both are shown as they are now
  const [server] = useState(() => subjectsServer(user_key));
  const family = useReading(async () => (await server.links()).links);
  const [picked, setPicked] = useState<number | null>(null);
  const others = useMemo(
    () => subjects?.filter((one) => isListed(one) && one.id !== subject.id) ?? [],
    [subjects, subject.id],
  );
  const { busy, error, run, clear } = useAction();
  // While they are merged they stay as they were, although one of them is already out of the list.
  const [sent, setSent] = useState<{ subject: Subject; other: Subject } | null>(null);
  const isRelated = ({ id }: Subject) =>
    family.data?.some(({ from_id, to_id }) => from_id === id || to_id === id) ?? family.hasFailed;
  const other = sent?.other ?? others.find(({ id }) => id === picked);
  const refusal = error !== null && (
    <Notice tone="error">
      <p>
        {/* That code is about saving elsewhere. */}
        {error === "subject_removed" ? messages.cannot_merge : messageFor(error)}
      </p>
    </Notice>
  );
  if (other === undefined)
    return (
      <Dialog title={`Merge “${subject.name}” with another`} onClose={onClose}>
        {refusal}
        <Find
          others={others}
          onPick={(id) => {
            clear();
            setPicked(id);
          }}
        />
        <div className="actions">
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </Dialog>
    );
  return (
    <Compare
      subject={sent?.subject ?? subject}
      {...{ other, busy, refusal, clear, onClose }}
      hasFamily={isRelated(sent?.subject ?? subject) || isRelated(other)}
      onBack={() => {
        clear();
        setPicked(null);
      }}
      onMerge={(goes, stays) =>
        void run(async () => {
          setSent({ subject, other });
          try {
            await merge(goes.id, stays.id);
            onMerged(goes, stays);
          } finally {
            setSent(null);
          }
        })
      }
    />
  );
}

function Find({ others, onPick }: { others: Subject[]; onPick: (id: number) => void }) {
  const [words, setWords] = useState("");
  const found = useMemo(() => searchSubjects(others, words), [others, words]);
  let say = "";
  if (others.length === 0) say = "There is nothing else in the list yet.";
  else if (found.length === 0) say = "Nothing else in the list has these words.";
  else if (found.length > MOST)
    say = `These are ${count(MOST)} of ${count(found.length)}. Type more to find another.`;
  return (
    <>
      <p>This is for when the same person, place, or thing is in the list twice.</p>
      <Field
        label="Find the other one"
        type="search"
        autoComplete="off"
        spellCheck={false}
        dir="auto"
        data-focus=""
        value={words}
        onChange={setWords}
      />
      {found.length > 0 && (
        <ul className="subject-found">
          {found.slice(0, MOST).map((one) => (
            <li key={one.id}>
              <button
                type="button"
                onClick={() => {
                  onPick(one.id);
                }}
              >
                <b dir="auto">{one.name}</b>
                <span>
                  {[kindOf(one), ...one.others.slice(0, 3).map(({ name }) => name)].join(" · ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="quiet">
        {say}
      </p>
    </>
  );
}

function Compare(props: {
  subject: Subject;
  other: Subject;
  /** Whether one of them has family links, or that is not known. */
  hasFamily: boolean;
  busy: boolean;
  /** Why they were not merged, if they were not. */
  refusal: ReactNode;
  clear: () => void;
  onMerge: (goes: Subject, stays: Subject) => void;
  onClose: () => void;
  onBack: () => void;
}) {
  const { subject, other, hasFamily, busy, refusal, clear, onMerge, onClose, onBack } = props;
  const [isTurned, setTurned] = useState(false);
  const id = useId();
  const [stays, goes] = isTurned ? [other, subject] : [subject, other];
  const names = namesTogether(stays, goes);
  const isTooMany = names > MOST_OTHERS;
  const sides = [
    { title: "This one stays", one: stays },
    { title: "This one goes into it", one: goes },
  ];
  return (
    <Dialog calm title="Merge these two?" onClose={onClose}>
      <div className="subject-sides">
        {sides.map(({ title, one }, index) => (
          <section key={title} aria-labelledby={`${id}-${index}`}>
            <h3 id={`${id}-${index}`}>{title}</h3>
            <Facts subject={one} />
          </section>
        ))}
      </div>
      {isTooMany ? (
        <Notice tone="attention">
          <p>
            These two cannot be merged, as they would have {count(names)} other names together, and
            there is room for {MOST_OTHERS}. Take some of them out first.
          </p>
        </Notice>
      ) : (
        <p>
          The names of the one that goes are added to the other names of “{stays.name}”, and its
          facts to the facts there. Its longer text and its private notes are added below those
          there.
          {kindOf(stays) !== kindOf(goes) && " The kind stays as it is in the one that stays."} You
          can take them apart again later.
        </p>
      )}
      {!isTooMany && hasFamily && (
        <p>
          Family links show on the one that stays. One that you take off there does not come back
          when the two are taken apart.
          {stays.kind !== "person" &&
            ` “${stays.name}” is a ${stays.kind}, and would then have a family.`}
        </p>
      )}
      {refusal}
      <div className="actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button busy={busy} onClick={onBack}>
          Choose another
        </Button>
        <Button
          busy={busy}
          onClick={() => {
            clear();
            setTurned(!isTurned);
          }}
        >
          The other way around
        </Button>
        {!isTooMany && (
          <Button
            kind="main"
            busy={busy}
            onClick={() => {
              onMerge(goes, stays);
            }}
          >
            Merge
          </Button>
        )}
      </div>
    </Dialog>
  );
}
