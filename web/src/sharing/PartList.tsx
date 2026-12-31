import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { listOf } from "../comments/words";
import { Icon } from "../ui/Icon";
import { Menu } from "../ui/Menu";
import { titled } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { counted } from "../writing/words";
import { Copy } from "./Copy";
import {
  arrange,
  aroundOf,
  itemOfShared,
  previewPath,
  type Around,
  type Chapter,
  type Group,
  type Line,
} from "./parts";
import type { Shared } from "./types";
import {
  addressFor,
  day,
  foldWords,
  inAround,
  settings,
  sinceThen,
  whereItIs,
  type Setting,
} from "./words";

/** `name` is what it is called on this screen. `key` is that of its line, if it has one. */
export type TakeDown = (one: Shared, name: string, key: string | null) => void;

interface Props {
  /** Null while it is being opened, or if it cannot be. */
  outline: OutlineData | null;
  shared: readonly Shared[];
  /** Those that are being taken down. */
  closing: ReadonlySet<number>;
  takeDown: TakeDown;
}

/** The id of the button with the setting, to give it the focus. */
export const settingId = (key: string) => `setting-${key}`;

/** The outline with a setting for each chapter and section, and below it what is shared but not in it. */
export function PartList({ outline, shared, closing, takeDown }: Props) {
  const { groups, others } = arrange(outline, shared);
  const id = useId();
  const around = (one: Shared) => {
    const item = itemOfShared(one);
    return item && aroundOf(outline, shared, item, one.audience);
  };
  return (
    <>
      {outline !== null && (
        <section className="export-part" aria-labelledby={id}>
          <h2 id={id}>Chapters and sections</h2>
          {groups.length === 0 && <p>There are no chapters yet. Add one in the outline.</p>}
          {groups.map((group, at) => (
            <GroupOf key={at} {...{ group, closing, takeDown }} />
          ))}
        </section>
      )}
      {others.length > 0 && (
        <section className="export-part" aria-labelledby={`${id}-others`}>
          <h2 id={`${id}-others`} tabIndex={-1}>
            {outline === null ? "What is shared" : "Not in the outline"}
          </h2>
          <ul className="share-list">
            {others.map((one) => (
              <Other
                key={one.id}
                {...{ one, takeDown }}
                busy={closing.has(one.id)}
                around={around(one)}
                isKnown={outline !== null}
              />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function GroupOf(props: { group: Group; closing: ReadonlySet<number>; takeDown: TakeDown }) {
  const { group, closing, takeDown } = props;
  const id = useId();
  return (
    <div className="share-group">
      <h3 id={id}>{group.name}</h3>
      <ul className="share-list" aria-labelledby={id}>
        {group.chapters.map((chapter) => (
          <ChapterOf key={chapter.key} {...{ chapter, closing, takeDown }} />
        ))}
      </ul>
    </div>
  );
}

/** Its private sections are folded away. What is shared is always seen. */
function ChapterOf(props: { chapter: Chapter; closing: ReadonlySet<number>; takeDown: TakeDown }) {
  const { chapter, closing, takeDown } = props;
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const hidden = chapter.sections.filter(({ shared }) => shared === null);
  const seen = isOpen ? chapter.sections : chapter.sections.filter(({ shared }) => shared !== null);
  return (
    <li>
      <LineOf {...{ line: chapter, closing, takeDown }} />
      {hidden.length > 0 && (
        <button
          type="button"
          className="below-open share-fold"
          aria-expanded={isOpen}
          aria-controls={seen.length > 0 ? id : undefined}
          onClick={() => {
            setOpen(!isOpen);
          }}
        >
          <Icon name={isOpen ? "down" : "right"} />
          {foldWords(hidden.length, hidden[0]?.around ?? null)}
          <span className="sr-only">{` in ${chapter.title}`}</span>
        </button>
      )}
      {seen.length > 0 && (
        <ul id={id} className="share-sections">
          {seen.map((line) => (
            <li key={line.key}>
              <LineOf {...{ line, closing, takeDown }} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function LineOf(props: { line: Line; closing: ReadonlySet<number>; takeDown: TakeDown }) {
  const { line, closing, takeDown } = props;
  const { key, item, title, shared, around } = line;
  const busy = shared !== null && closing.has(shared.id);
  const navigate = useNavigate();
  const now: Setting = shared?.audience ?? "private";
  const choose = (next: Setting) => {
    if (next !== "private") void navigate(previewPath(item, next));
    else if (shared !== null) takeDown(shared, title, key);
  };
  return (
    <div className={shared === null ? "share-line" : "share-line share-line-open"}>
      <span className="share-title">{title}</span>
      <span id={settingId(key)} className="share-setting">
        <Menu
          className="button button-plain"
          label={`${settings[now].name}: who can read ${title}`}
          off={busy}
          items={() => [
            (Object.keys(settings) as Setting[]).map((one) => ({
              label: settings[one].name,
              about:
                one === "private" && around !== null ? "No page of its own" : settings[one].about,
              checked: one === now,
              onSelect: () => {
                choose(one);
              },
            })),
          ]}
        >
          {settings[now].name}
          <Icon name="down" />
        </Menu>
      </span>
      {around !== null && <InAround around={around} />}
      {shared !== null && (
        <OpenPart
          {...{ shared, title, busy }}
          onTakeDown={() => {
            takeDown(shared, title, key);
          }}
        />
      )}
    </div>
  );
}

/** The way to what guests wrote about it. */
const Waiting = ({ shared: { id, open_comments: n }, title }: { shared: Shared; title: string }) =>
  n > 0 && (
    <Link className="link link-tall" to={listOf(id)}>
      {counted(n, "comment")}
      <span className="sr-only">{` on ${title}`}</span>
    </Link>
  );

/** Its own setting says less than it seems to. */
const InAround = ({ around }: { around: Around }) => (
  <p className="share-about share-around">
    <Icon name="info" />
    <span>{inAround(around)}</span>
  </p>
);

/** Of what readers can open: since when, what they do not have yet, and what can be done. */
function OpenPart(props: { shared: Shared; title: string; busy: boolean; onTakeDown: () => void }) {
  const { shared, title, busy, onTakeDown } = props;
  const since = sinceThen(shared);
  const item = itemOfShared(shared);
  const about = <span className="sr-only">{` ${title}`}</span>;
  return (
    <div className="share-about">
      {shared.published_at !== null && (
        <p className="quiet">Published {day(shared.published_at)}.</p>
      )}
      {since !== null && (
        <p className={shared.names_changed ? "share-since share-names" : "share-since"}>
          <Icon name={shared.names_changed ? "attention" : "info"} />
          <span>{since}</span>
        </p>
      )}
      <div className="share-actions">
        <Waiting {...{ shared, title }} />
        {since !== null && item !== null && (
          <Link className="link link-tall" to={previewPath(item, shared.audience)}>
            Publish again{about}
          </Link>
        )}
        <Copy quiet text={addressFor(shared.slug)} about={title}>
          Copy link
        </Copy>
        <button type="button" className="link-button" aria-disabled={busy} onClick={onTakeDown}>
          Take down{about}
        </button>
      </div>
    </div>
  );
}

/** One without a line of its own. Of what is gone nothing is left to do but to forget it. */
function Other(props: {
  one: Shared;
  around: Around | null;
  isKnown: boolean;
  busy: boolean;
  takeDown: TakeDown;
}) {
  const { one, around, isKnown, busy, takeDown } = props;
  const title = titled(one.title);
  const down = () => {
    takeDown(one, title, null);
  };
  return (
    <li>
      <div className="share-line share-line-open">
        <span className="share-title">{title}</span>
        <span className="share-setting quiet">{settings[one.audience].name}</span>
        {one.is_there === "yes" ? (
          <>
            {isKnown && <p className="share-about">{whereItIs(one)}</p>}
            {around !== null && <InAround around={around} />}
            <OpenPart shared={one} {...{ title, busy }} onTakeDown={down} />
          </>
        ) : (
          <div className="share-about">
            <p>{whereItIs(one)}</p>
            <div className="share-actions">
              <Waiting shared={one} title={title} />
              <button type="button" className="link-button" aria-disabled={busy} onClick={down}>
                {one.is_there === "gone" ? "Take off the list" : "Take down"}
                <span className="sr-only">{` ${title}`}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}
