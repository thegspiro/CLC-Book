/** The button "Cite", with what a footnote can be. */

import type { Editor } from "@tiptap/core";
import { untilEnterIsUp } from "../../held";
import { Menu, type MenuItem } from "../../ui/Menu";
import { CITE_KEYS } from "../views";
import { notesOf } from "./numbers";

export type Cited = "source" | "needed" | "words";

interface Props {
  editor: Editor | null;
  editable: boolean;
  tabIndex: number;
  onCite: (what: Cited) => void;
}

export function CiteMenu({ editor, editable, tabIndex, onCite }: Props) {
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
    return [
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
    ];
  };
  return (
    <Menu className="tool tool-cite" tabIndex={tabIndex} off={!editable} items={items}>
      Cite
    </Menu>
  );
}
