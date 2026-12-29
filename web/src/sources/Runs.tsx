import type { ReactNode } from "react";

interface Look {
  text: string;
  small_caps?: boolean;
  superscript?: boolean;
  subscript?: boolean;
  bold?: boolean;
  italic?: boolean;
}

/** Text with its italics and the rest, as the formatter made it. */
export function Runs({ runs }: { runs: readonly Look[] }) {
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
