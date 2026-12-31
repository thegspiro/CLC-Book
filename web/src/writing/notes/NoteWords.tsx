/**
 * The words of a footnote, in one paragraph with only bold, italic, tags, and suggestions. A
 * caption is written here too, with bold and italic alone.
 */

import { Editor, Extension, Node } from "@tiptap/core";
import { UndoRedo } from "@tiptap/extensions";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Fragment, Slice, type Node as TextNode } from "@tiptap/pm/model";
import { EditorState, Plugin, TextSelection } from "@tiptap/pm/state";
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { WordsPart } from "../../../../citations/src/types.ts";
import { forReaders, keysOf } from "../../keyNames";
import { anew, notBeside, startBeside } from "../markLook";
import { cleanHtml } from "../paste";
import { written } from "../put";
import { bold, italic, tag, text } from "../schema";
import { LEFT_MS, sentWords, type Stored } from "../sent";
import { suggestionIds } from "../suggestions/repair";
import { suggestion } from "../suggestions/suggestion";
import { inWords } from "../tags/clipboard";
import { canTag, isStill, tagWords, targetOf, type Target } from "../tags/commands";
import { tagsIn } from "../tags/reading";
import { CHANGED, TagDialog, TOO_MANY } from "../tags/TagDialog";
import { newVisit } from "../visits";
import { TAG_KEYS } from "../views";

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

