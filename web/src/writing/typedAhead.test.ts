import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { typedAhead } from "./typedAhead";

const path = "/write/12";
let link: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `<a href="${path}">Next</a><a href="/outline">Outline</a><button>Do</button>
    <input><div role="dialog"><button>Yes</button></div>`;
  link = find("a");
  // jsdom cannot go anywhere.
  document.body.addEventListener("click", (event) => {
    event.preventDefault();
  });
});
afterEach(() => {
  typedAhead.left(path);
  typedAhead.cancel();
});

const find = (which: string) => {
  const found = document.querySelector<HTMLElement>(which);
  if (found === null) throw new Error(which);
  return found;
};
/** Whether the page still gets the key. */
function press(key: string, more: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  return (document.activeElement ?? document.body).dispatchEvent(event);
}
const type = (words: string) => {
  for (const one of words) press(one === "\n" ? "Enter" : one);
};

test("nothing is held before a chapter is on its way", () => {
  expect(press("a")).toBe(true);
  expect(typedAhead.words()).toBe("");
});

test("letters, spaces and Enter are held in order, also with the focus on the link", () => {
  link.focus();
  link.click();
  expect(press("a")).toBe(false);
  type("b c\nd");
  expect(typedAhead.words()).toBe("ab c\nd");
});

test("no shortcuts, no other keys, and nothing while composing", () => {
  link.click();
  expect(press("s", { ctrlKey: true })).toBe(true);
  press("c", { metaKey: true });
  press("f", { altKey: true });
  press("ArrowDown");
  press("Backspace");
  press("Enter", { ctrlKey: true });
  press("Enter", { shiftKey: true });
  press("n", { isComposing: true });
  expect(typedAhead.words()).toBe("");
  // Letters that a keyboard makes with these keys.
  press("“", { altKey: true });
  press("@", { ctrlKey: true, altKey: true, modifierAltGraph: true });
  press("A", { shiftKey: true });
  expect(typedAhead.words()).toBe("“@A");
});

test("the Enter that pressed the link does not go on in the text, nor presses it again", () => {
  link.focus();
  link.click();
  expect(press("Enter", { repeat: true })).toBe(false);
  expect(typedAhead.words()).toBe("");
});

test("another field, a dialog, and a control someone went to keep their keys", () => {
  link.click();
  type("ab");
  find("input").focus();
  expect(press("c")).toBe(true);
  expect(typedAhead.words()).toBe("ab");
  link.setAttribute("href", "/write/13");
  link.click();
  find("[role=dialog] button").focus();
  expect(press(" ")).toBe(true);
  expect(press("c")).toBe(true);
  link.click();
  press("Tab");
  find("button").focus();
  expect(press(" ")).toBe(true);
  expect(press("Enter")).toBe(true);
  expect(typedAhead.words()).toBe("");
});

test("a button that was only given the focus back does not get the spaces of a sentence", () => {
  link.click();
  find("button").focus();
  type("a b");
  expect(typedAhead.words()).toBe("a b");
});

test("going to another page drops it, and so does another chapter", () => {
  link.click();
  type("ab");
  find("a[href='/outline']").click();
  expect(typedAhead.words()).toBe("");
  expect(press("c")).toBe(true);
  link.click();
  type("ab");
  link.setAttribute("href", "/write/13");
  link.click();
  expect(typedAhead.words()).toBe("");
});

test("Back to a chapter begins it, and Back to another page ends it", () => {
  history.replaceState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  type("ab");
  expect(typedAhead.words()).toBe("ab");
  history.replaceState(null, "", "/outline");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(typedAhead.words()).toBe("");
});

test("what is held is taken once, and is only for its own chapter", () => {
  link.click();
  type("ab");
  typedAhead.shown("/write/99");
  expect(typedAhead.words()).toBe("");
  typedAhead.left("/write/99");
  link.click();
  typedAhead.shown(path);
  type("ab");
  expect(typedAhead.take()).toBe("ab");
  expect(typedAhead.take()).toBe("");
});

test("where nothing opened, nothing begins, but a sentence that has begun goes on", () => {
  link.click();
  typedAhead.shown(path);
  typedAhead.settle();
  expect(press(" ")).toBe(true);
  expect(press("a")).toBe(true);
  link.click();
  typedAhead.resume();
  type("ab");
  const told = vi.fn();
  const stop = typedAhead.watch(told);
  typedAhead.settle();
  type(" c");
  expect(typedAhead.words()).toBe("ab c");
  expect(told).toHaveBeenCalledTimes(2);
  stop();
  // Such as to mark the words, to copy them.
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(press("d")).toBe(true);
  expect(typedAhead.words()).toBe("ab c");
});

test("a text that is there without the focus gets the next letter, but no space", () => {
  link.click();
  typedAhead.shown(path);
  const put = vi.fn();
  typedAhead.receive(put);
  expect(press(" ")).toBe(true);
  expect(press("a")).toBe(false);
  expect(put.mock.calls).toEqual([["a"]]);
});
