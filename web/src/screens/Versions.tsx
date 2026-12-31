import type { Editor as TextEditor } from "@tiptap/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, apiFor } from "../api";
import { messageFor } from "../messages";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Menu, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useMedia } from "../useMedia";
import { canShow } from "../writing/canShow";
import { looseFrom } from "../writing/changes";
import { Changes } from "../writing/Changes";
import { compare, linesOf, type Comparison } from "../writing/compare";
import { copyWords, plainWords } from "../writing/copyWords";
import { deviceName } from "../writing/device";
import { displaced, type Displaced } from "../writing/displaced";
import { same } from "../writing/drafts";
import { Editor } from "../writing/Editor";
import { useShownPhotos } from "../writing/photos/useShownPhotos";
import { kinds } from "../writing/kinds";
import { toMark } from "../writing/cursor";
import { placeOf } from "../writing/marking";
import { NameDialog } from "../writing/NameDialog";
import { NoteList } from "../writing/notes/NoteList";
import { footnotesIn, usePrinter, type Printed } from "../writing/notes/useNotes";
import { plainly, type Say } from "../writing/notes/words";
import { useOutline } from "../writing/outline";
import { may } from "../writing/places";
import { notRestored, restore, settled, Unsure } from "../writing/restore";
import type { RestoredNews } from "../writing/Restored";
import { restores } from "../writing/restores";
import { numbered, titled } from "../writing/tree";
import type { Doc, OutlineData, PieceText, Version, VersionText } from "../writing/types";
import { WaitingWords } from "../writing/UnsentWords";
import { useDesks } from "../writing/useDesks";
import { VersionList, whoOf } from "../writing/VersionList";
import { fromOf, versionsPath, whenLabel, whyOf } from "../writing/versions";
import { count, counted } from "../writing/words";
import { NotFound } from "./NotFound";

const idIn = (words: string | null) =>
  words !== null && /^[1-9]\d{0,9}$/.test(words) ? Number(words) : null;

/** /write/3/versions?version=12&with=now, or with another version. */
export function Versions() {
  const { pieceId = "" } = useParams();
  const id = idIn(pieceId);
  return id === null ? <NotFound /> : <PieceVersions key={id} id={id} />;
}

interface Listed {
  versions: Version[];
  piece: PieceText;
}

/** What the address asks for, when it is there. */
interface Shown {
  key: string;
  version: VersionText;
  /** The text now, or another version, if it is compared. */
  other: { is: "now"; text: Doc } | { is: "version"; version: VersionText } | null;
}

/** So long what was read of the text now is new enough to compare with. */
const NEW_MS = 3_000;

