/** The button "Cite", with what a footnote can be. */

import type { Editor } from "@tiptap/core";
import { carried, carry } from "../../attached/carried";
import { locatorWords } from "../../attached/words";
import { untilEnterIsUp } from "../../held";
import { useMe } from "../../session";
import { Icon } from "../../ui/Icon";
import { Menu, type MenuItem } from "../../ui/Menu";
import { CITE_KEYS, PHOTO_KEYS } from "../views";
import { footnoteAt, insertFootnote } from "./commands";
import { notesOf } from "./numbers";
import { MOST_PARTS } from "./shape";

/** "more": another source in the footnote that the cursor is at. */
export type Cited = "source" | "more" | "needed" | "words";

interface Props {
  editor: Editor | null;
  editable: boolean;
  tabIndex: number;
  onCite: (what: Cited) => void;
  /** Where a photo is put in from here, for want of room for a button of its own. */
  onPhoto?: () => void;
}

export function CiteMenu({ editor, editable, tabIndex, onCite, onPhoto }: Props) {
  const { user_key } = useMe();
  const items = (): MenuItem[][] => {
    if (editor === null) return [];
    const { doc, selection } = editor.state;
    // Which number it would get, as it stands in the text then.
    const number = notesOf(doc).filter(({ pos }) => pos < selection.to).length + 1;
    const sign = <span className="cite-sign">{number}</span>;
    const choice = (what: Cited) => () => {
      untilEnterIsUp();
      onCite(what);
    };
    const beside = footnoteAt(editor.state);
    const its: MenuItem[] = [];
    if (beside !== null && beside.parts.length < MOST_PARTS) {
      const at = notesOf(doc).find(({ attrs }) => attrs.id === beside.id)?.number ?? number;
      its.push({
        ...{ label: `Add a source to footnote ${at}`, about: "Two or more in the same footnote" },
        ...{ sign: <span className="cite-sign">{at}</span>, onSelect: choice("more") },
      });
    }
    // What was chosen in the text of a source or in a recording, perhaps in another window.
    const place = carried(user_key);
    if (place !== null) {
      const { source_id, locator, title } = place;
      const where = locatorWords(locator);
      its.push({
        label: where === "" ? "Cite what you chose" : `Cite ${where}`,
        ...{ about: `Of “${title}”, as you chose it there`, sign },
        onSelect: () => {
          untilEnterIsUp();
          const part = { type: "source" as const, prefix: "", suffix: "", source_id, locator };
          if (insertFootnote(editor, [part]) !== null) carry(user_key, null);
        },
      });
    }
    return [
      its,
      [
        {
          ...{ label: "Cite a source", about: "A numbered footnote from your source list" },
          ...{ sign, keys: CITE_KEYS, onSelect: choice("source") },
        },
        {
          ...{ label: "Source needed", about: "Hold the place until you find one" },
          sign: <span className="cite-sign cite-sign-needed">?</span>,
          onSelect: choice("needed"),
        },
        {
          ...{ label: "Explanatory note", about: "A numbered footnote in your own words" },
          ...{ sign, onSelect: choice("words") },
        },
      ],
      onPhoto === undefined
        ? []
        : [
            {
              ...{ label: "Photo", about: "One of your photos, below this paragraph" },
              ...{ keys: PHOTO_KEYS, onSelect: onPhoto },
            },
          ],
    ];
  };
  return (
    <Menu className="tool tool-cite" tabIndex={tabIndex} off={!editable} items={items}>
      <Icon name="cite" />
      <span>Cite</span>
    </Menu>
  );
}
