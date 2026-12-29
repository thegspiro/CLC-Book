/** The words of a footnote, in one paragraph with only bold and italic. */

import { Editor, Extension, Node } from "@tiptap/core";
import { UndoRedo } from "@tiptap/extensions";
import { Fragment, Slice, type Node as TextNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { WordsPart } from "../../../../citations/src/types.ts";
import { forReaders, keysOf } from "../../keyNames";
import { cleanHtml } from "../paste";
import { bold, italic, text } from "../schema";
import { LEFT_MS, sentWords, type Stored } from "../sent";
import { newVisit } from "../visits";

export type Words = WordsPart["content"];

const Doc = Node.create({ name: "doc", topNode: true, content: "paragraph+" });
const Paragraph = Node.create({
  name: "paragraph",
  content: "text*",
  parseHTML: () => [{ tag: "p" }],
  renderHTML: () => ["p", 0],
});

/** What several paragraphs have, in one. */
function inOne(nodes: Fragment): Fragment {
  const words: TextNode[] = [];
  nodes.descendants((node) => {
    if (node.isText) words.push(node);
    else if (node.isTextblock && words.length > 0) words.push(node.type.schema.text(" "));
    return true;
  });
  return Fragment.from(words);
}

const Keys = Extension.create({
  name: "noteKeys",
  addKeyboardShortcuts() {
    const { editor } = this;
    return {
      "Mod-b": () => editor.commands.toggleMark("bold"),
      "Mod-i": () => editor.commands.toggleMark("italic"),
      // A footnote is one paragraph.
      Enter: () => true,
      "Shift-Enter": () => true,
      "Mod-Enter": () => true,
    };
  },
});

const looks = [
  { name: "Bold", keys: "Ctrl+B", mark: "bold", show: <span className="tool-bold">B</span> },
  { name: "Italic", keys: "Ctrl+I", mark: "italic", show: <span className="tool-italic">I</span> },
] as const;

const wordsOf = (words: Words) => words.map(({ text }) => text).join("");
const isEmpty = (words: Words) => wordsOf(words).trim() === "";
const docOf = (words: Words) => ({ type: "doc", content: [{ type: "paragraph", content: words }] });

/** The same for the same words with the same looks, however they are divided. */
function keyOf(words: Words): string {
  const all: [string, string][] = [];
  for (const { text, marks = [] } of words) {
    const looks = marks.map(({ type }) => type).sort();
    const last = all.at(-1);
    if (last?.[1] === looks.join()) last[0] += text;
    else if (text !== "") all.push([text, looks.join()]);
  }
  return JSON.stringify(all);
}

interface Props {
  label: string;
  value: Words;
  editable: boolean;
  /** Empty, it is not there yet, or is gone again. Any other keeps the words that it had. */
  isNew?: boolean;
  /** At every key. Each time the person comes to the field is another visit. */
  onChange: (words: Words, visit: number) => Stored;
}

/** For the words of another part, give it another key. */
export function NoteWords(props: Props) {
  const { label, value, editable } = props;
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  /** The words that are kept while there are none in the field. */
  const [kept, setKept] = useState<string | null>(null);
  const latest = useRef(props);
  /** Shows what came from elsewhere, once no word is being composed. */
  const showLatest = useRef<(() => void) | null>(null);
  const [sent] = useState(sentWords);
  useLayoutEffect(() => {
    latest.current = props;
  });

  useLayoutEffect(() => {
    const element = host.current;
    if (element === null) return;
    const { value, editable } = latest.current;
    const visit = { is: 0, start: value };
    const made = new Editor({
      element,
      ...{
        content: docOf(value),
        extensions: [Doc, Paragraph, text, bold, italic, Keys, UndoRedo],
      },
      ...{ editable, injectCSS: false, enableInputRules: false, enablePasteRules: false },
      editorProps: {
        attributes: { role: "textbox", class: "note-words-text", dir: "auto" },
        transformPastedHTML: cleanHtml,
        handlePaste: (view, _, slice) => {
          view.dispatch(view.state.tr.replaceSelection(new Slice(inOne(slice.content), 0, 0)));
          return true;
        },
      },
    });
    const read = (): Words => (inOne(made.state.doc.content).toJSON() as Words | null) ?? [];
    /** With what is in the text, and the cursor where it was then. */
    let good = made.state;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waits = false;
    const matchText = () => {
      clearTimeout(timer);
      waits = made.view.composing;
      if (waits) {
        timer = setTimeout(matchText, LEFT_MS);
        return;
      }
      sent.clear();
      setKept(null);
      show(made, latest.current.value);
      good = made.state;
    };
    showLatest.current = matchText;
    made.on("transaction", ({ transaction }) => {
      if (!transaction.docChanged && !sent.isAhead()) good = made.state;
    });
    made.on("focus", () => {
      visit.is = newVisit();
      if (!waits) sent.clear();
      visit.start = latest.current.value;
    });
    made.on("update", () => {
      // The word that is composed now is shown until it is done, and what came is shown then.
      if (waits) return;
      const { isNew = false, onChange } = latest.current;
      const words = read();
      const stays = isEmpty(words) && !isNew;
      const stored = onChange(stays ? visit.start : words, visit.is);
      if (stored === false) {
        made.view.updateState(good);
        return;
      }
      if (stored === true) good = made.state;
      sent.add(keyOf(stays ? visit.start : words), stored);
      setKept(stays ? wordsOf(visit.start) : null);
    });
    made.on("blur", () => {
      const { isNew = false } = latest.current;
      // What was undone before the text had told of it was never told at all.
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!made.isFocused && !sent.isAhead()) matchText();
      }, LEFT_MS);
      if (!isEmpty(read()) || isNew) return;
      show(made, visit.start);
      good = made.state;
      setKept(null);
    });
    setEditor(made);
    return () => {
      setEditor(null);
      clearTimeout(timer);
      showLatest.current = null;
      made.destroy();
    };
  }, [sent]);

  // What comes from elsewhere, such as undo in the text, also while the cursor is in it.
  const now = keyOf(value);
  useLayoutEffect(() => {
    if (editor === null) return;
    const isOwn = sent.isOwn(now);
    if (!editor.isFocused || !(isOwn || sent.isAhead())) showLatest.current?.();
  }, [editor, now, sent]);
  useLayoutEffect(() => {
    if (editor === null) return;
    if (editor.options.editable !== editable) editor.setEditable(editable, false);
    const { dom } = editor.view;
    dom.setAttribute("aria-label", label);
    if (editable) dom.removeAttribute("aria-readonly");
    else dom.setAttribute("aria-readonly", "true");
    if (kept === null) dom.removeAttribute("aria-describedby");
    else dom.setAttribute("aria-describedby", id);
  }, [editor, editable, label, kept, id]);

  return (
    <div className="note-words">
      {editable && <Looks editor={editor} label={label} />}
      <div ref={host} />
      {kept !== null && (
        <p id={id} role="alert" className="field-error">
          {`A footnote cannot be empty. Until you write something here, it stays “${kept}”`}
        </p>
      )}
    </div>
  );
}