function useVersions(id: number, version: number | null, other: number | "now" | null) {
  const { signedOut } = useSession();
  const desks = useDesks();
  const navigate = useNavigate();
  const [listed, setListed] = useState<Listed | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [failed, setFailed] = useState<{ key: string; code: string } | null>(null);
  const [round, setRound] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  /** The last time the list was asked for, or changed here. An older answer does not count. */
  const turn = useRef(0);
  /** An earlier version never changes, so it is read once. */
  const [texts] = useState(() => new Map<number, VersionText>());
  const reading = useRef<{ piece: Promise<PieceText>; at: number } | null>(null);
  const key = version === null ? "" : `${version} ${other ?? ""}`;

  const readPiece = () => {
    if (reading.current === null || Date.now() - reading.current.at > NEW_MS)
      reading.current = { piece: api.get<PieceText>(`/pieces/${id}`), at: Date.now() };
    return reading.current.piece;
  };
  const reload = async (): Promise<void> => {
    const own = ++turn.current;
    const [versions, piece] = await Promise.all([
      api.get<Version[]>(`/pieces/${id}/versions`),
      readPiece(),
    ]);
    if (own !== turn.current) return;
    setNow(Date.now());
    setListed({ versions, piece });
    setFailed((old) => (old?.key === "list" ? null : old));
  };
  const readText = async (one: number) => {
    const known = texts.get(one) ?? (await api.get<VersionText>(`/versions/${one}`));
    texts.set(one, known);
    return known;
  };
  const read = async (): Promise<Shown | null> => {
    if (version === null) return null;
    const [first, second] = await Promise.all([
      readText(version),
      other === null ? null : other === "now" ? readPiece() : readText(other),
    ]);
    if (second === null) return { key, version: first, other: null };
    if ("piece_id" in second)
      return { key, version: first, other: { is: "version", version: second } };
    setListed((now) => (now === null ? now : { ...now, piece: second }));
    // What is still on its way from this window is the text now too.
    const text = desks.here(id)?.read() ?? second.text;
    return { key, version: first, other: { is: "now", text } };
  };

  const latest = useRef({ reload, read });
  useEffect(() => {
    latest.current = { reload, read };
  });
  const [onProblem] = useState(() => (key: string) => (cause: unknown) => {
    const code = codeOf(cause);
    if (code === "not_signed_in") signedOut(true);
    else setFailed({ key, code });
  });
  useEffect(() => {
    latest.current.reload().catch(onProblem("list"));
  }, [round, onProblem]);
  // "Today" is another day after midnight, and there may be new versions when someone is back.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      const date = new Date();
      const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
      clearTimeout(timer);
      timer = setTimeout(look, midnight.getTime() - date.getTime() + 50);
    };
    const look = () => {
      if (document.visibilityState === "hidden") return; // when it is shown again
      setNow(Date.now());
      latest.current.reload().catch(() => undefined); // what is there is still good
      wait();
    };
    wait();
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  useEffect(() => {
    let isCurrent = true;
    latest.current.read().then(
      (found) => {
        if (!isCurrent) return;
        if (found !== null && found.version.piece_id !== id)
          void navigate(
            versionsPath(found.version.piece_id, found.version.id, other ?? undefined),
            {
              replace: true,
            },
          );
        else setShown(found);
      },
      (cause: unknown) => {
        if (isCurrent) onProblem(key)(cause);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [id, key, other, round, navigate, onProblem]);

  return {
    ...{ listed, now },
    shown: shown?.key === key ? shown : null,
    /** Of the list, or of what the address asks for. */
    problem: failed !== null && ["list", key].includes(failed.key) ? failed : null,
    again: () => {
      reading.current = null;
      setFailed(null);
      setRound(round + 1);
    },
    reload,
    renamed: (now: Version) => {
      turn.current += 1;
      const old = texts.get(now.id);
      if (old !== undefined) texts.set(now.id, { ...old, ...now });
      setListed(
        (list) =>
          list && {
            ...list,
            versions: list.versions.map((one) => (one.id === now.id ? now : one)),
          },
      );
      setShown((is) =>
        is?.version.id === now.id ? { ...is, version: { ...is.version, ...now } } : is,
      );
    },
  };
}

type Ask =
  | { is: "name"; version: Version | null }
  | { is: "other" }
  // Both are about the version of one page, and may never be answered for another.
  | { is: "take"; on: string }
  | { is: "restore"; on: string; moved: Displaced };
/** So long it is asked what a restore moves, and then what was known before has to do. */
const LOOK_MS = 5_000;
/** What is said over the page. */
interface Said {
  error?: string;
  news?: string;
  /** The name that was taken away. */
  undo?: Version;
  /** The loose piece that was made. */
  made?: number;
}

/** The earlier one first. */
const inOrder = <T extends Version>(one: T, other: T): [T, T] =>
  one.created_at < other.created_at || (one.created_at === other.created_at && one.id < other.id)
    ? [one, other]
    : [other, one];
const upperFirst = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

function PieceVersions({ id }: { id: number }) {
  const { role, user_key } = useMe();
  const { ended } = useSession();
  // Also for what goes on after the page was left, or after someone else has signed in.
  const own = apiFor(user_key);
  const { change, outline } = useOutline();
  const desks = useDesks();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const chosen = idIn(params.get("version"));
  const asked = params.get("with");
  const other = chosen === null ? null : asked === "now" ? "now" : idIn(asked);
  const { listed, now, shown, problem, again, reload, renamed } = useVersions(id, chosen, other);
  const isWide = useMedia("(width >= 48rem)");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [holder, setHolder] = useState<PieceText["editing"]>(null);
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
    };
  }, []);
  // What was said was about another page.
  const page = `${chosen} ${other}`;
  const latestPage = useRef(page);
  useEffect(() => {
    latestPage.current = page;
  });
  const [saidOn, setSaidOn] = useState(page);
  const [hasMoved, setHasMoved] = useState(false);
  if (saidOn !== page) {
    setSaidOn(page);
    setSaid(null);
    if (ask?.is === "restore" || ask?.is === "take") setAsk(null);
    setHasMoved(true);
  }

  const versions = listed?.versions ?? [];
  const byId = (which: number | null) => versions.find((one) => one.id === which) ?? null;
  const version = shown?.version ?? byId(chosen);
  const against =
    shown?.other?.is === "version"
      ? shown.other.version
      : typeof other === "number"
        ? byId(other)
        : null;
  const when = (one: Version) => whenLabel(one.created_at, now);
  const chosenIds = useMemo(
    () => new Set([chosen, other].filter((one) => typeof one === "number")),
    [chosen, other],
  );

  const texts = useMemo(
    () =>
      shown === null
        ? []
        : [
            shown.version.text,
            ...(shown.other === null
              ? []
              : [shown.other.is === "now" ? shown.other.text : shown.other.version.text]),
          ].map(footnotesIn),
    [shown],
  );
  const printer = usePrinter(
    texts.some((notes) => notes.length > 0),
    texts,
  );
  const { print } = printer;
  /** The footnotes of the version, and what those of it and of the other text say. */
  const { printed, say } = useMemo(() => {
    const all = texts.map(print);
    const own = new Map(
      texts.flatMap((notes, index) => {
        const its = all[index]?.say ?? plainly;
        return notes.map((note) => [note.parts, its] as const);
      }),
    );
    const say: Say = (note) => (own.get(note.parts) ?? plainly)(note);
    return { printed: all[0] ?? null, say };
  }, [texts, print]);
  /** With the text now, or with the other version, the earlier one first. */
  const compared = useMemo((): {
    comparison: Comparison;
    first: Version;
    last: Version | null;
  } | null => {
    if (shown === null || shown.other === null) return null;
    const { version } = shown;
    if (shown.other.is === "now") {
      const part = version.from_title === null ? null : "old";
      return {
        comparison: compare(version.text, shown.other.text, part, say),
        first: version,
        last: null,
      };
    }
    const [first, last] = inOrder(version, shown.other.version);
    const isPart = (one: Version) => one.from_title !== null;
    const part = isPart(first) === isPart(last) ? null : isPart(first) ? "old" : "now";
    return { comparison: compare(first.text, last.text, part, say), first, last };
  }, [shown, say]);

  const isTrash = listed?.piece.place === "trash";
  const isPresent =
    shown !== null && listed !== null && shown.other === null
      ? same(shown.version.text, listed.piece.text)
      : false;
  const isAdmin = may(role, "arrange the book");
  const canRestore =
    isAdmin &&
    shown !== null &&
    listed !== null &&
    !isTrash &&
    !isPresent &&
    shown.version.from_title === null &&
    shown.other?.is !== "version" &&
    (compared === null ||
      compared.comparison.changes > 0 ||
      compared.comparison.isOther ||
      compared.comparison.suggested !== null);

  // --- what can be done

  /** The versions there were before a try whose answer was lost. */
  const lost = useRef<ReadonlySet<number> | null>(null);
  const isRestoring = useRef(false);
  /** Sections that went to another chapter since, or came from one, as the book is now. */
  const movedSince = async (old: VersionText, piece: PieceText): Promise<Displaced> => {
    const look = Promise.all([
      api.get<OutlineData>("/outline"),
      api.get<PieceText>(`/pieces/${id}`),
    ]).catch(() => null);
    const late = new Promise<null>((resolve) => setTimeout(resolve, LOOK_MS, null));
    const [book, { text }] = (await Promise.race([look, late])) ?? [outline, piece];
    if (book === null) return { twice: [], gone: [] };
    return displaced(id, old.text, desks.here(id)?.read() ?? text, book);
  };
  /** `isTold`: the person knows what becomes of such sections. */
  const bringBack = async (take: boolean, isTold = false) => {
    if (shown === null || version === null || listed === null || isRestoring.current) return;
    isRestoring.current = true;
    const known = new Set(versions.map((one) => one.id));
    // Whoever has gone to another page is told of it there, and is not taken away from it.
    const isLeft = () => isGone.current || latestPage.current !== page;
    const outcome = {
      ...{ user: user_key, piece: id, title: numbered(listed.piece), from: version.created_at },
      ...{ kept: null, error: null },
    };
    setBusy(true);
    setSaid(null);
    const moved = isTold ? null : await movedSince(shown.version, listed.piece);
    if (moved !== null && moved.twice.length + moved.gone.length > 0) {
      isRestoring.current = false;
      if (!isGone.current) setBusy(false);
      if (!isLeft()) setAsk({ is: "restore", on: page, moved });
      else {
        const error = `“${outcome.title}” was not restored, as there was something to ask you first. Choose the version again.`;
        restores.tell({ ...outcome, error });
      }
      return;
    }
    try {
      let { kept } = await restore(desks, user_key, id, version.id, take);
      if (kept === null && lost.current !== null) {
        const before = lost.current;
        // The first try has done it after all, and only its answer was lost.
        const all = await api.get<Version[]>(`/pieces/${id}/versions`).catch(() => []);
        const isNew = (one: Version) => !before.has(one.id) && one.reason === "restore";
        kept = all.find(isNew) ?? null;
      }
      lost.current = null;
      const restored: RestoredNews = { from: version.created_at, kept };
      if (!isLeft()) void navigate(`/write/${id}`, { state: { restored } });
      else {
        restores.tell({ ...outcome, kept });
        if (!isGone.current) await reload().catch(() => undefined);
      }
    } catch (cause) {
      const code = codeOf(cause);
      if (cause instanceof Unsure) lost.current ??= known;
      if (isEnded(code)) ended(code);
      // For someone else the page goes, and its owner reads this when they are back.
      if (isLeft() || code === "other_person")
        restores.tell({ ...outcome, error: notRestored(`“${outcome.title}”`, cause) });
      else if (code === "not_signed_in") {
        // The sign-in says it.
      } else if (code === "open_elsewhere" && !take) {
        const piece = await api.get<PieceText>(`/pieces/${id}`).catch(() => null);
        if (isLeft())
          restores.tell({ ...outcome, error: notRestored(`“${outcome.title}”`, cause) });
        else {
          setHolder(piece?.editing ?? null);
          setAsk({ is: "take", on: page });
        }
      } else {
        setSaid({ error: notRestored("This version", cause) });
      }
    }
    isRestoring.current = false;
    if (!isGone.current) setBusy(false);
  };
  const setName = async (one: Version, name: string | null) => {
    renamed(await own.patch<Version>(`/versions/${one.id}`, { name }));
  };
  const saveName = async (name: string) => {
    if (ask?.is !== "name") return;
    try {
      await saveNameOf(ask.version, name);
    } catch (cause) {
      if (codeOf(cause) === "other_person") ended("other_person");
      throw cause; // the dialog says it
    }
    setSaid({ news: `Kept as “${name}”.` });
  };
  /** Null is the text now. */
  const saveNameOf = async (which: Version | null, name: string) => {
    if (which !== null) await setName(which, name);
    else {
      // The words that are still on their way belong to the text now.
      await settled(desks, id);
      await own.post(`/pieces/${id}/versions`, { name, device: deviceName() });
      await reload().catch(() => undefined);
    }
  };
  const takeName = async (one: Version, name: string | null) => {
    try {
      await setName(one, name);
      setSaid(name === null ? { news: `The name “${one.name}” was taken away.`, undo: one } : null);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else setSaid({ error: `The name was not changed. ${messageFor(code)}` });
    }
  };
  const makeLoose = async (one: VersionText) => {
    setBusy(true);
    const outcome = await change(looseFrom(one.id, one.title));
    setBusy(false);
    if (outcome === null)
      setSaid({ error: "The loose piece was not made. The version is still here. Try again." });
    else if (typeof outcome.made === "string")
      setSaid({ news: "It is a loose piece now.", made: Number(outcome.made) });
    else
      setSaid({
        error:
          "The connection was lost, so it is not certain which loose piece was made. Look in the outline. The version is still here.",
      });
  };
  const copy = async (one: VersionText) => {
    const isCopied = await copyWords(one.text, user_key, say);
    setSaid(
      isCopied
        ? { news: "Copied. You can paste them anywhere." }
        : { error: "The browser did not allow copying." },
    );
  };
  const more = (one: VersionText): MenuItem[][] => [
    isTrash
      ? []
      : [
          {
            label: one.name === null ? "Name this version" : "Change the name",
            onSelect: () => {
              setAsk({ is: "name", version: one });
            },
          },
          ...(one.name === null
            ? []
            : [{ label: "Take the name away", onSelect: () => void takeName(one, null) }]),
        ],
    [
      { label: "Copy the words", onSelect: () => void copy(one) },
      ...(isAdmin && one.from_title === null
        ? [{ label: "Make a loose piece", onSelect: () => void makeLoose(one) }]
        : []),
    ],
  ];

  // --- the screen

  const piece = listed?.piece ?? null;
  const back = piece !== null && !isTrash && (
    <BackLink to={`/write/${id}`}>{`Back to ${numbered(piece)}`}</BackLink>
  );
  const list = listed !== null && versions.length > 0 && (
    <VersionList
      {...{ versions, now, chosen: chosenIds }}
      hrefOf={(one) => versionsPath(id, one.id)}
    />
  );
  const actions = shown !== null && (
    <div className="actions">
      {shown.other === null && !isPresent && (
        <ButtonLink kind="main" to={versionsPath(id, shown.version.id, "now")}>
          Compare with now
        </ButtonLink>
      )}
      {canRestore && (
        <Button
          kind={shown.other === null ? "plain" : "main"}
          busy={busy}
          onClick={() => void bringBack(false)}
        >
          Restore this version
        </Button>
      )}
      {isAdmin && shown.version.from_title !== null && (
        <Button busy={busy} onClick={() => void makeLoose(shown.version)}>
          Make a loose piece
        </Button>
      )}
      {shown.other !== null && (
        <ButtonLink to={versionsPath(id, shown.version.id)}>
          {against === null ? "Read this version" : `Read the one from ${when(shown.version)}`}
        </ButtonLink>
      )}
      {against !== null && (
        <ButtonLink
          to={versionsPath(id, against.id)}
        >{`Read the one from ${when(against)}`}</ButtonLink>
      )}
      {versions.length > 1 && (
        <Button
          onClick={() => {
            setAsk({ is: "other" });
          }}
        >
          Compare with another
        </Button>
      )}
      {against === null && (
        <Menu items={() => more(shown.version)}>
          More
          <Icon name="down" />
        </Menu>
      )}
    </div>
  );

  let main: ReactNode;
  if (problem?.key === "list" || (problem !== null && problem.code !== "not_found"))
    main = <Problem code={problem.code} again={again} />;
  else if (problem !== null)
    main = (
      <div className="version-head">
        <Title late>This version is no longer kept</Title>
        <p>
          Of the versions that are more than 30 days old, the last of each day stays, and every one
          with a name. Choose another one.
        </p>
      </div>
    );
  else if (chosen === null)
    main = (
      <div className="version-head">
        {!isWide && back}
        <Title>Earlier versions</Title>
        <p>
          While you write, the text is kept every few minutes, and before anything replaces it.
          Choose a version to read it, to see what changed since, or to bring it back.
        </p>
        {listed !== null && versions.length === 0 && (
          <p>There are none yet. The first one comes when you change this text.</p>
        )}
        {listed !== null && !isTrash && (
          <div className="actions">
            <Button
              onClick={() => {
                setAsk({ is: "name", version: null });
              }}
            >
              Name the text as it is now
            </Button>
          </div>
        )}
        <WaitingWords />
      </div>
    );
  else if (version === null || listed === null) main = <Loading />;
  else
    main = (
      <>
        <div className="version-head">
          {!isWide && <BackLink to={versionsPath(id)}>All earlier versions</BackLink>}
          <Title late={!hasMoved} about={page}>
            {other === null
              ? upperFirst(when(version))
              : other === "now"
                ? `What changed since ${when(version)}`
                : against === null
                  ? "What changed"
                  : `What changed from ${inOrder(version, against).map(when).join(" to ")}`}
          </Title>
          {other === null && <About version={version} />}
          {isTrash && (
            <p>This is in the trash. Put it back from the outline to bring a version back.</p>
          )}
          {isPresent && <p>The text now is the same as this.</p>}
          {compared !== null && (
            <Summary {...compared} isPart={compared.first.from_title !== null} />
          )}
          {shown !== null &&
            piece !== null &&
            shown.version.from_title === null &&
            shown.version.title !== piece.title && (
              <p>{`The title was “${titled(shown.version.title)}” then.${canRestore ? " Restoring leaves the title as it is now." : ""}`}</p>
            )}
          {actions}
          <WaitingWords />
        </div>
        {shown === null ? (
          <Loading />
        ) : compared !== null ? (
          <Changes key={shown.key} comparison={compared.comparison} />
        ) : (
          <Reading
            key={shown.key}
            {...{ version: shown.version, printed }}
            tryAgain={printer.tryAgain}
          />
        )}
      </>
    );

  return (
    <Layout menu account>
      <div className={isWide ? "write versions" : "versions"}>
        {isWide && (
          <nav aria-label="Earlier versions" className="side side-versions" data-scrolls="">
            <div className="side-head">
              <h2>Versions</h2>
            </div>
            {back}
            {list}
          </nav>
        )}
        <div className="write-page">
          {main}
          {!isWide && chosen === null && list && (
            <>
              <h2 className="sr-only">All versions</h2>
              {list}
            </>
          )}
        </div>
      </div>
      {ask?.is === "name" && (
        <NameDialog
          title={ask.version === null ? "Name the text as it is now" : "Name this version"}
          name={ask.version?.name ?? ""}
          onSave={saveName}
          onClose={() => {
            setAsk(null);
          }}
        />
      )}
      {ask?.is === "other" && listed !== null && (
        <Dialog
          sheet
          title="Compare with"
          onClose={() => {
            setAsk(null);
          }}
        >
          <div className="contents">
            <VersionList
              {...{ now, chosen: chosenIds }}
              versions={versions.filter((one) => one.id !== chosen)}
              hrefOf={(one) => versionsPath(id, chosen ?? undefined, one.id)}
              onChoose={() => {
                setAsk(null);
              }}
            />
          </div>
        </Dialog>
      )}
      {ask?.is === "restore" && ask.on === page && (
        <AboutMoved
          moved={ask.moved}
          onRestore={() => {
            setAsk(null);
            void bringBack(false, true);
          }}
          onClose={() => {
            setAsk(null);
          }}
        />
      )}
      {ask?.is === "take" && ask.on === page && (
        <TakeOver
          holder={holder}
          onTake={() => {
            setAsk(null);
            void bringBack(true, true);
          }}
          onClose={() => {
            setAsk(null);
          }}
        />
      )}
      {said !== null && (
        <Float error={said.error ?? null} news={said.news ?? null}>
          <div className="actions">
            {said.made !== undefined && <ButtonLink to={`/write/${said.made}`}>Open it</ButtonLink>}
            {said.undo !== undefined && (
              <Button
                onClick={() => {
                  if (said.undo !== undefined) void takeName(said.undo, said.undo.name);
                }}
              >
                Undo
              </Button>
            )}
            <Button
              onClick={() => {
                setSaid(null);
              }}
            >
              Close
            </Button>
          </div>
        </Float>
      )}
    </Layout>
  );
}

