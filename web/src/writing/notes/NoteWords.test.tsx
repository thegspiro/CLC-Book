/** The field for the words of a footnote: typing, pasting, and tagging there. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { expect, test, vi } from "vitest";
import { some, thomas } from "../../subjects/sample";
import { tagsIn } from "../tags/reading";
import type { Stored } from "../sent";
import { NoteWords, type Words } from "./NoteWords";

const { list } = vi.hoisted(() => ({ list: { subjects: [] as unknown[] } }));
vi.mock("../../subjects/SubjectsProvider", () => ({
  useSubjects: () => ({ ...list, error: null, busy: false, reload: () => Promise.resolve(null) }),
}));

const tom = {
  ...{ type: "text", text: "Tom" },
  marks: [
    { type: "tag", attrs: { id: "tom000000000", subject_id: thomas.id, sub: "", listed: true } },
  ],
} as unknown as Words[number];

function show(value: Words, stored: Stored = true) {
  list.subjects = some;
  const onChange = vi.fn(() => stored);
  render(<NoteWords label="Words" editable {...{ value, onChange }} />);
  const field = screen.getByRole("textbox", { name: "Words" });
  const { editor } = field as HTMLElement & { editor: Editor };
  const select = (from: number, to = from) => {
    act(() => {
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)),
      );
    });
  };
  const type = (words: string) => {
    act(() => {
      for (const letter of words) editor.view.dispatch(editor.state.tr.insertText(letter));
    });
  };
  const paste = (words: string) => {
    act(() => void editor.view.pasteText(words));
  };
  /** The words that are tagged, and all of them. */
  const seen = () => {
    let tagged = "";
    editor.state.doc.descendants((node) => {
      if (node.marks.length > 0) tagged += node.text ?? "";
    });
    return [tagged, editor.state.doc.textContent];
  };
  return { editor, onChange, select, type, paste, seen };
}

test("the first letters of words that begin with a tagged name are not tagged", () => {
  const { type, seen } = show([tom, { type: "text", text: " said so" }]);
  type("Old ");
  expect(seen()).toEqual(["Tom", "Old Tom said so"]);
});

test("plain words that are pasted beside a tagged name are not tagged, and inside of it they are", () => {
  const { select, paste, seen } = show([tom]);
  select(4);
  paste(" said\nso");
  expect(seen()).toEqual(["Tom", "Tom said so"]);
  select(1);
  paste("So ");
  expect(seen()).toEqual(["Tom", "So Tom said so"]);
  select(5);
  paste("X\nY");
  expect(seen()).toEqual(["TX Yom", "So TX Yom said so"]);
});

test("typed over, a tag goes with the last of its words", () => {
  const { select, type, seen } = show([tom, { type: "text", text: " said so" }]);
  select(2, 4);
  type("im");
  expect(seen()).toEqual(["Tim", "Tim said so"]);
  select(1, 4);
  type("They");
  expect(seen()).toEqual(["", "They said so"]);
});

test("a tag that the text did not take is not said to be there", () => {
  const { editor, select, onChange } = show([{ type: "text", text: "Tom said so" }], false);
  select(1, 4);
  fireEvent.click(screen.getByRole("button", { name: "Tag" }));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(onChange).toHaveBeenCalledOnce();
  expect(tagsIn(editor.state.doc.content).size).toBe(0);
  expect(screen.getByRole("alert").textContent).toMatch(/nothing was tagged/);
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("nothing is tagged if the words have changed since the dialog was opened", () => {
  const { editor, select } = show([{ type: "text", text: "Tom said so" }]);
  select(1, 4);
  fireEvent.click(screen.getByRole("button", { name: "Tag" }));
  act(() => {
    editor.view.dispatch(editor.state.tr.insertText("Then ", 1));
  });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(tagsIn(editor.state.doc.content).size).toBe(0);
  expect(screen.getByRole("alert").textContent).toMatch(/changed/);
});

test("suggested words stay when something is written beside them, and go when they are changed", () => {
  const attrs = {
    id: "new000000000",
    by: "",
    was: "Tom",
    words: [{ type: "text", text: "Thomas" }],
  };
  const suggested = { type: "text", text: "Tom", marks: [{ type: "suggestion", attrs }] };
  const { editor, type, select, onChange } = show([
    { type: "text", text: "So says " },
    suggested,
  ] as unknown as Words);
  const sent = () => JSON.stringify(onChange.mock.lastCall);
  select(12);
  type(".");
  expect(sent()).toContain('"suggestion"');
  expect(editor.state.doc.textContent).toBe("So says Tom.");
  select(10);
  type("h");
  expect(sent()).not.toContain("suggestion");
  expect(sent()).toContain("So says Thom.");
  act(() => void editor.commands.undo());
  expect(sent()).toContain('"suggestion"');
});

test.each([
  ["moved, it goes along", false, 1],
  ["copied, the original keeps it, and the copy has none", true, 1],
])("suggested words that are dragged: %s", (_, isCopy, count) => {
  const attrs = {
    id: "new000000000",
    by: "",
    was: "Tom",
    words: [{ type: "text", text: "Thomas" }],
  };
  const { editor, select } = show([
    { type: "text", text: "Tom", marks: [{ type: "suggestion", attrs }] },
    { type: "text", text: " said so" },
  ] as unknown as Words);
  const { view } = editor;
  select(1, 4);
  const slice = view.state.selection.content();
  // jsdom knows of no places on the screen, so what is dropped is put there by hand.
  const drop = (event: Event) => {
    view.someProp("handleDOMEvents", (on) => on.drop?.(view, event as DragEvent));
    view.dragging = { slice, move: !isCopy };
    let own = slice;
    view.someProp("transformPasted", (change) => void (own = change(own, view, false)));
    const { tr } = view.state;
    const end = tr.doc.content.size - 1;
    tr.insert(end, own.content.firstChild?.content ?? own.content);
    if (!isCopy) tr.delete(1, 4);
    act(() => {
      view.dispatch(tr.setMeta("uiEvent", "drop"));
    });
  };
  drop(new MouseEvent("drop", { ctrlKey: isCopy }));
  const all = JSON.stringify(editor.state.doc.toJSON());
  expect(editor.state.doc.textContent).toBe(isCopy ? "Tom said soTom" : " said soTom");
  expect(all.match(/"suggestion"/g)).toHaveLength(count);
});
