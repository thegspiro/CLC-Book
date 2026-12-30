import { useId, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Icon } from "../ui/Icon";
import { Menu } from "../ui/Menu";
import { titled } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { counted } from "../writing/words";
import { Copy } from "./Copy";
import { arrange, itemOfShared, previewPath, type Chapter, type Group, type Line } from "./parts";
import type { Shared } from "./types";
import { addressFor, day, settings, sinceThen, whereItIs, type Setting } from "./words";

/** `name` is what it is called on this screen. `key` is that of its line, if it has one. */
export type TakeDown = (one: Shared, name: string, key: string | null) => void;

interface Props {
  /** Null while it is being opened, or if it cannot be. */
  outline: OutlineData | null;
  shared: readonly Shared[];
  busy: boolean;
  takeDown: TakeDown;
}

/** The id of the button with the setting, to give it the focus. */
export const settingId = (key: string) => `setting-${key}`;

/** The outline with a setting for each chapter and section, and below it what is shared but not in it. */
export function PartList({ outline, shared, busy, takeDown }: Props) {
  const { groups, others } = arrange(outline, shared);
  const id = useId();
  return (
    <>
      {outline !== null && (
        <section className="export-part" aria-labelledby={id}>
          <h2 id={id}>Chapters and sections</h2>
          {groups.length === 0 && <p>There are no chapters yet. Add one in the outline.</p>}
          {groups.map((group, at) => (
            <GroupOf key={at} {...{ group, busy, takeDown }} />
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
              <Other key={one.id} {...{ one, busy, takeDown }} isKnown={outline !== null} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function GroupOf(props: { group: Group; busy: boolean; takeDown: TakeDown }) {
  const { group, busy, takeDown } = props;
  const id = useId();
  return (
    <div className="share-group">
      <h3 id={id}>{group.name}</h3>
      <ul className="share-list" aria-labelledby={id}>
        {group.chapters.map((chapter) => (
          <ChapterOf key={chapter.key} {...{ chapter, busy, takeDown }} />
        ))}
      </ul>
    </div>
  );
}

/** Its private sections are folded away. What is shared is always seen. */
function ChapterOf(props: { chapter: Chapter; busy: boolean; takeDown: TakeDown }) {
  const { chapter, busy, takeDown } = props;
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const hidden = chapter.sections.filter(({ shared }) => shared === null).length;
  const seen = isOpen ? chapter.sections : chapter.sections.filter(({ shared }) => shared !== null);
  return (
    <li>
      <LineOf {...{ line: chapter, busy, takeDown }} />
      {hidden > 0 && (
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
          {counted(hidden, "private section")}
          <span className="sr-only">{` in ${chapter.title}`}</span>
        </button>
      )}
      {seen.length > 0 && (
        <ul id={id} className="share-sections">
          {seen.map((line) => (
            <li key={line.key}>
              <LineOf {...{ line, busy, takeDown }} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function LineOf({ line, busy, takeDown }: { line: Line; busy: boolean; takeDown: TakeDown }) {
  const { key, item, title, shared } = line;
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
              about: settings[one].about,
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
function Other(props: { one: Shared; isKnown: boolean; busy: boolean; takeDown: TakeDown }) {
  const { one, isKnown, busy, takeDown } = props;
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
            <OpenPart shared={one} {...{ title, busy }} onTakeDown={down} />
          </>
        ) : (
          <div className="share-about">
            <p>{whereItIs(one)}</p>
            <div className="share-actions">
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
