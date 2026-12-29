import { Extension } from "@tiptap/core";
import { isApple } from "../keyNames";
import {
  addSceneBreak,
  backspace,
  enter,
  forwardDelete,
  indent,
  pastStop,
  toggleHeading,
  toggleList,
  toggleQuote,
} from "./commands";

/**
 * Words turn into nothing else while they are typed: "1. " stays "1. ", and quotes stay straight.
 * All that changes how a text looks is a button or one of these keys.
 */
export const Keys = Extension.create({
  name: "keys",
  priority: 200, // before what the editor does by itself
  addKeyboardShortcuts() {
    const { editor } = this;
    const run = (command: typeof backspace) => () =>
      command(editor.state, editor.view.dispatch, editor.view);
    return {
      "Mod-b": () => editor.commands.toggleMark("bold"),
      "Mod-i": () => editor.commands.toggleMark("italic"),
      "Mod-Alt-1": () => toggleHeading(editor, 1),
      "Mod-Alt-2": () => toggleHeading(editor, 2),
      "Mod-Shift-7": () => toggleList(editor, "orderedList"),
      "Mod-Shift-8": () => toggleList(editor, "bulletList"),
      "Mod-Shift-9": () => toggleQuote(editor),
      "Mod-Shift-Enter": () => addSceneBreak(editor),
      "Shift-Enter": () => editor.commands.insertContent({ type: "hardBreak" }),
      Enter: () => enter(editor),
      Tab: run(indent(1)),
      "Shift-Tab": run(indent(-1)),
      Backspace: () => run(pastStop(-1))() || run(backspace)(),
      "Shift-Backspace": () => run(pastStop(-1))() || run(backspace)(),
      Delete: () => run(pastStop(1))() || run(forwardDelete)(),
      // The same for a whole word or line. With something selected Shift-Delete cuts it.
      ...Object.fromEntries(
        ["Mod", "Alt", "Mod-Shift", "Alt-Shift", "Mod-Alt"].flatMap((held) => [
          [`${held}-Backspace`, run(pastStop(-1))],
          [`${held}-Delete`, run(pastStop(1))],
        ]),
      ),
      "Shift-Delete": run(pastStop(1)),
      // A Mac has letters for them too.
      ...(isApple && { "Ctrl-h": run(pastStop(-1)), "Ctrl-d": run(pastStop(1)) }),
    };
  },
});