const Keys = Extension.create<{ onTag: () => void; onEnter: () => void }>({
  name: "noteKeys",
  addProseMirrorPlugins: () => [
    anew,
    written,
    new Plugin({
      appendTransaction: (done, _before, state) => {
        const { tr } = state;
        const isWritten = done.some((one) => one.docChanged) && !done.some(isHistoryTransaction);
        if (isWritten) suggestionIds(tr);
        return tr.docChanged ? tr : notBeside(state);
      },
    }),
  ],
  addKeyboardShortcuts() {
    const { editor, options } = this;
    return {
      "Mod-Alt-t": () => {
        options.onTag();
        return true;
      },
      "Mod-b": () => editor.commands.toggleMark("bold"),
      "Mod-i": () => editor.commands.toggleMark("italic"),
      // A footnote is one paragraph.
      Enter: () => {
        options.onEnter();
        return true;
      },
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

/** The same for the same words with the same looks and tags, however they are divided. */
function keyOf(words: Words): string {
  const all: [string, string][] = [];
  for (const { text, marks = [] } of words) {
    const looks = marks.map((mark) => JSON.stringify(mark)).sort();
    const last = all.at(-1);
    if (last?.[1] === looks.join()) last[0] += text;
    else if (text !== "") all.push([text, looks.join()]);
  }
  return JSON.stringify(all);
}

const TAG_GONE = "This text was opened in another place, so nothing was tagged.";

const NOT_TAKEN = "The footnote could not be changed, so nothing was tagged.";

interface Props {
  label: string;
  value: Words;
  editable: boolean;
  /** Empty, it is not there yet, or is gone again. Any other keeps the words that it had. */
  isNew?: boolean;
  /** Only bold and italic, for words that have no tags and no suggestions. */
  onlyLooks?: boolean;
  /** The id of what else is said of it. */
  about?: string | undefined;
  onEnter?: () => void;
  /**
   * Given what tells the words as they are in the field, with a word that is still being composed,
   * and null when the field goes.
   */
  onMade?: (field: { read: () => Words; isComposing: () => boolean } | null) => void;
  /** At every key. Each time the person comes to the field is another visit. */
  onChange: (words: Words, visit: number) => Stored;
}

/** For the words of another part, give it another key. */
export function NoteWords(props: Props) {
  const { label, value, editable, onlyLooks = false, about } = props;
  const id = useId();
  const host = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  /** The words that are kept while there are none in the field. */
  const [kept, setKept] = useState<string | null>(null);
  /** What is being tagged. */
  const [tagging, setTagging] = useState<Target | null>(null);
  const latest = useRef(props);
  /** What is done next is a step of its own to undo in the text. */
  const ownVisit = useRef<(() => void) | null>(null);
  /** Shows what came from elsewhere, once no word is being composed. */
  const showLatest = useRef<(() => void) | null>(null);
  const [sent] = useState(sentWords);
  useLayoutEffect(() => {
    latest.current = props;
  });

  useLayoutEffect(() => {
    const element = host.current;
    if (element === null) return;
    const { value, editable, onlyLooks = false } = latest.current;
    const visit = { is: 0, start: value };
    const onTag = () => {
      if (latest.current.editable && !onlyLooks) setTagging(targetOf(made.state));
    };
    const onEnter = () => latest.current.onEnter?.();
    const made = new Editor({
      element,
      ...{
        content: docOf(value),
        extensions: [
          ...[Doc, Paragraph, text, bold, italic],
          ...(onlyLooks ? [] : [tag, suggestion]),
          Keys.configure({ onTag, onEnter }),
          UndoRedo,
        ],
      },
      ...{ editable, injectCSS: false, enableInputRules: false, enablePasteRules: false },
      editorProps: {
        attributes: {
          ...{ role: "textbox", class: "note-words-text", dir: "auto" },
          // What the key says on a phone.
          ...(latest.current.onEnter && { enterkeyhint: "next" }),
        },
        ...(onlyLooks ? {} : inWords()),
        transformPastedHTML: cleanHtml,
        handlePaste: (view, _, slice) => {
          const tr = view.state.tr.replaceSelection(new Slice(inOne(slice.content), 0, 0));
          view.dispatch(tr.setMeta("paste", true).setMeta("uiEvent", "paste"));
          return true;
        },
      },
    });
    startBeside(made);
    const { onMade } = latest.current;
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
      show(made, latest.current.value, onlyLooks);
      good = made.state;
    };
    showLatest.current = matchText;
    ownVisit.current = () => {
      visit.is = newVisit();
    };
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
    onMade?.({
      read: () => {
        // ProseMirror reads what is composed a moment later, which its types keep to themselves.
        const { domObserver } = made.view as unknown as {
          domObserver: { forceFlush: (always: boolean) => void };
        };
        domObserver.forceFlush(true);
        return read();
      },
      isComposing: () => made.view.composing,
    });
    return () => {
      onMade?.(null);
      setEditor(null);
      clearTimeout(timer);
      showLatest.current = null;
      ownVisit.current = null;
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
    const by = kept === null ? about : id;
    if (by === undefined) dom.removeAttribute("aria-describedby");
    else dom.setAttribute("aria-describedby", by);
  }, [editor, editable, label, kept, id, about]);

  return (
    <div className="note-words">
      {editable && (
        <Looks
          {...{ editor, label }}
          onTag={
            onlyLooks
              ? null
              : () => {
                  if (editor !== null) setTagging(targetOf(editor.state));
                }
          }
        />
      )}
      {tagging !== null && (
        <TagDialog
          title="Tag a person, place, or thing"
          words={tagging.words}
          onClose={() => {
            setTagging(null);
          }}
          onPick={({ id }) => {
            if (editor === null || editor.isDestroyed || !editor.isEditable) return TAG_GONE;
            if (!isStill(editor.state, tagging)) return CHANGED;
            ownVisit.current?.();
            const tag = tagWords(editor, tagging, id);
            if (tag === null) return TOO_MANY;
            ownVisit.current?.();
            // What the text did not take is out of the field again by now.
            if (!tagsIn(editor.state.doc.content).has(tag)) return NOT_TAKEN;
            setTagging(null);
            return null;
          }}
        />
      )}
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
function show(editor: Editor, words: Words, isFromEnd = false): void {
  const { state, view, schema } = editor;
  const doc = schema.nodeFromJSON(docOf(words));
  if (doc.eq(state.doc)) return;
  const { head } = state.selection;
  // What came may stand before what is being typed.
  const from = isFromEnd ? doc.content.size - (state.doc.content.size - head) : head;
  const at = Math.max(0, Math.min(from, doc.content.size));
  const selection = TextSelection.near(doc.resolve(at), -1);
  view.updateState(EditorState.create({ doc, selection, plugins: state.plugins }));
  startBeside(editor);
}

function Looks(props: { editor: Editor | null; label: string; onTag: (() => void) | null }) {
  const { editor, label, onTag } = props;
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
        : [
            ...looks.map(({ mark }) => (editor.isActive(mark) ? mark : "")),
            onTag !== null && canTag(editor.state) ? "canTag" : "",
          ].join(" "),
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
      {onTag !== null && (
        <button
          type="button"
          className="tool tool-tag"
          title={`Tag a person, place, or thing (${keysOf(TAG_KEYS)})`}
          aria-keyshortcuts={forReaders(TAG_KEYS)}
          aria-disabled={!is.split(" ").includes("canTag") || undefined}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            if (is.split(" ").includes("canTag")) onTag();
          }}
        >
          Tag
        </button>
      )}
    </div>
  );
}
