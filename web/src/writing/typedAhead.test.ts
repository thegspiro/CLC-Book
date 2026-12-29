import { beforeEach, expect, test, vi } from "vitest";
import { keepPlace } from "./lastPlace";
import { typedAhead } from "./typedAhead";

const path = "/write/12";
let link: HTMLElement;

beforeEach(() => {
  typedAhead.of("a");
  document.body.innerHTML = `<a href="${path}">Next</a><a href="/outline">Outline</a><button>Do</button>
    <input><div role="dialog"><button>Yes</button></div>`;
  link = find("a");
  // jsdom cannot go anywhere.
  document.body.addEventListener("click", (event) => {
    event.preventDefault();
  });
});
const find = (which: string) => {
  const found = document.querySelector<HTMLElement>(which);
  if (found === null) throw new Error(which);
  return found;
};
/** All that is held for a chapter that is not on the screen: its way is called off for it. */
function onTheWay(): string {
  typedAhead.cancel();
  const all = typedAhead.calledOff();
  for (const one of all) typedAhead.close(one);
  return all.map(({ words }) => words).join("|");
}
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
  expect(onTheWay()).toBe("");
});

test("letters, spaces and Enter are held in order, also with the focus on the link", () => {
  link.focus();
  link.click();
  expect(press("a")).toBe(false);
  type("b c\nd");
  expect(onTheWay()).toBe("ab c\nd");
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
  expect(onTheWay()).toBe("");
  // Letters that a keyboard makes with these keys.
  link.click();
  press("“", { altKey: true });
  press("@", { ctrlKey: true, altKey: true, modifierAltGraph: true });
  press("A", { shiftKey: true });
  expect(onTheWay()).toBe("“@A");
});

test("the Enter that pressed the link does not go on in the text, nor presses it again", () => {
  link.focus();
  link.click();
  expect(press("Enter", { repeat: true })).toBe(false);
  expect(onTheWay()).toBe("");
});

test("another field, a dialog, and a control someone went to keep their keys", () => {
  link.click();
  type("ab");
  find("input").focus();
  expect(press("c")).toBe(true);
  expect(onTheWay()).toBe("ab");
  link.click();
  find("[role=dialog] button").focus();
  expect(press(" ")).toBe(true);
  expect(press("c")).toBe(true);
  link.click();
  press("Tab");
  find("button").focus();
  expect(press(" ")).toBe(true);
  expect(press("Enter")).toBe(true);
  expect(onTheWay()).toBe("");
});

test("a button that was only given the focus back does not get the spaces of a sentence", () => {
  link.click();
  find("button").focus();
  type("a b");
  expect(onTheWay()).toBe("a b");
});

const goTo = (to: string) => {
  link.setAttribute("href", to);
  link.click();
};
const shown = () => typedAhead.calledOff().map(({ path, words }) => [path, words]);

test("going to another page or chapter shows it, and it goes in nowhere by itself later", () => {
  link.click();
  type("ab");
  find("a[href='/outline']").click();
  expect(shown()).toEqual([[path, "ab"]]);
  expect(press("c")).toBe(true);
  goTo("/write/13");
  type("x");
  goTo(path);
  expect(shown()).toEqual([
    [path, "ab"],
    ["/write/13", "x"],
  ]);
  type("cd");
  typedAhead.shown(path, "a");
  expect(typedAhead.words()).toBe("cd");
  expect(shown()).toHaveLength(2);
});

test("a link to the chapter on the screen calls the other one off, and goes on with its own", () => {
  typedAhead.shown("/write/11", "a");
  type("own ");
  goTo(path);
  type("two");
  expect(typedAhead.words()).toBe("own ");
  expect(typedAhead.take()).toBe("own ");
  type("!");
  goTo("/write/11");
  expect(shown()).toEqual([[path, "two!"]]);
  expect(typedAhead.take()).toBe("");
});

