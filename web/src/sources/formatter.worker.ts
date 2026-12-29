/** Puts footnotes in their printed form beside the page, as many of them take seconds. */

import { loadFormatter } from "../../../citations/src/index.ts";
import type { Answer, Ask } from "./beside";

const page = self as unknown as {
  onmessage: (event: MessageEvent<Ask>) => void;
  postMessage: (answer: Answer) => void;
};
let sources: NonNullable<Ask["sources"]> = [];

page.onmessage = ({ data }) => {
  const { ask, edition, notes } = data;
  sources = data.sources ?? sources;
  const all = sources;
  loadFormatter(edition)
    .then((formatter) => {
      page.postMessage({ ask, made: formatter.chapter(notes, all) });
    })
    .catch((error: unknown) => {
      page.postMessage({ ask, made: null, why: String(error) });
    });
};
page.postMessage({ ask: 0, made: null });