const Loading = () => (
  <p className="loading" role="status">
    Opening the versions
  </p>
);

const BackLink = ({ to, children }: { to: string; children: string }) => (
  <Link className="link link-tall" to={to}>
    {children}
  </Link>
);

/** What it is called, why it was kept, who wrote it, and how long it is. */
const About = ({ version }: { version: Version }) => (
  <div>
    {version.name !== null && (
      <p dir="auto">
        <b>{version.name}</b>
      </p>
    )}
    {version.from_title !== null && <p>{`${fromOf(version)}.`}</p>}
    <p>{`${whyOf(version)}. ${whoOf(version)}.`}</p>
  </div>
);

/** How many suggested changes each has, if they are not the same ones. */
function suggestedWords({ suggested }: Comparison, last: Version | null): string | null {
  if (suggested === null) return null;
  const { old, now } = suggested;
  const [one, other] =
    last === null ? ["This version", "the text now"] : ["The earlier one", "the later one"];
  if (old === now) return `${one} and ${other} have different suggested changes.`;
  const first = old === 0 ? "no suggested changes" : counted(old, "suggested change");
  return `${one} has ${first}, and ${other} has ${now === 0 ? "none" : count(now)}.`;
}

function Summary(props: { comparison: Comparison; last: Version | null; isPart: boolean }) {
  const { comparison, last, isPart } = props;
  const { added, removed, changes, isOther } = comparison;
  const suggested = suggestedWords(comparison, last);
  if (isOther)
    return (
      <>
        <p>No words were added or removed. Something in the formatting is different.</p>
        {suggested !== null && <p>{suggested}</p>}
      </>
    );
  if (changes === 0 && suggested !== null) return <p>{`No words are different. ${suggested}`}</p>;
  if (changes === 0)
    return (
      <p>
        {last === null
          ? `Nothing changed. ${isPart ? "All of this is in the text now" : "The text now is the same as this version"}.`
          : "Nothing changed. These two are the same."}
      </p>
    );
  const words = added + removed;
  const places = `in ${counted(changes, "place")}.`;
  return (
    <>
      <p>
        {words === 0
          ? `No words were added or removed. Something else changed ${places}`
          : `${counted(added, "word")} added, ${removed} removed, ${places}`}
      </p>
      {suggested !== null && <p>{suggested}</p>}
      <p className="legend">
        <span className="words-added">
          <span aria-hidden="true">+</span> Added
        </span>{" "}
        {last === null ? "is only in the text now." : "is only in the later one."}{" "}
        <span className="words-removed">
          <span aria-hidden="true">−</span> Removed
        </span>{" "}
        {last === null ? "is only in this version." : "is only in the earlier one."}
      </p>
    </>
  );
}

