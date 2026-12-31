import type { Editor } from "@tiptap/core";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { forReaders, keysOf } from "../keyNames";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { textSizes, useViewing } from "../viewing/viewing";
import { addSceneBreak, toBody, toggleHeading, toggleList, toggleQuote } from "./commands";
import { kinds, STOP_KEYS } from "./kinds";
import { toggleMark } from "./marking";
import { MarkIcon, seenIn } from "./Marks";
import { CiteMenu, type Cited } from "./notes/CiteMenu";
import { useFacts, type Fact } from "./useFacts";
import { useMedia } from "../useMedia";
import { PHOTO_NAME } from "./photos/PhotoDialog";
import { CITE_KEYS, PHOTO_KEYS, TAG_KEYS, views, type View } from "./views";

interface Style {
  name: string;
  /** On the button, where there is less room. */
  short?: string;
  keys?: string;
  fact?: Fact;
  run: (editor: Editor) => unknown;
}

/** What a paragraph can be. It is always one of these. */
const body: Style = { name: "Body", run: toBody };
const styles: Style[][] = [
  [
    body,
    ...([1, 2] as const).map((level) => ({
      ...{ name: level === 1 ? "Section" : "Topic", keys: `Ctrl+Alt+${level}` },
      fact: level === 1 ? ("section" as const) : ("topic" as const),
      run: (editor: Editor) => toggleHeading(editor, level),
    })),
  ],
  [
    { name: "Quote", keys: "Ctrl+Shift+9", fact: "quote", run: toggleQuote },
    {
      ...{ name: "Bulleted list", short: "Bullets", keys: "Ctrl+Shift+8", fact: "bullets" },
      run: (editor) => toggleList(editor, "bulletList"),
    },
    {
      ...{ name: "Numbered list", short: "Numbers", keys: "Ctrl+Shift+7", fact: "numbers" },
      run: (editor) => toggleList(editor, "orderedList"),
    },
  ],
];
const SCENE_KEYS = "Ctrl+Shift+Enter";
const TAG_NAME = "Tag a person, place, or thing";
const looks = [
  { name: "Bold", keys: "Ctrl+B", mark: "bold", show: <span className="tool-bold">B</span> },
  { name: "Italic", keys: "Ctrl+I", mark: "italic", show: <span className="tool-italic">I</span> },
] as const;

/** So that a press leaves the cursor, and the keys of a phone, where they are. */
const stay = (event: { preventDefault: () => void }) => {
  event.preventDefault();
};

interface Props {
  editor: Editor | null;
  editable: boolean;
}

/** Said as text, and shown where there is a pointer to rest on it. */
const withKeys = (name: string, keys: string) => ({
  title: `${name} (${keysOf(keys)})`,
  "aria-keyshortcuts": forReaders(keys),
});

/**
 * In Writing what the text can look like, and in Editing the private marks. One stop for the Tab
 * key. The arrows go from button to button, and Escape to the text.
 */
