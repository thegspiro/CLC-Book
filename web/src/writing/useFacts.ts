import type { Editor } from "@tiptap/core";
import { redoDepth, undoDepth } from "@tiptap/pm/history";
import { useSyncExternalStore } from "react";
import { listAround, selected } from "./commands";
import { privateKinds, type PrivateKind } from "./kinds";
import { canMark, isMarked } from "./marking";
import { canTag } from "./tags/commands";

/** What the toolbar says about the place where the cursor is. */
export type Fact =
  | "bold"
  | "italic"
  | "section"
  | "topic"
  | "quote"
  | "bullets"
  | "numbers"
  | "canUndo"
  | "canRedo"
  | PrivateKind
  | "canMark"
  | "canTag";

function factsOf(editor: Editor): string {
  const { doc, selection } = editor.state;
  const blocks = selected(doc, selection);
  const all = (is: (block: (typeof blocks)[number]) => boolean) =>
    blocks.length > 0 && blocks.every(is);
  const level = (wanted: number) =>
    all(({ node }) => node.type.name === "heading" && node.attrs.level === wanted);
  const list = listAround(selection)?.node.type.name;
  const facts: Record<Fact, boolean> = {
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    section: level(1),
    topic: level(2),
    quote: all(({ pos }) => doc.resolve(pos).parent.type.name === "blockquote"),
    bullets: list === "bulletList",
    numbers: list === "orderedList",
    comeBack: false,
    reEdit: false,
    like: false,
    canMark: canMark(editor.state, "like"),
    canTag: canTag(editor.state),
    canUndo: undoDepth(editor.state) > 0,
    canRedo: redoDepth(editor.state) > 0,
  };
  for (const kind of privateKinds) facts[kind] = isMarked(editor.state, kind);
  return Object.entries(facts)
    .flatMap(([name, is]) => (is ? [name] : []))
    .join(" ");
}

/** Drawn again only when one of them changes, and not at every key. */
export function useFacts(editor: Editor | null): (fact: Fact) => boolean {
  const facts = useSyncExternalStore(
    (tell) => {
      editor?.on("transaction", tell);
      return () => {
        editor?.off("transaction", tell);
      };
    },
    () => (editor === null || editor.isDestroyed ? "" : factsOf(editor)),
  );
  const set = new Set(facts.split(" "));
  return (fact) => set.has(fact);
}