/** The version as a page, with its private marks, and their notes and those of its sections. */
function Reading(props: {
  version: VersionText;
  /** Its footnotes. */
  printed: Printed | null;
  tryAgain: () => void;
}) {
  const { version, printed, tryAgain } = props;
  const [editor, setEditor] = useState<TextEditor | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const { text, title } = version;
  const [isShown] = useState(() => canShow(text));
  const photos = useShownPhotos(version.piece_id, isShown ? text : null);
  const notes = useMemo(() => notesOf(text), [text]);
  const hasMarks = notes.hasMarks && isShown;
  return (
    <div className={hasMarks ? "contents view-editing" : "contents"}>
      <div className="paper reading">
        {notes.all.length > 0 && (
          <details className="private-notes">
            <summary>{counted(notes.all.length, "private note")}</summary>
            <ul>
              {notes.all.map(({ of, note }, index) => (
                <li key={index} dir="auto">
                  <b>{of}</b> {note}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="page-title">
          <h2 className="reading-title" dir="auto">
            {titled(title)}
          </h2>
        </div>
        {!photos.isReady ? (
          <Loading />
        ) : isShown ? (
          <>
            <Editor
              text={text}
              editable={false}
              photos={photos.facts}
              label={`${titled(title)} as it was then`}
              onChange={nothing}
              onPlace={({ note }) => {
                setCurrent(note);
              }}
              onMarks={nothing}
              onNote={(note) => {
                document.getElementById(`note-${note}`)?.scrollIntoView({ block: "center" });
              }}
              onReady={setEditor}
              onNotesMissing={nothing}
            />
            {printed !== null && (
              <NoteList
                {...{ printed, current, tryAgain }}
                onNumber={(note) => {
                  const at = editor === null ? null : placeOf(editor.state.doc, note);
                  if (editor !== null && at !== null) toMark(editor, at);
                }}
              />
            )}
          </>
        ) : (
          <>
            <Notice tone="attention">
              <p>This page cannot show all of this version, so these are only its words.</p>
            </Notice>
            <p className="held-words">{plainWords(text)}</p>
          </>
        )}
      </div>
    </div>
  );
}
const nothing = () => undefined;

function notesOf(text: Doc) {
  const all: { of: string; note: string }[] = [];
  const known = new Set<string>();
  for (const { heading, marks, footnotes, text: words } of linesOf(text)) {
    if (heading !== null && heading.note !== "")
      all.push({ of: `${titled(words)}:`, note: heading.note });
    for (const { number, words } of footnotes)
      if (number === null && words !== "") all.push({ of: "Source needed:", note: words });
    for (const { id, kind, note } of marks) {
      if (note !== "" && !known.has(id)) all.push({ of: `${kinds[kind].name}:`, note });
      known.add(id);
    }
  }
  return { all, hasMarks: known.size > 0 };
}

const SOME = 6;
const Some = ({ all }: { all: string[] }) => (
  <ul>
    {all.slice(0, SOME).map((one, index) => (
      <li key={index} dir="auto">
        {one}
      </li>
    ))}
    {all.length > SOME && <li>{`and ${all.length - SOME} more`}</li>}
  </ul>
);

/** Before a restore that would double a section, or take one out of the book. */
function AboutMoved(props: { moved: Displaced; onRestore: () => void; onClose: () => void }) {
  const { moved, onRestore, onClose } = props;
  const surely = moved.twice.filter(({ sure }) => sure);
  const perhaps = moved.twice.filter(({ sure }) => !sure);
  return (
    <Dialog title="Restore this version?" onClose={onClose}>
      {surely.length > 0 && (
        <div>
          <p>In this version, but in another place by now. It would be in the book twice:</p>
          <Some all={surely.map(({ title, where }) => `“${title}”, now in “${where}”`)} />
        </div>
      )}
      {perhaps.length > 0 && (
        <div>
          <p>
            In this version, and something with the same name is in another place. If that is the
            same text, it would be in the book twice:
          </p>
          <Some
            all={perhaps.map(({ title, where }) => `“${title}”, which may be “${where}” now`)}
          />
        </div>
      )}
      {moved.gone.length > 0 && (
        <div>
          <p>
            Here now, but not in this version or in any other place. It would be only in the earlier
            version that is kept of the text now:
          </p>
          <Some all={moved.gone.map((title) => `“${title}”`)} />
        </div>
      )}
      <div className="actions">
        <Button onClick={onRestore}>Restore it</Button>
        <Button kind="main" data-focus="" onClick={onClose}>
          Leave it as it is
        </Button>
      </div>
    </Dialog>
  );
}

function TakeOver(props: {
  holder: PieceText["editing"];
  onTake: () => void;
  onClose: () => void;
}) {
  const { holder, onTake, onClose } = props;
  const where = holder?.device ?? "another device or window";
  const who = holder === null || holder.mine ? "It is" : `${holder.name ?? "Someone else"} has it`;
  return (
    <Dialog title="This text is open elsewhere" onClose={onClose}>
      <p>
        {`${who} open on ${where}. If you restore, it can only be read there from then on. The text as it was last saved is kept with the earlier versions, and so is what was typed there since.`}
      </p>
      <div className="actions">
        <Button onClick={onTake}>Take over and restore</Button>
        <Button kind="main" data-focus="" onClick={onClose}>
          Leave it as it is
        </Button>
      </div>
    </Dialog>
  );
}

function Problem({ code, again }: { code: string; again: () => void }) {
  const isGone = code === "not_found";
  return (
    <div className="version-head">
      <Title late>{isGone ? "This is no longer there" : "The versions cannot be shown now"}</Title>
      <p>
        {isGone
          ? "It may have been deleted, or it is part of another chapter now, and its versions are with that one."
          : messageFor(code)}
      </p>
      <div className="actions">
        {!isGone && (
          <Button kind="main" onClick={again}>
            Try again
          </Button>
        )}
        <ButtonLink to="/outline">Open the outline</ButtonLink>
      </div>
    </div>
  );
}