export function Toolbar(
  props: Props & {
    view: View;
    onStop: () => void;
    onCite: (what: Cited) => void;
    onTag: () => void;
    onPhoto: () => void;
  },
) {
  const { editor, editable, view, onStop, onCite, onTag, onPhoto } = props;
  const is = useFacts(editor);
  const [current, setCurrent] = useState(0);
  const [listsKeys, setListsKeys] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const buttons = () => [
    ...(bar.current?.querySelectorAll<HTMLElement>("button:not([role=menu] *)") ?? []),
  ];
  const onKeyDown = (event: KeyboardEvent) => {
    const { key, target } = event;
    if (target instanceof Element && target.closest("[role=menu], dialog") !== null) return;
    if (key === "Escape") {
      editor?.view.focus();
      return;
    }
    const all = buttons();
    const last = all.length - 1;
    const now = all.findIndex((one) => one === document.activeElement);
    const to = {
      ArrowRight: now === last ? 0 : now + 1,
      ArrowLeft: now <= 0 ? last : now - 1,
      Home: 0,
      End: last,
    }[key];
    if (to === undefined) return;
    event.preventDefault();
    all[to]?.focus();
  };
  /** What a button here has, and what it does if the text can be written in. */
  const tool = (index: number, run: (editor: Editor) => unknown, can = true) => ({
    ...{ type: "button" as const, tabIndex: index === current ? 0 : -1, onMouseDown: stay },
    "aria-disabled": !editable || !can || undefined,
    onClick: () => {
      if (editable && can && editor !== null) run(editor);
    },
  });
  const isEditing = view === "editing";
  // On most phones there is no room for it beside the others in Writing, nor on a tablet that is
  // held upright, which has Undo there too.
  const hasFinger = useMedia("(any-pointer: coarse)");
  const [isWide, isWider] = [useMedia("(width >= 30rem)"), useMedia("(width >= 68rem)")];
  const hasPhoto = isWider;
  const hasTag = isEditing || isWider || (isWide && !hasFinger);
  // Another view has other buttons, and begins with the first.
  const [shown, setShown] = useState(view);
  if (shown !== view) {
    setShown(view);
    setCurrent(0);
  }

  const style = styles.flat().find(({ fact }) => fact !== undefined && is(fact)) ?? body;
  const items = (): MenuItem[][] => {
    // The menu took the focus from the text, and gives it back.
    const choose = (run: Style["run"]) => () => {
      if (editor === null) return;
      run(editor);
      editor.view.focus();
    };
    const keysFor = (keys: string | undefined) => (keys === undefined ? {} : { keys });
    return [
      ...styles.map((group) =>
        group.map((one) => ({
          ...{ label: one.name, checked: one === style, ...keysFor(one.keys) },
          // Most of them would take it away again. Body also stands for several that differ.
          onSelect: choose(one === style && one !== body ? () => undefined : one.run),
        })),
      ),
      [
        { label: "Scene break", keys: SCENE_KEYS, onSelect: choose(addSceneBreak) },
        ...(hasTag || !is("canTag")
          ? []
          : [{ label: "Tag", keys: TAG_KEYS, onSelect: choose(onTag) }]),
        ...(hasPhoto ? [] : [{ label: "Photo", keys: PHOTO_KEYS, onSelect: onPhoto }]),
      ],
      [
        {
          label: "Keyboard shortcuts",
          onSelect: () => {
            setListsKeys(true);
          },
        },
      ],
    ];
  };

  const tag = (index: number) => (
    <button
      className="tool tool-tag"
      {...withKeys(TAG_NAME, TAG_KEYS)}
      {...tool(index, onTag, is("canTag"))}
    >
      <Icon name="tag" />
      <span>Tag</span>
    </button>
  );
  const photo = (index: number) => (
    <button
      className="tool tool-photo"
      {...withKeys(PHOTO_NAME, PHOTO_KEYS)}
      {...tool(index, onPhoto)}
    >
      <Icon name="photo" />
      <span>Photo</span>
    </button>
  );
  const cite = (index: number) => (
    <CiteMenu
      {...{ editor, editable, onCite }}
      // Editing has no menu of styles, which has it in Writing.
      {...(isEditing && !hasPhoto && { onPhoto })}
      tabIndex={index === current ? 0 : -1}
    />
  );

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={isEditing ? "Marks" : "Text"}
      className={isEditing ? "toolbar toolbar-marks" : "toolbar"}
      onKeyDown={onKeyDown}
      onFocus={({ target }) => {
        const index = buttons().indexOf(target);
        if (index !== -1) setCurrent(index);
      }}
    >
      {isEditing ? (
        <>
          <div className="tool-group">
            {seenIn(view).map((kind, index) => {
              const { name, keys } = kinds[kind];
              return (
                <button
                  key={kind}
                  className="tool tool-mark"
                  {...withKeys(name, keys)}
                  aria-pressed={is(kind)}
                  {...tool(
                    index,
                    (editor) => toggleMark(editor, kind),
                    kind === "comeBack" || is("canMark"),
                  )}
                >
                  <MarkIcon kind={kind} />
                  <span>{name}</span>
                </button>
              );
            })}
          </div>
          <div className="tool-group">
            {cite(seenIn(view).length)}
            {tag(seenIn(view).length + 1)}
            {hasPhoto && photo(seenIn(view).length + 2)}
          </div>
        </>
      ) : (
        <>
          <div className="tool-group">
            {looks.map(({ name, keys, mark, show }, index) => (
              <button
                key={name}
                className="tool"
                aria-label={name}
                {...withKeys(name, keys)}
                aria-pressed={is(mark)}
                {...tool(index, (editor) => editor.commands.toggleMark(mark))}
              >
                {show}
              </button>
            ))}
            <Menu
              className="tool tool-style"
              label={`Style: ${style.name}`}
              tabIndex={current === looks.length ? 0 : -1}
              off={!editable}
              items={items}
            >
              {style.short ?? style.name}
              <Icon name="down" />
            </Menu>
          </div>
          <div className="tool-group">
            {cite(looks.length + 1)}
            {hasTag && tag(looks.length + 2)}
            {hasPhoto && photo(looks.length + 3)}
            <button
              className="tool tool-stop"
              aria-label="Stop here"
              {...withKeys("Stop here", STOP_KEYS)}
              {...tool(looks.length + 2 + Number(hasTag) + Number(hasPhoto), onStop)}
            >
              <MarkIcon kind="comeBack" />
              <span className="tool-name">Stop here</span>
            </button>
          </div>
        </>
      )}
      {listsKeys && (
        <KeyList
          onClose={() => {
            setListsKeys(false);
          }}
        />
      )}
    </div>
  );
}

