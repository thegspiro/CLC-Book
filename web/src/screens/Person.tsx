import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useAction } from "../action";
import { useDraftInAddress } from "../forms/useDrafts";
import { useForThisVisit } from "../forms/useForThisVisit";
import { messageFor } from "../messages";
import { OfSubject } from "../photos/OfSubject";
import { useMe } from "../session";
import { draftsOf } from "../subjects/drafts";
import { Facts } from "../subjects/Facts";
import { Family } from "../subjects/Family";
import { Merge } from "../subjects/Merge";
import { Places } from "../subjects/Places";
import { endIn, searchSubjects } from "../subjects/search";
import { SubjectEditor } from "../subjects/SubjectEditor";
import { useSubjects } from "../subjects/SubjectsProvider";
import type { Subject } from "../subjects/types";
import { Versions } from "../subjects/Versions";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { NotFound } from "./NotFound";

const back = (
  <Link to="/people" className="link link-tall source-back">
    <Icon name="right" />
    All people and places
  </Link>
);

/** /people/new */
export function AddPerson() {
  const { tell } = useSubjects();
  const navigate = useNavigate();
  const inAddress = useDraftInAddress();
  return (
    <Layout menu account>
      <div className="source">
        {back}
        <Title>Add a person, place, or thing</Title>
        <SubjectEditor
          subject={null}
          {...inAddress}
          onMade={(subject) => {
            tell(null);
            void navigate(`/people/${subject.id}`, { replace: true });
          }}
        />
      </div>
    </Layout>
  );
}

const notRemoved =
  "This was merged into another one in another place, so it was not removed. Take it apart again first.";

/** What was done last, said on the page of the record that it is about. */
interface Done {
  id: number;
  words: string;
}

/** /people/:subjectId */
export function PersonPage() {
  const { subjectId = "" } = useParams();
  const { user_key } = useMe();
  const { subjects, error, busy, reload } = useSubjects();
  // The page stays when a link leads from one to another. The first one is read by useSubjects.
  const read = useRef(subjectId);
  useEffect(() => {
    if (read.current === subjectId) return;
    read.current = subjectId;
    void reload();
  });
  const [done, setDone] = useState<Done | null>(null);
  // Which one was found to be gone with unsaved words. Its form then stays, also while the list
  // is read again, and when the words are discarded, as that can be undone.
  const [gone, setGone] = useState<string | null>(null);
  const subject = subjects?.find(({ id }) => `${id}` === subjectId);
  if (subject === undefined) {
    if (gone === subjectId) return <Gone key={subjectId} subjectId={Number(subjectId)} />;
    if (error === null && subjects !== null && !busy) {
      const hasWords = draftsOf(user_key).some(({ subject }) => `${subject}` === subjectId);
      if (!hasWords) return <NotFound />;
      setGone(subjectId);
    }
    return (
      <Layout menu account>
        <div className="source">
          {error === null ? (
            <p className="loading" role="status">
              Opening it
            </p>
          ) : (
            <>
              {back}
              <Title>People and places</Title>
              <Notice tone="error">
                <p>{messageFor(error)}</p>
              </Notice>
              <div className="actions">
                <Button onClick={() => void reload()}>Try again</Button>
              </div>
            </>
          )}
        </div>
      </Layout>
    );
  }
  return (
    <Layout menu account>
      {/* Another record has another form. */}
      <One
        key={subject.id}
        subject={subject}
        all={subjects ?? []}
        done={done?.id === subject.id ? done : null}
        outdated={error}
        onDone={setDone}
      />
    </Layout>
  );
}

/**
 * No record has this number any more, as after an older backup was put back. What someone has
 * typed for it and not saved is then all that there is of it.
 */
function Gone({ subjectId }: { subjectId: number }) {
  const navigate = useNavigate();
  const inAddress = useDraftInAddress();
  return (
    <Layout menu account>
      <div className="source">
        {back}
        <Title>This one is no longer there</Title>
        <Notice tone="attention">
          <p>
            It is not in the list, nor among those that were removed. What you typed for it is still
            here. Saving adds it again.
          </p>
        </Notice>
        <SubjectEditor
          subject={null}
          {...inAddress}
          insteadOf={subjectId}
          onMade={(subject) => {
            void navigate(`/people/${subject.id}`, { replace: true });
          }}
        />
      </div>
    </Layout>
  );
}

