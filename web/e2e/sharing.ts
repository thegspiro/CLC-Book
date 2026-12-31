import type { Page } from "@playwright/test";
import {
  block,
  cited,
  footnote,
  heading,
  line,
  needed,
  said,
  words,
} from "../src/writing/sampleText";
import { smallBook, writeBook } from "./books";
import { addPeople } from "./people";
import { addSources } from "./sources";

/** A made-up chapter with somebody in it who has a published name, and what the server is told. */

export const tagged = (text: string, id: string, subject_id: number) => ({
  ...{ type: "text", text },
  marks: [{ type: "tag", attrs: { id: id.padEnd(12, "0"), subject_id, sub: "", listed: true } }],
});

export const HALL = 3;
export const HOME = "home".padEnd(12, "0");

/** Sends what the screen sends. */
export async function send<T>(page: Page, path: string, data: object): Promise<T> {
  const response = await page.request.post(`/api${path}`, {
    data,
    headers: { Origin: new URL(page.url()).origin },
  });
  if (!response.ok()) throw new Error(await response.text());
  return (response.status() === 204 ? null : await response.json()) as T;
}

/** The small book, with a chapter in which one name is changed, one is not tagged, and one is real. */
export async function writeNames(page: Page, database: string): Promise<{ thomas: number }> {
  const [thomas = 0, ruth = 0] = await addPeople(page, [
    {
      ...{ kind: "person", name: "Avery, Thomas", published: "Hale, Bertram" },
      others: [{ name: "Tom", points: true, published: "Bert" }],
    },
    { kind: "person", name: "Ellison, Ruth" },
  ]);
  const [hall = 0] = await addSources(page, [
    {
      kind: "book",
      fields: {
        author: [{ given: "Cora", family: "Lind" }],
        title: "Rooms for Rent",
        publisher: "Harbor Press",
        issued: { "date-parts": [[1988]] },
      },
    },
  ]);
  const text = block(
    "doc",
    line(
      words("On a wet Sunday in October, eleven people carried folding chairs into a hall. "),
      tagged("Tom", "tom", thomas),
      words(" had borrowed a piano, and "),
      tagged("Ruth Ellison", "ruth", ruth),
      words(" spent the first hour tuning it."),
      footnote("tuned", cited(hall, "12")),
    ),
    line(
      words("Nobody asked Thomas Avery who had paid for it."),
      footnote("paid", said(words("The receipt was never found."))),
      needed("needed", "Ask his sister"),
    ),
    heading(1, "Finding a home", "home"),
    line(words("In spring they moved. They looked at four houses, and took the fifth.")),
  );
  await writeBook(
    database,
    smallBook.map((piece) =>
      piece.id === HALL ? { ...piece, text, words: 60, sections: [] } : piece,
    ),
  );
  return { thomas };
}

interface Preview {
  digest: string;
  problems: { key: string }[];
}
interface Listed {
  parts: { slug: string; piece_id: number; heading_id: string | null }[];
}

/** Publishes it with all that is told ticked. Returns the end of its address. */
export async function publish(
  page: Page,
  piece_id: number,
  heading_id: string | null,
  audience: "guests" | "public",
): Promise<string> {
  const part = { piece_id, heading_id, audience };
  const { digest, problems } = await send<Preview>(page, "/sharing/preview", part);
  const fine = problems.map(({ key }) => key);
  const { parts } = await send<Listed>(page, "/sharing/publish", { ...part, digest, fine });
  const own = parts.find((one) => one.piece_id === piece_id && one.heading_id === heading_id);
  if (own === undefined) throw new Error("it is not in the list");
  return own.slug;
}

export const addPassword = async (page: Page, label: string, password: string) =>
  (await send<{ id: number }>(page, "/sharing/passwords", { label, password })).id;

export const looks = ["light", "dark", "contrast"] as const;
export const wearing = (page: Page, look: string) =>
  page.evaluate((one) => {
    document.documentElement.dataset.scheme = one;
  }, look);