/** All keys that do something here. */
function KeyList({ onClose }: { onClose: () => void }) {
  const { like, reEdit, comeBack } = kinds;
  const groups: [string, [string, string][]][] = [
    [
      "Text",
      [
        ...looks.map(({ name, keys }): [string, string] => [name, keys]),
        ...styles
          .flat()
          .flatMap(({ name, keys }): [string, string][] =>
            keys === undefined ? [] : [[name, keys]],
          ),
        ["Scene break", SCENE_KEYS],
        ["New line in the same paragraph", "Shift+Enter"],
        ["Cite a source", CITE_KEYS],
        [TAG_NAME, TAG_KEYS],
        [PHOTO_NAME, PHOTO_KEYS],
        ["Undo", "Ctrl+Z"],
        ["Redo", "Ctrl+Shift+Z"],
      ],
    ],
    [
      "Your marks",
      [
        ["Stop here", STOP_KEYS],
        [comeBack.name, comeBack.keys],
        [`${reEdit.name}, in Editing`, reEdit.keys],
        [`${like.name}, in Editing`, like.keys],
      ],
    ],
    [
      "Views",
      views.map(({ view, name, keys }) => [view === "focus" ? `${name}, and back` : name, keys]),
    ],
  ];
  return (
    <Dialog sheet title="Keyboard shortcuts" onClose={onClose}>
      {groups.map(([title, rows]) => (
        <section key={title} className="key-list">
          <h3>{title}</h3>
          <dl>
            {rows.map(([name, keys]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>
                  <kbd>{keysOf(keys)}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Dialog>
  );
}

/** Writing, Editing, or Focus. */
export function ViewSwitch({ view, onView }: { view: View; onView: (view: View) => void }) {
  return (
    <div role="group" aria-label="View" className="views">
      {views.map((one) => (
        <button
          key={one.view}
          type="button"
          className="tool"
          {...withKeys(one.name, one.keys)}
          aria-pressed={one.view === view}
          onMouseDown={stay}
          onClick={() => {
            onView(one.view);
          }}
        >
          {one.name}
        </button>
      ))}
    </div>
  );
}

/** For a device without the keys for it. */
export function UndoButtons({ editor, editable }: Props) {
  const is = useFacts(editor);
  const button = (name: "undo" | "redo", label: string, can: boolean) => (
    <button
      type="button"
      className="tool"
      aria-label={label}
      aria-disabled={!can || undefined}
      onMouseDown={stay}
      onClick={() => {
        if (can) editor?.commands[name]();
      }}
    >
      <Icon name={name} />
    </button>
  );
  return (
    <>
      {button("undo", "Undo", editable && is("canUndo"))}
      {button("redo", "Redo", editable && is("canRedo"))}
    </>
  );
}

export function TextSize() {
  const { textSize, setTextSize } = useViewing();
  const at = textSizes.indexOf(textSize);
  const button = (label: string, to: number, show: ReactNode) => {
    const size = textSizes[to];
    return (
      <button
        type="button"
        className="tool"
        aria-label={label}
        title={label}
        aria-disabled={size === undefined || undefined}
        onMouseDown={stay}
        onClick={() => {
          if (size !== undefined) setTextSize(size);
        }}
      >
        {show}
      </button>
    );
  };
  return (
    <div role="group" aria-label="Text size" className="text-size">
      {button("Smaller text", at - 1, <span className="tool-smaller">A</span>)}
      {button("Larger text", at + 1, <span className="tool-larger">A</span>)}
      <span className="sr-only" role="status">
        {`Text size ${at + 1} of ${textSizes.length}`}
      </span>
    </div>
  );
}

/** All that is over the page in Focus. */
export function FocusBar(props: {
  editable: boolean;
  state: ReactNode;
  onStop: () => void;
  onLeave: () => void;
}) {
  const { editable, state, onStop, onLeave } = props;
  return (
    <div className="focus-bar">
      {state}
      <button
        type="button"
        className="tool"
        {...withKeys("Stop here", STOP_KEYS)}
        aria-disabled={!editable || undefined}
        onMouseDown={stay}
        onClick={onStop}
      >
        <MarkIcon kind="comeBack" />
        Stop here
      </button>
      <button
        type="button"
        className="tool"
        {...withKeys("Leave focus", "Escape")}
        onMouseDown={stay}
        onClick={onLeave}
      >
        Leave focus
      </button>
    </div>
  );
}