function One(props: {
  subject: Subject;
  all: Subject[];
  done: Done | null;
  onDone: Dispatch<SetStateAction<Done | null>>;
  /** Why the list could not be read again, if it could not. */
  outdated: string | null;
}) {
  const { subject, all, done, onDone, outdated } = props;
  const { user_key, role } = useMe();
  const { putBack, remove, unmerge, tell } = useSubjects(false);
  const { busy, error, run } = useAction();
  const navigate = useNavigate();
  const [merges, setMerges] = useState(false);
  const { id, name, removed } = subject;
  const isAdmin = role === "admin";
  const end = subject.merged_into === null ? null : endIn(all, id);
  const isMerged = subject.merged_into !== null;
  const { draft, onDraft } = useDraftInAddress();
  // What was typed for one that someone else has removed or merged meanwhile is still shown.
  const [hasWords, setHasWords] = useState(() =>
    draftsOf(user_key).some((one) => one.subject === id),
  );
  // The button that was pressed is gone by then, and may have been far below. Before the screen is
  // painted, so that no key that is pressed at once goes nowhere.
  const said = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (done !== null) said.current?.focus();
  }, [done]);
  useForThisVisit(() => {
    onDone((now) => (now?.id === id ? null : now));
  });
  const bringBack = () =>
    run(async () => {
      await putBack(id);
    });
  const takeOut = () =>
    run(async () => {
      await remove(id);
      tell({ words: `“${name}” was removed.`, undo: id });
      void navigate("/people");
    });
  const takeApart = (one: Subject) =>
    run(async () => {
      await unmerge(one.id);
      onDone({
        id,
        words:
          one.id === id
            ? `This is in the list again, as it was before.${end === null ? "" : ` What “${end.name}” has from it is still there. Take out there what does not belong to it.`}`
            : `“${one.name}” is in the list again, as it was before. What this one has from it is still here. Take out what does not belong to it.`,
      });
    });
  const mergedHere = searchSubjects(
    all.filter((one) => one.merged_into !== null && endIn(all, one.id)?.id === id),
    "",
  );
  const taken = mergedHere.length > 0 && (
    <section className="source-cited" aria-labelledby="merged-title">
      <h2 id="merged-title">Merged into this one</h2>
      <ul>
        {mergedHere.map((one) => (
          <li key={one.id} className="subject-merged">
            <Link className="link link-tall" to={`/people/${one.id}`} dir="auto">
              {one.name}
            </Link>
            {isAdmin && (
              <button
                type="button"
                className="link-button"
                aria-disabled={busy || undefined}
                onClick={() => void takeApart(one)}
              >
                Take apart again <span className="sr-only">{one.name}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
  // Of one that is merged they are on the page of the other.
  const below = (
    <>
      {!isMerged && <Family {...{ subject, all }} />}
      {!isMerged && <OfSubject {...{ subject, all }} />}
      {!isMerged && <Places {...{ subject, all }} />}
      {taken}
    </>
  );
  return (
    <div className="source">
      <div className="source-head">
        {back}
        {isAdmin && !removed && !isMerged && (
          <Button busy={busy} onClick={() => void takeOut()}>
            Remove
          </Button>
        )}
      </div>
      <Title about={`${id}`}>{name}</Title>
      {removed && (
        <Notice tone="attention">
          <p>
            This was removed, so it is no longer in the list.
            {!isAdmin && " Ask the person who runs the book to put it back."}
          </p>
          {isAdmin && (
            <Button busy={busy} onClick={() => void bringBack()}>
              Put back
            </Button>
          )}
        </Notice>
      )}
      {isMerged && (
        <Notice tone="attention">
          <p>
            This was merged into{" "}
            {end === null ? (
              "another one"
            ) : (
              <Link className="link" to={`/people/${end.id}`} dir="auto">
                {end.name}
              </Link>
            )}
            , so it is no longer in the list by itself.
            {!isAdmin && " Ask the person who runs the book if it should be."}
          </p>
          {isAdmin && (
            <Button busy={busy} onClick={() => void takeApart(subject)}>
              Take apart again
            </Button>
          )}
        </Notice>
      )}
      <div role="status" className={done === null ? "sr-only" : undefined}>
        {done !== null && (
          <div ref={said} tabIndex={-1} className="subject-done">
            <Notice tone="done">
              <p>{done.words}</p>
            </Notice>
          </div>
        )}
      </div>
      {outdated !== null && (
        <Notice tone="attention">
          <p>This page may be out of date. {messageFor(outdated)}</p>
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>{error === "subject_removed" ? notRemoved : messageFor(error)}</p>
        </Notice>
      )}
      {(!removed && !isMerged) || hasWords ? (
        <SubjectEditor
          subject={subject}
          draft={draft}
          onDraft={(key) => {
            if (key !== null) setHasWords(true);
            onDraft(key);
          }}
        >
          {(isChanged) => (
            <>
              {below}
              {isAdmin && !removed && !isMerged && (
                <section className="subject-merge" aria-labelledby="merge-title">
                  <h2 id="merge-title">In the list twice?</h2>
                  {isChanged ? (
                    <p className="quiet">
                      Save or discard your changes before you merge it with another.
                    </p>
                  ) : (
                    <Button
                      onClick={() => {
                        setMerges(true);
                      }}
                    >
                      Merge with another
                    </Button>
                  )}
                </section>
              )}
              {!removed && !isMerged && <Versions {...{ subject, isChanged }} />}
            </>
          )}
        </SubjectEditor>
      ) : (
        <>
          <Facts subject={subject} />
          {below}
        </>
      )}
      {merges && (
        <Merge
          subject={subject}
          onMerged={(goes, stays) => {
            setMerges(false);
            onDone({ id: stays.id, words: `“${goes.name}” is merged into this one now.` });
            if (stays.id !== id) void navigate(`/people/${stays.id}`);
          }}
          onClose={() => {
            setMerges(false);
          }}
        />
      )}
    </div>
  );
}
