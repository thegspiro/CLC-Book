import { memo, useLayoutEffect, useRef } from "react";
import { Link } from "react-router";
import { Icon } from "../ui/Icon";
import { addressOf, titled, type Row } from "./tree";

interface Props {
  rows: Row[];
  /** The row the cursor is in. */
  current: string;
  /** The piece that is open. */
  piece: number;
  /** Opens or closes the sections of a chapter. */
  onFold: (piece: number) => void;
}

/** The whole book, to go anywhere in it. The open piece shows its sections as they are typed. */
export const ChapterList = memo(function ChapterList({ rows, current, piece, onFold }: Props) {
  const list = useRef<HTMLUListElement>(null);
  // Keeps the row in sight by scrolling the list alone, and not the page.
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>("[data-current]");
    const pane = list.current?.closest<HTMLElement>("[data-scrolls]");
    if (!row || !pane) return;
    const [at, around] = [row.getBoundingClientRect(), pane.getBoundingClientRect()];
    if (at.top < around.top + 8) pane.scrollTop -= around.top + 8 - at.top;
    else if (at.bottom > around.bottom - 8) pane.scrollTop += at.bottom - around.bottom + 8;
  }, [current]);
  const starts = (row: Row, index: number) =>
    (row.shelf === "loose" || row.shelf === "aside") && rows[index - 1]?.shelf !== row.shelf;
  return (
    <ul ref={list} className="chapters">
      {rows.map((row, index) => {
        const { type, number, shelf } = row;
        const name = titled(row.title);
        const isHere = row.key === current;
        const look = ["chapter-row", `chapter-${type}`, `chapter-depth-${row.depth}`];
        return [
          starts(row, index) && (
            <li key={shelf} className="chapters-name">
              <h3>{shelf === "loose" ? "Loose pieces" : "Set aside"}</h3>
            </li>
          ),
          <li key={row.key} className={look.join(" ")} data-current={isHere || undefined}>
            {type === "part" ? (
              <span className="chapter-title" dir="auto">
                {name}
              </span>
            ) : (
              <Link
                className="chapter-title"
                dir="auto"
                to={addressOf(row.item)}
                aria-current={isHere ? "location" : row.key === `${piece}` ? "page" : undefined}
              >
                {number !== null && `${number}. `}
                {name}
              </Link>
            )}
            {row.sections > 0 && (
              <button
                type="button"
                className="tool chapter-fold"
                aria-expanded={!row.folded}
                aria-label={`Sections in ${name}`}
                onClick={() => {
                  onFold(row.item.piece_id);
                }}
              >
                <Icon name={row.folded ? "right" : "down"} />
              </button>
            )}
          </li>,
        ];
      })}
    </ul>
  );
});
