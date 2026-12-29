import type { ReactNode } from "react";
import type { Run } from "./formatter";

/** Text with its italics and the rest, as the formatter made it. */
export function Runs({ runs }: { runs: Run[] }) {
  return runs.map((run, index) => {
    let words: ReactNode = run.text;
    if (run.small_caps) words = <span className="source-small-caps">{words}</span>;
    if (run.superscript) words = <sup>{words}</sup>;
    if (run.subscript) words = <sub>{words}</sub>;
    if (run.bold) words = <b>{words}</b>;
    if (run.italic) words = <i>{words}</i>;
    return <span key={index}>{words}</span>;
  });
}