test("a chapter that turns out not to open changes nothing for the next", () => {
  typedAhead.shown("/write/11", "a");
  goTo(path);
  typedAhead.settle();
  type("ab");
  expect(onTheWay()).toBe("ab");
});

test("Back to a chapter begins it, and Back to another page ends it", () => {
  history.replaceState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  type("ab");
  history.replaceState(null, "", "/outline");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(press("c")).toBe(true);
  expect(shown()).toEqual([[path, "ab"]]);
});

test("where another screen comes instead of the chapter, it is shown", () => {
  goTo("/write/12");
  type("ab");
  document.body.insertAdjacentHTML("beforeend", "<h1 tabindex='-1'>Outline</h1>");
  find("h1").focus();
  expect(shown()).toEqual([[path, "ab"]]);
});

test("a link to the last chapter is for the one that it is when the link is pressed", () => {
  goTo("/write");
  expect(press("a")).toBe(true); // there is none, so it leads to the outline
  keepPlace("a", { piece: 12, position: 0, revision: 1, size: 2 });
  for (const to of ["/write", "/"]) {
    goTo(to);
    type("ab");
    keepPlace("a", { piece: 13, position: 0, revision: 1, size: 2 });
    typedAhead.shown("/write/13", "a");
    expect(typedAhead.words()).toBe("");
    typedAhead.left("/write/13");
    keepPlace("a", { piece: 12, position: 0, revision: 1, size: 2 });
  }
  expect(shown()).toEqual([
    [path, "ab"],
    [path, "ab"],
  ]);
});

/** As Chromium tells of it without a field: the finished letter comes with the keypress. */
function keypress(key: string) {
  const event = new KeyboardEvent("keypress", { key, bubbles: true, cancelable: true });
  return (document.activeElement ?? document.body).dispatchEvent(event);
}
const release = (key: string) => {
  document.body.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
};

test("the chapter may come on the screen between an accent and its letter", () => {
  link.click();
  press("Dead");
  typedAhead.shown(path, "a");
  expect(press("e")).toBe(true);
  expect(keypress("é")).toBe(false);
  expect(typedAhead.words()).toBe("é");
});

test("what one person typed is not for the next, and waits for them", () => {
  link.click();
  type("ab");
  typedAhead.shown(path, "b");
  expect(typedAhead.words()).toBe("");
  type("x");
  typedAhead.of(null);
  link.click();
  expect(press("n")).toBe(true);
  typedAhead.shown(path, "a");
  expect(typedAhead.words()).toBe("");
  expect(typedAhead.calledOff()).toMatchObject([
    { user: "a", words: "ab" },
    { user: "b", words: "x" },
  ]);
});

test("a letter whose accent was typed first is held as one", () => {
  link.click();
  type("caf");
  press("Dead");
  release("Dead");
  expect(press("e")).toBe(true); // or the browser would not finish it
  expect(keypress("é")).toBe(false);
  release("e");
  type("s ");
  // The browser may make nothing of the two.
  press("Dead");
  press("x");
  release("x");
  press("Dead");
  press("y");
  type("z");
  press("o\u0301");
  expect(onTheWay()).toBe("cafés xyzo\u0301");
});

test("what is held is taken once, and is only for its own chapter", () => {
  link.click();
  type("ab");
  typedAhead.shown("/write/99", "a");
  expect(typedAhead.take()).toBe("");
  typedAhead.left("/write/99");
  link.click();
  type("cd");
  typedAhead.shown(path, "a");
  expect(typedAhead.take()).toBe("cd");
  expect(typedAhead.take()).toBe("");
});

test("where nothing opened, nothing begins, but a sentence that has begun goes on", () => {
  link.click();
  typedAhead.shown(path, "a");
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
  typedAhead.shown(path, "a");
  const put = vi.fn();
  typedAhead.receive(put);
  expect(press(" ")).toBe(true);
  expect(press("a")).toBe(false);
  expect(put.mock.calls).toEqual([["a"]]);
});
