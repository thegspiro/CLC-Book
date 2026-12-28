import type { Editor } from "@tiptap/core";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { textSizes, useViewing } from "../viewing/viewing";
import { addSceneBreak, toggleHeading, toggleList, toggleQuote } from "./commands";
import { useFacts, type Fact } from "./useFacts";

const isApple = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** As it is written on the keys: "Ctrl+B", or "⌘B". */
const keysOf = (keys: string) =>
  isApple ? keys.replace("Ctrl+", "⌘").replace("Alt+", "⌥").replace("Shift+", "⇧") : keys;
const forReaders = (keys: string) => keys.replace("Ctrl", isApple ? "Meta" : "Control");

interface Tool {
  name: string;
  keys: string;
  fact?: Fact;
  show: ReactNode;
  run: (editor: Editor) => unknown;
}

const tools: Tool[] = [
  {
    ...{ name: "Bold", keys: "Ctrl+B", fact: "bold", show: <span className="tool-bold">B</span> },
    run: (editor) => editor.commands.toggleMark("bold"),
  },
  {
    ...{ name: "Italic", keys: "Ctrl+I", fact: "italic" },
    show: <span className="tool-italic">I</span>,
    run: (editor) => editor.commands.toggleMark("italic"),
  },
  {
    ...{ name: "Section", keys: "Ctrl+Alt+1", fact: "section", show: "Section" },
    run: (editor) => toggleHeading(editor, 1),
  },
  {
    ...{ name: "Topic", keys: "Ctrl+Alt+2", fact: "topic", show: "Topic" },
    run: (editor) => toggleHeading(editor, 2),
  },
  {
    ...{ name: "Quote", keys: "Ctrl+Shift+9", fact: "quote", show: <Icon name="quote" /> },
    run: toggleQuote,
  },
  {
    ...{ name: "Bulleted list", keys: "Ctrl+Shift+8", fact: "bullets" },
    show: <Icon name="bullets" />,
    run: (editor) => toggleList(editor, "bulletList"),
  },
  {
    ...{ name: "Numbered list", keys: "Ctrl+Shift+7", fact: "numbers" },
    show: <Icon name="numbers" />,
    run: (editor) => toggleList(editor, "orderedList"),
  },
  {
    ...{ name: "Scene break", keys: "Ctrl+Shift+Enter", show: <Icon name="scene" /> },
    run: addSceneBreak,
  },
];

/** So that a press leaves the cursor, and the keys of a phone, where they are. */
const stay = (event: { preventDefault: () => void }) => {
  event.preventDefault();
};

interface Props {
  editor: Editor | null;
  editable: boolean;
}

/** One stop for the Tab key. The arrows go from button to button, and Escape to the text. */
export function Toolbar({ editor, editable }: Props) {
  const is = useFacts(editor);
  const [current, setCurrent] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const { key } = event;
    if (key === "Escape") {
      editor?.view.focus();
      return;
    }
    const last = tools.length - 1;
    const to = {
      ArrowRight: current === last ? 0 : current + 1,
      ArrowLeft: current === 0 ? last : current - 1,
      Home: 0,
      End: last,
    }[key];
    if (to === undefined) return;
    event.preventDefault();
    setCurrent(to);
    bar.current?.querySelectorAll("button")[to]?.focus();
  };
  return (
    <div ref={bar} role="toolbar" aria-label="Text" className="toolbar" onKeyDown={onKeyDown}>
      {tools.map(({ name, keys, fact, show, run }, index) => (
        <button
          key={name}
          type="button"
          className="tool"
          aria-label={typeof show === "string" ? undefined : name}
          title={`${name} (${keysOf(keys)})`}
          aria-keyshortcuts={forReaders(keys)}
          aria-pressed={fact === undefined ? undefined : is(fact)}
          aria-disabled={!editable || undefined}
          tabIndex={index === current ? 0 : -1}
          onMouseDown={stay}
          onFocus={() => {
            setCurrent(index);
          }}
          onClick={() => {
            if (editable && editor !== null) run(editor);
          }}
        >
          {show}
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
