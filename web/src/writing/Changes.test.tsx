import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Changes } from "./Changes";
import { compare } from "./compare";
import { block, line, photo, words } from "./sampleText";

const doc = (...content: object[]) => block("doc", ...content);
const show = (old: object, now: object) =>
  render(<Changes comparison={compare(old, now)} />).container;

test("a photo is told by its caption, its size, and what became of it", () => {
  const caption = [words("The "), words("old", "italic"), words(" hall")];
  const page = show(
    doc(line(words("a")), photo(1, "one"), photo(2, "two", { caption: [] })),
    doc(photo(3, "three", { size: "half", caption }), line(words("a")), photo(1, "one")),
  );
  const [added, removed] = screen.getAllByRole("group", { name: /^Change \d/ });
  expect(added?.textContent).toBe("+ Added photoPhoto, half as wide as the text: The old hall");
  expect(added?.querySelector("em")?.textContent).toBe("old");
  expect(removed?.textContent).toBe("− Removed photoPhoto, without a caption");
  expect(page.textContent).toContain("Photo, with the caption of the library");
});

test("a photo that was moved is told in both places, and a changed one says what changed", () => {
  const caption = [words("The hall")];
  const rest = [line(words("One paragraph.")), line(words("Another of them."))];
  const page = show(doc(photo(1, "one", { caption }), ...rest), doc(...rest, photo(1, "one")));
  const [left, moved] = page.querySelectorAll(".diff");
  expect(left?.textContent).toBe("← Moved from herePhoto: The hallIt is further down now.");
  expect(moved?.textContent).toContain("→ Moved herePhoto, with the caption of the library");
  expect(moved?.textContent).toContain(
    "The caption was “The hall”, and is that of the library now.",
  );
});

test("photos that did not change are left out by their name", () => {
  const all = [1, 2, 3, 4].map((id) => photo(id, `photo${id}`));
  show(doc(...all, line(words("a"))), doc(...all, line(words("b c"))));
  expect(screen.getByRole("button", { name: "Photos with no change" })).toBeTruthy();
});

test("each photo is there to be seen, small, and one that does not come says so", () => {
  const page = show(
    doc(line(words("a")), photo(1, "one")),
    doc(photo(7, "seven"), line(words("a"))),
  );
  const pictures = () => [...page.querySelectorAll("img")];
  expect(pictures().map((one) => one.getAttribute("src"))).toEqual([
    "/api/photos/7/file/small",
    "/api/photos/1/file/small",
  ]);
  // The words beside it say what it is.
  for (const one of pictures()) expect(one.alt).toBe("");
  fireEvent.error(pictures()[0] as Element);
  expect(pictures()).toHaveLength(1);
  expect(page.textContent).toContain("No picture yet");
});