/**
 * That is no change of the person's, so it is none to undo here. Nor is anything before it, as
 * that would bring back in the field what is gone from the text.
 */
function show(editor: Editor, words: Words): void {
  const { state, view, schema } = editor;
  const doc = schema.nodeFromJSON(docOf(words));
  if (doc.eq(state.doc)) return;
  const at = Math.min(state.selection.head, doc.content.size);
  const selection = TextSelection.near(doc.resolve(at), -1);
  view.updateState(EditorState.create({ doc, selection, plugins: state.plugins }));
}

function Looks({ editor, label }: { editor: Editor | null; label: string }) {
  const is = useSyncExternalStore(
    (tell) => {
      editor?.on("transaction", tell);
      return () => {
        editor?.off("transaction", tell);
      };
    },
    () =>
      editor === null || editor.isDestroyed
        ? ""
        : looks.map(({ mark }) => (editor.isActive(mark) ? mark : "")).join(" "),
  );
  return (
    <div role="group" aria-label={`Look of: ${label}`} className="note-words-looks">
      {looks.map(({ name, keys, mark, show }) => (
        <button
          key={name}
          type="button"
          className="tool"
          aria-label={name}
          title={`${name} (${keysOf(keys)})`}
          aria-keyshortcuts={forReaders(keys)}
          aria-pressed={is.split(" ").includes(mark)}
          // So that a press leaves the cursor, and the keys of a phone, where they are.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            editor?.chain().focus(undefined, { scrollIntoView: false }).toggleMark(mark).run();
          }}
        >
          {show}
        </button>
      ))}
    </div>
  );
}
