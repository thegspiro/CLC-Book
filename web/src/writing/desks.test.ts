import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { createDesks, NOT_SAVED, type Desk, type Desks } from "./desks";
import { memoryDrafts, type Draft } from "./drafts";
import type { Locks } from "./locks";
import { ModelServer } from "./modelServer";
import type { Doc } from "./types";

type Words = { type: "doc"; words: string[] };
const doc = (...words: string[]): Words => ({ type: "doc", words });
const wordsOf = (text: Doc) => (text as Words).words;

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const never = () => new Promise<never>(() => undefined);

/** A browser: its drafts and locks, who is signed in, and how good its connection is. */
class Browser {
  readonly drafts = memoryDrafts();
  readonly held = new Map<string, Tab>();
  /** How the storage is: "full" can still be read, and "hangs" never answers. */
  disk: "works" | "full" | "fails" | "hangs" = "works";
  /** The other one, for the last words of a page that closes. */
  hasLast = true;
  user: number | null = 1;
  online = true;
  /** What happens to the next requests, by default nothing. */
  fate: () => "arrives" | "is lost" | "loses its answer" | "is refused" = () => "arrives";
  delay: () => number = () => 5;
  constructor(
    readonly server: ModelServer,
    readonly name: string,
  ) {}
}

/** A window of it, with the same work behind it as the real one has. */
class Tab {
  alive = true;
  isReplaced = false;
  readonly desks: Desks;
  desk: Desk | null = null;
  back: number | null = null;
  /** Leaving, or going to a piece, ends the visit before it, which may still wait for its desk. */
  private visits = 0;
  constructor(
    readonly browser: Browser,
    readonly user = 1,
    /** What only the window has, which stays when its page is made anew. */
    readonly onlyHere = new Map<string, Draft>(),
    readonly before: Tab | null = null,
  ) {
    const { server, drafts, held, name } = browser;
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          if (this.alive) resolve();
        }, ms);
      });
    const ask = async <T>(work: (user: number) => T): Promise<T> => {
      const fate = browser.online ? browser.fate() : "is lost";
      if (fate === "is lost") {
        await wait(browser.delay());
        throw new ApiError(0, "offline");
      }
      // Once it is on its way it arrives, whatever becomes of the window.
      const answer = await new Promise<{ is: T } | { not: unknown }>((resolve) => {
        setTimeout(() => {
          try {
            if (fate === "is refused") throw new ApiError(503, "unavailable");
            if (browser.user === null) throw new ApiError(401, "not_signed_in");
            resolve({ is: work(browser.user) });
          } catch (cause) {
            resolve({ not: cause });
          }
        }, browser.delay());
      });
      await wait(browser.delay());
      if (!this.alive) return never();
      if (fate === "loses its answer") throw new ApiError(0, "offline");
      if ("not" in answer) throw answer.not;
      return answer.is;
    };
    const stored = async <T>(work: () => Promise<T>, writes = false): Promise<T> => {
      if (!this.alive) return never();
      // It takes its time, and a window that closes meanwhile takes it along.
      await wait(10);
      const { disk } = browser;
      if (disk === "hangs") await wait(5_000);
      if (disk === "works" || (disk === "full" && !writes)) return work();
      throw new Error(disk);
    };
    const locks: Locks = {
      hold: (id) => {
        held.set(id, this);
        return Promise.resolve(() => held.delete(id));
      },
      claim: async (id, ms) => {
        for (let waited = 0; ; waited += 100) {
          if (held.get(id)?.alive !== true) break;
          if (waited >= ms) return null;
          await wait(100);
        }
        held.set(id, this);
        return () => held.delete(id);
      },
    };
    this.desks = createDesks({
      ...{ user: `user ${user}`, device: name, locks, canShow: () => true },
      isEmpty: (text) => wordsOf(text).length === 0,
      signedOut: () => undefined,
      server: {
        open: (id, device, take) => ask((who) => server.open(who, id, device, take)),
        read: (id) => ask((who) => server.read(who, id)),
        save: (id, token, revision, text) =>
          ask((who) => server.save(who, id, token, revision, text)),
        leave: (id, token) =>
          ask((who) => {
            server.leave(who, id, token);
          }),
        setAside: (id, text) =>
          ask((who) => {
            if (who !== user) throw new ApiError(401, "other_person");
            return server.setAside(who, id, text);
          }),
      },
      drafts: {
        put: (draft) => stored(() => drafts.put(structuredClone(draft)), true),
        putNow: (draft) => browser.hasLast && drafts.putNow(draft),
        remove: (id, count) => stored(() => drafts.remove(id, count)),
        replace: (old, draft) => stored(() => drafts.replace(old, draft), true),
        of: async (who) => {
          try {
            return await stored(() => drafts.of(who));
          } catch {
            const last = [...drafts.last.values()].filter((one) => one.user === who);
            return { drafts: browser.hasLast ? last : [], isAll: false };
          }
        },
      },
      onlyHere,
      clock: {
        now: () => Date.now(),
        after: (ms, work) => {
          const timer = setTimeout(() => {
            if (this.alive) work();
          }, ms);
          return () => {
            clearTimeout(timer);
          };
        },
      },
    });
  }

  async open(id: number, take = false): Promise<string> {
    try {
      const visit = ++this.visits;
      const screen = { watch: () => undefined, isGone: () => this.visits !== visit };
      const { desk, back } = await this.desks.open(id, take, screen);
      if (screen.isGone()) {
        // Unless another visit has it by now.
        if (desk.watcher !== null && desk.watcher !== screen.watch) return "gone";
        desk.watcher = null;
        void this.desks.close(desk);
        return "gone";
      }
      if (desk.watcher !== screen.watch) throw new Error("someone else has it");
      this.desk = desk;
      this.back = back;
      return "open";
    } catch (cause) {
      return (cause as ApiError).code;
    }
  }
  type(word: string): void {
    const { desk } = this;
    if (desk === null) throw new Error("nothing is open");
    const text = doc(...wordsOf(desk.read()), word);
    desk.changed(() => text);
  }
  text = () => wordsOf(this.desk?.read() ?? doc());
  state = () => this.desk?.saver.state();
  /** To another page of the app. */
  leave(): Promise<void> {
    this.visits += 1;
    const { desk } = this;
    this.desk = null;
    if (desk === null) return Promise.resolve();
    desk.watcher = null;
    return this.desks.close(desk);
  }
  /** With or without the time to say goodbye. */
  close(suddenly = false): void {
    if (!suddenly) this.desks.hidden(true);
    this.alive = false;
    this.before?.close(true);
  }
  /** The page is taken away and made anew in the same window. */
  renew(user = this.user): Tab {
    this.isReplaced = true;
    this.desk = null;
    void this.desks.stop();
    return new Tab(this.browser, user, this.onlyHere, this);
  }
}

let server: ModelServer;
let browser: Browser;
beforeEach(() => {
  vi.useFakeTimers();
  server = new ModelServer();
  server.add(1, doc("one"));
  server.add(2, doc("two"));
  browser = new Browser(server, "Chrome on Windows");
});
afterEach(() => {
  vi.useRealTimers();
});
/** Lets the time go until it is done. */
async function done<T>(work: Promise<T>): Promise<T> {
  let result: { is: T } | undefined;
  void work.then((is) => (result = { is }));
  for (let at = 0; result === undefined && at < 30_000; at++) await pass(20);
  if (result === undefined) throw new Error("it never ends");
  return result.is;
}
const textOf = (id: number) => wordsOf(server.rows.get(id)?.text ?? doc());

/** Types while there is no connection, and is gone. */
async function unsentWords(...words: string[]) {
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.online = false;
  for (const word of words) tab.type(word);
  await pass(4000);
  tab.close();
  browser.online = true;
  return tab;
}

test("closed with no connection: opened again, the words are back and sent", async () => {
  await unsentWords("a", "b");
  expect(browser.drafts.all.size).toBe(1);
  const then = Date.now();
  await pass(3 * 86_400_000);
  const tab = new Tab(browser);
  expect(await done(tab.open(1))).toBe("open");
  expect(tab.text()).toEqual(["one", "a", "b"]);
  expect(tab.back).toBeLessThanOrEqual(then - 4000);
  await pass(1000);
  expect(textOf(1)).toEqual(["one", "a", "b"]);
  expect(browser.drafts.all.size).toBe(0);
  expect(tab.desks.news().offers).toEqual([]);
});

test("sent in the background just before it is opened: it is said all the same, and once", async () => {
  await unsentWords("a");
  const tab = new Tab(browser);
  tab.desks.run();
  await pass(5_000);
  expect(textOf(1)).toEqual(["one", "a"]);
  await done(tab.open(1));
  expect(tab.back).not.toBeNull();
  await done(tab.leave());
  await done(tab.open(1));
  expect(tab.back).toBeNull();
});

test("also at once after a crash, while the server still counts it as open", async () => {
  await unsentWords("a");
  const tab = new Tab(browser);
  expect(await done(tab.open(1))).toBe("open");
  expect(tab.text()).toEqual(["one", "a"]);
});

test("and when the save had arrived, but not its answer, before more was typed", async () => {
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.fate = () => "loses its answer";
  tab.type("a");
  await pass(2500);
  tab.type("b");
  await pass(400);
  tab.close(true);
  browser.fate = () => "arrives";
  expect(textOf(1)).toEqual(["one", "a"]);
  const again = new Tab(browser);
  await done(again.open(1));
  expect(again.text()).toEqual(["one", "a", "b"]);
  expect(server.versions).toEqual([]);
});

test("changed since: the words are an earlier version, the server's text is shown, and it is said", async () => {
  await unsentWords("a");
  server.outlineChanges(1, 1, () => doc("moved"));
  const tab = new Tab(browser);
  await done(tab.open(1));
  expect(tab.text()).toEqual(["moved"]);
  expect(tab.back).toBeNull();
  expect(server.versions.map(({ text }) => wordsOf(text))).toEqual([["one", "a"]]);
  expect(tab.desks.news().offers).toMatchObject([{ piece: 1, why: "changed_since" }]);
  expect(tab.desks.news().offers[0]?.version).not.toBeNull();
  expect(browser.drafts.all.size).toBe(0);
});

test("open on another device, and not changed: the words wait, and Continue here puts them in", async () => {
  await unsentWords("a");
  const other = new Tab(new Browser(server, "Safari on iPad"));
  await done(other.open(1, true));
  const tab = new Tab(browser);
  expect(await done(tab.open(1))).toBe("open_elsewhere");
  expect(tab.desks.news().waiting).toMatchObject([{ piece: 1, held: true }]);
  expect(await done(tab.open(1, true))).toBe("open");
  expect(tab.text()).toEqual(["one", "a"]);
  expect(tab.back).not.toBeNull();
  await pass(1000);
  expect(textOf(1)).toEqual(["one", "a"]);
  expect(browser.drafts.all.size).toBe(0);
  expect(tab.desks.news().waiting).toEqual([]);
});

test("drafts of other pieces are sent in the background, and those that cannot be are offered", async () => {
  for (const id of [1, 2]) {
    const tab = new Tab(browser);
    await done(tab.open(id));
    browser.online = false;
    tab.type(`for ${id}`);
    await pass(3000);
    tab.close();
    browser.online = true;
  }
  server.rows.delete(2);
  const tab = new Tab(browser);
  tab.desks.run();
  await pass(2000);
  expect(textOf(1)).toEqual(["one", "for 1"]);
  expect(tab.desks.news().waiting).toEqual([]);
  expect(tab.desks.news().offers).toMatchObject([
    { piece: 2, why: "not_found", version: null, text: doc("two", "for 2") },
  ]);
  expect(browser.drafts.all.size).toBe(1);
  // It was let go of, so another device opens it without being asked.
  const other = new Tab(new Browser(server, "Safari on iPad"));
  expect(await done(other.open(1))).toBe("open");
});

test("in the background with no connection, it says what waits, and goes on when it is back", async () => {
  await unsentWords("a");
  browser.online = false;
  const tab = new Tab(browser);
  tab.desks.run();
  await pass(500);
  expect(tab.desks.news().waiting).toMatchObject([{ piece: 1, title: "Piece 1", held: false }]);
  browser.online = true;
  tab.desks.retry();
  await pass(500);
  expect(tab.desks.news().waiting).toEqual([]);
  expect(textOf(1)).toEqual(["one", "a"]);
});

test("a window that is still there keeps its draft to itself", async () => {
  const first = new Tab(browser);
  await done(first.open(1));
  browser.online = false;
  first.type("a");
  await pass(3000);
  browser.online = true;
  browser.fate = () => "is refused";
  const second = new Tab(browser);
  second.desks.run();
  await pass(1000);
  expect(second.desks.news()).toMatchObject({ waiting: [], offers: [] });
  browser.fate = () => "arrives";
  expect(await done(second.open(1))).toBe("open_elsewhere"); // it does not take it by itself
  await pass(60_000);
  expect(textOf(1)).toEqual(["one", "a"]);
});

test("another person neither sees them nor sends them, and they wait for their owner", async () => {
  await unsentWords("a");
  browser.user = 2;
  const other = new Tab(browser, 2);
  other.desks.run();
  await done(other.open(1, true));
  await pass(200_000);
  expect(other.text()).toEqual(["one"]);
  expect(other.desks.news()).toMatchObject({ waiting: [], offers: [] });
  expect(server.versions).toEqual([]);
  other.close();
  browser.user = 1;
  await pass(200_000);
  const owner = new Tab(browser);
  await done(owner.open(1));
  expect(owner.text()).toEqual(["one", "a"]);
});

test("someone else signs in while a window is still open: nothing goes out in their name", async () => {
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.user = 2;
  tab.type("a");
  await pass(10_000);
  expect(tab.state()).toMatchObject({ is: "signed_out", code: "other_person" });
  expect(textOf(1)).toEqual(["one"]);
  expect(server.versions).toEqual([]);
  await done(tab.desks.stop().then(() => true));
  browser.user = 1;
  const again = new Tab(browser); // the old window may still be there, with the other person in it
  await done(again.open(1, true));
  expect(again.text()).toEqual(["one", "a"]);
});

test("leaving for another piece lets go of the first once it is saved, however long that takes", async () => {
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.online = false;
  tab.type("a");
  const first = tab.desk as Desk;
  void tab.leave();
  await pass(1000);
  expect(tab.desks.news().waiting).toMatchObject([{ piece: 1 }]);
  expect(tab.desks.here(1)).toBe(first);
  expect(tab.desks.isAllSaved()).toBe(false); // though this device keeps them
  expect(tab.desks.isAtRisk()).toBe(false);
  browser.online = true;
  await pass(60_000);
  expect(tab.desks.isAllSaved()).toBe(true);
  expect(textOf(1)).toEqual(["one", "a"]);
  expect(tab.desks.here(1)).toBeUndefined();
  expect(tab.desks.news().waiting).toEqual([]);
  expect(server.rows.get(1)?.token).toBeNull();
});

test("back at once, before the server has heard that it was let go of: it opens", async () => {
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.delay = () => 400;
  void tab.leave();
  await pass(0);
  browser.delay = () => 5;
  expect(await done(tab.open(1))).toBe("open");
  // One that is never answered is not waited for for long.
  browser.delay = () => 60_000;
  void tab.leave();
  await pass(0);
  browser.delay = () => 5;
  let result = "";
  void tab.open(1).then((is) => (result = is));
  await pass(5_000);
  expect(result).toBe("open_elsewhere");
});

test("a text that is refused comes back to be put right", async () => {
  server.isBad = (text) => wordsOf(text).includes("bad");
  const tab = new Tab(browser);
  await done(tab.open(1));
  tab.type("bad");
  await pass(3000);
  expect(tab.state()).toMatchObject({ is: "refused", code: "bad_text" });
  tab.close();
  await pass(200_000);
  const again = new Tab(browser);
  again.desks.run();
  await pass(1000);
  expect(again.desks.news().offers).toMatchObject([{ piece: 1, why: "bad_text" }]);
  await done(again.open(1));
  expect(again.text()).toEqual(["one", "bad"]);
  expect(again.desks.news().offers).toEqual([]);
  await pass(1000);
  expect(again.state()?.is).toBe("refused");
});

test("where nothing can be kept, opening works and says so", async () => {
  browser.disk = "fails";
  const tab = new Tab(browser);
  expect(await done(tab.open(1))).toBe("open");
  expect(tab.state()?.kept).toBe(false);
  tab.type("a");
  expect(tab.desks.isAtRisk()).toBe(true);
  await pass(3000);
  expect(textOf(1)).toEqual(["one", "a"]);
  expect(tab.desks.isAtRisk()).toBe(false);
});

// --- where the browser keeps nothing, or not always

/** Its piece is deleted for good while words are typed in it. */
async function wordsOfGonePiece(tab: Tab, ...words: string[]) {
  await done(tab.open(1));
  server.deleteForGood(1);
  for (const word of words) tab.type(word);
  await pass(6_000);
}

for (const disk of ["works", "full", "fails"] as const)
  test(`a loose piece gets the words that are offered, when the storage ${disk}`, async () => {
    const tab = new Tab(browser);
    await done(tab.open(1));
    browser.online = false;
    tab.type("early");
    await pass(1000);
    browser.disk = disk;
    tab.type("late");
    server.deleteForGood(1);
    await pass(1000);
    browser.online = true;
    tab.desks.retry();
    await pass(6_000);
    const [offer] = tab.desks.news().offers;
    expect(offer).toMatchObject({ why: "not_found", version: null, kept: disk === "works" });
    if (offer === undefined) return;
    expect(tab.desks.isAtRisk()).toBe(disk !== "works");
    server.add(3, doc());
    await done(tab.desks.putInto(offer, 3));
    expect(textOf(3)).toEqual(["one", "early", "late"]);
    expect(tab.desks.news().offers).toEqual([]);
    expect(tab.desks.isAtRisk()).toBe(false);
    // Nothing asks about them again, and nothing puts them in the storage again.
    expect(await done(tab.desk?.saver.flush() ?? Promise.resolve(false))).toBe(true);
    await pass(100);
    if (disk !== "fails") expect(browser.drafts.all.size).toBe(0);
    expect(server.rows.get(3)?.token).toBeNull();
  });

test("a loose piece that the words do not reach leaves them offered, and is used the next time", async () => {
  const tab = new Tab(browser);
  browser.disk = "full";
  await wordsOfGonePiece(tab, "a");
  const offered = () => {
    const [offer] = tab.desks.news().offers;
    if (offer === undefined) throw new Error("nothing is offered");
    return offer;
  };
  const failing = (id: number) =>
    done(
      tab.desks.putInto(offered(), id).then(
        () => "it says that it worked",
        () => "failed",
      ),
    );
  server.add(3, doc());
  browser.online = false;
  expect(await failing(3)).toBe("failed");
  expect(offered().loose).toBe(3);
  browser.online = true;
  let count = 0;
  // It is opened, and the save arrives, but its answer does not.
  browser.fate = () => (++count === 2 ? "loses its answer" : "arrives");
  expect(await failing(3)).toBe("failed");
  expect(offered().text).toEqual(doc("one", "a"));
  await done(tab.desks.putInto(offered(), 3));
  expect(textOf(3)).toEqual(["one", "a"]);
  expect(tab.desks.news().offers).toEqual([]);
});

test("a loose piece whose opening lost its answer is opened again at once", async () => {
  const tab = new Tab(browser);
  await wordsOfGonePiece(tab, "a");
  const [offer] = tab.desks.news().offers;
  if (offer === undefined) throw new Error("nothing is offered");
  server.add(3, doc());
  let count = 0;
  browser.fate = () => (++count === 1 ? "loses its answer" : "arrives");
  await done(tab.desks.putInto(offer, 3).catch(() => "failed"));
  expect(tab.desks.news().offers).toHaveLength(1);
  await done(tab.desks.putInto(offer, 3).catch(() => "failed"));
  expect(textOf(3)).toEqual(["one", "a"]);
});

test("a loose piece that is gone or was written in meanwhile is not used again", async () => {
  const tab = new Tab(browser);
  await wordsOfGonePiece(tab, "a");
  const [offer] = tab.desks.news().offers;
  if (offer === undefined) throw new Error("nothing is offered");
  await expect(done(tab.desks.putInto(offer, 3).catch(() => "failed"))).resolves.toBe("failed");
  expect(tab.desks.news().offers).toMatchObject([{ loose: null }]);
  server.add(4, doc());
  browser.fate = () => "is refused";
  await done(tab.desks.putInto(offer, 4).catch(() => "failed"));
  expect(tab.desks.news().offers).toMatchObject([{ loose: 4 }]);
  browser.fate = () => "arrives";
  server.outlineChanges(1, 4, () => doc("theirs"));
  await done(tab.desks.putInto(offer, 4).catch(() => "failed"));
  expect(textOf(4)).toEqual(["theirs"]);
  expect(tab.desks.news().offers).toMatchObject([{ loose: null }]);
});

test("refused, and the browser cannot keep it: left for another page, the words are still here", async () => {
  server.isBad = (text) => wordsOf(text).includes("bad");
  browser.disk = "full";
  const tab = new Tab(browser);
  await done(tab.open(1));
  tab.type("bad");
  await pass(3000);
  await done(tab.leave().then(() => true));
  await pass(1000);
  expect(tab.desks.news().offers).toMatchObject([
    { piece: 1, why: "bad_text", version: null, kept: false, text: doc("one", "bad") },
  ]);
  expect(tab.desks.isAtRisk()).toBe(true);
  // To be put right, as if it had been kept.
  await done(tab.open(1));
  expect(tab.text()).toEqual(["one", "bad"]);
  expect(tab.desks.news().offers).toEqual([]);
  // And once there is room, it is kept without being asked.
  await done(tab.leave().then(() => true));
  browser.disk = "works";
  await pass(70_000);
  expect(tab.desks.isAtRisk()).toBe(false);
  expect(tab.desks.news().offers).toMatchObject([{ why: "bad_text", kept: true }]);
  expect(browser.drafts.all.size).toBe(1);
});

test("a page made anew in the window finds what only the window has, but no other person does", async () => {
  browser.disk = "fails";
  browser.hasLast = false;
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.user = null;
  tab.type("mine");
  await pass(3000);
  expect(await done(tab.desks.keep())).toBe(false);
  const other = tab.renew(2);
  browser.user = 2;
  other.desks.run();
  await done(other.open(1, true));
  expect(other.text()).toEqual(["one"]);
  expect(other.desks.news()).toMatchObject({ waiting: [], offers: [] });
  await pass(60_000);
  await done(other.leave().then(() => true));
  const again = other.renew(1);
  browser.user = 1;
  expect(again.desks.isAtRisk()).toBe(true);
  again.desks.run();
  await pass(10_000);
  expect(textOf(1)).toEqual(["one", "mine"]);
  expect(again.desks.isAtRisk()).toBe(false);
});

test("the storage works again while another person goes on here: the owner's words are kept", async () => {
  browser.disk = "fails";
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.user = null;
  tab.type("mine");
  await pass(3000);
  const other = tab.renew(2);
  browser.user = 2;
  other.desks.run();
  await pass(1000);
  browser.disk = "works";
  await pass(70_000);
  expect([...browser.drafts.all.values()]).toMatchObject([
    { user: "user 1", text: doc("one", "mine") },
  ]);
  expect(tab.onlyHere.size).toBe(0);
  expect(other.desks.news()).toMatchObject({ waiting: [], offers: [] });
  expect(textOf(1)).toEqual(["one"]);
});

test("kept for certain, nothing is at risk", async () => {
  const tab = new Tab(browser);
  await done(tab.open(1));
  browser.online = false;
  tab.type("a");
  expect(tab.desks.isAtRisk()).toBe(false); // the last words have their own way
  browser.hasLast = false;
  tab.type("b");
  expect(tab.desks.isAtRisk()).toBe(true);
  await pass(400);
  expect(tab.desks.isAtRisk()).toBe(false);
  expect(await done(tab.desks.keep())).toBe(true);
});

for (const isOpen of [true, false])
  test(`combined with another elsewhere, ${isOpen ? "open" : "closed"} here: kept as a version`, async () => {
    const tab = new Tab(browser);
    await done(tab.open(1));
    browser.online = false;
    tab.type("a");
    await pass(3000);
    if (!isOpen) tab.close();
    server.combine(1, 1, 2, (one, two) => doc(...wordsOf(one), ...wordsOf(two)));
    browser.online = true;
    const now = isOpen ? tab : new Tab(browser);
    now.desks.retry();
    await pass(6_000);
    expect(now.desks.news().offers).toMatchObject([
      { piece: 1, why: "not_found", version: { from_title: "Piece 1", into: 2 } },
    ]);
    expect(server.versions.map(({ text }) => wordsOf(text))).toEqual([["one", "a"]]);
    expect(browser.drafts.all.size).toBe(0);
  });

test("the storage fails for a moment at the start: that is said, and the words are found later", async () => {
  await unsentWords("a");
  browser.disk = "fails";
  const tab = new Tab(browser);
  tab.desks.run();
  await pass(100);
  expect(tab.desks.news().isUnread).toBe(true);
  browser.disk = "works";
  await pass(40_000);
  expect(tab.desks.news()).toMatchObject({ isUnread: false, waiting: [] });
  expect(textOf(1)).toEqual(["one", "a"]);
});

test("the same while the piece is being opened: they are kept as an earlier version", async () => {
  await unsentWords("a");
  browser.disk = "fails";
  const tab = new Tab(browser);
  await done(tab.open(1, true));
  expect(tab.desks.news().isUnread).toBe(true);
  expect(tab.text()).toEqual(["one"]);
  tab.type("b");
  browser.disk = "works";
  await pass(40_000);
  expect(textOf(1)).toEqual(["one", "b"]);
  expect(server.versions.map(({ text }) => wordsOf(text))).toEqual([["one", "a"]]);
  expect(tab.desks.news().offers).toMatchObject([{ why: "found_late" }]);
  expect(tab.state()).toMatchObject({ is: "saved", kept: true });
});

test("words that only this device has are gone only when they are discarded", async () => {
  const tab = new Tab(browser);
  await wordsOfGonePiece(tab, "a");
  const [offer] = tab.desks.news().offers;
  if (offer === undefined) throw new Error("nothing is offered");
  expect(browser.drafts.all.size).toBe(1);
  tab.desks.discard(offer);
  expect(tab.desks.news().offers).toEqual([]);
  expect(tab.desks.isAtRisk()).toBe(false);
  await done(tab.leave().then(() => true));
  await pass(100);
  expect(browser.drafts.all.size).toBe(0);
  const again = new Tab(browser);
  again.desks.run();
  await pass(1000);
  expect(again.desks.news().offers).toEqual([]);
});

// --- anything at all, in any order

/** The writing screen of piece 1, as useOpenPiece has it: it may be gone when the desk comes. */
class Visit {
  desk: Desk | null = null;
  problem = "";
  private isGone = false;
  private readonly watch = () => undefined;
  constructor(private readonly tab: Tab) {
    const here = tab.desks.here(1);
    if (here !== undefined) {
      this.show(here);
      void here.saver.flush();
      return;
    }
    tab.desks.open(1, false, { watch: this.watch, isGone: () => this.isGone }).then(
      ({ desk }) => {
        this.show(desk);
      },
      (cause: unknown) => (this.problem = (cause as ApiError).code),
    );
  }
  private show(desk: Desk) {
    desk.watcher ??= this.watch;
    this.desk = desk;
    if (this.isGone) this.letGo();
  }
  private letGo() {
    const { desk } = this;
    this.desk = null;
    if (desk?.watcher !== this.watch) return;
    desk.watcher = null;
    void this.tab.desks.close(desk);
  }
  leave() {
    this.isGone = true;
    this.letGo();
  }
  type(word: string) {
    const { desk } = this;
    if (desk === null) throw new Error("nothing is open");
    const text = doc(...wordsOf(desk.read()), word);
    desk.changed(() => text);
  }
}

describe("there and back again before the piece is open", () => {
  const ways = [1, 2, 3].flatMap((visits) =>
    (["nothing", "a restore", "a restore that fails", "unsent words"] as const).map(
      (first) => [visits, first] as const,
    ),
  );
  test.each(ways)("%i visits, after %s: the last one has the desk", async (visits, first) => {
    for (const lag of [0, 1, 5, 50])
      for (const ms of [200, 2_000])
        for (const gap of [0, 3, 100])
          for (const closes of [false, true]) {
            const say = `${lag} ${ms} ${gap} ${closes}`;
            server = new ModelServer();
            server.add(1, doc("one"));
            browser = new Browser(server, "Chrome on Windows");
            browser.delay = () => lag;
            const tab = new Tab(browser);
            if (first === "unsent words") {
              await done(tab.open(1));
              browser.online = false;
              tab.type("unsent");
              void tab.leave();
              await pass(500);
            }
            if (first !== "nothing")
              void tab.desks
                .replaceText(1, false, async (token) => {
                  await new Promise((resolve) => setTimeout(resolve, ms));
                  if (first !== "a restore") throw new ApiError(0, "offline");
                  return server.restore(1, 1, token, doc("old"));
                })
                .catch(() => undefined);
            await pass(100);
            let visit = new Visit(tab);
            for (let count = 1; count < visits; count++) {
              await pass(gap);
              visit.leave();
              await pass(gap);
              visit = new Visit(tab);
            }
            await pass(20_000);
            expect(visit.problem, say).toBe("");
            expect(tab.desks.here(1), say).toBe(visit.desk);
            visit.type("last");
            browser.online = true;
            tab.desks.retry();
            const now = {
              ...{ nothing: ["one"], "a restore": ["old"], "a restore that fails": ["one"] },
              ...{ "unsent words": ["one", "unsent"] },
            }[first];
            if (closes) {
              // At once after the key.
              tab.close();
              await pass(1_000);
              const next = new Tab(browser);
              next.desks.run();
            }
            await pass(10_000);
            expect(textOf(1), say).toEqual([...now, "last"]);
            if (!closes) {
              visit.leave();
              await pass(1_000);
              expect(tab.desks.here(1), say).toBeUndefined();
              expect(server.rows.get(1)?.token, say).toBeNull();
            }
          }
  });

  test("a visit that is over opens nothing, and lets go of what came too late for it", async () => {
    const tab = new Tab(browser);
    browser.delay = () => 100;
    const visit = new Visit(tab);
    await pass(150);
    visit.leave();
    await pass(1_000);
    expect(tab.desks.here(1)).toBeUndefined();
    expect(server.rows.get(1)?.token).toBeNull();
  });

  test("a visit that is over before its turn does not ask the server", async () => {
    const tab = new Tab(browser);
    const asked = vi.spyOn(server, "open");
    const restoring = tab.desks.replaceText(1, false, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    });
    await pass(100);
    const [first, second] = [new Visit(tab), new Visit(tab)];
    first.leave();
    second.leave();
    await done(restoring.then(() => true));
    await pass(1_000);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(server.rows.get(1)?.token).toBeNull();
  });

  test("a screen that goes while the piece is opened gets nothing, and the piece is let go of", async () => {
    const tab = new Tab(browser);
    browser.delay = () => 100;
    let isGone = false;
    const opening = tab.desks.open(1, false, { watch: () => undefined, isGone: () => isGone });
    const code = opening.then(
      () => "",
      (cause: unknown) => (cause as ApiError).code,
    );
    await pass(50);
    isGone = true;
    expect(await done(code)).toBe("not_wanted");
    await pass(1_000);
    expect(tab.desks.here(1)).toBeUndefined();
    expect(server.rows.get(1)?.token).toBeNull();
  });

  test("a screen that has gone and has not closed its desk yet does not keep it from the next", async () => {
    const tab = new Tab(browser);
    let isGone = false;
    const first = { watch: () => undefined, isGone: () => isGone };
    const { desk } = await done(tab.desks.open(1, false, first));
    const second = { watch: () => undefined, isGone: () => false };
    const code = tab.desks.open(1, false, second).then(
      () => "",
      (cause: unknown) => (cause as ApiError).code,
    );
    expect(await done(code)).toBe("open_elsewhere");
    isGone = true;
    expect((await done(tab.desks.open(1, false, second))).desk).toBe(desk);
    expect(desk.watcher).toBe(second.watch);
  });

  test("a text that was taken over is not given to the next visit, once its words are safe", async () => {
    const tab = new Tab(browser);
    await done(tab.open(1));
    const other = new Tab(new Browser(server, "Safari on iPad"));
    await done(other.open(1, true));
    tab.type("late");
    await pass(6_000);
    expect(tab.state()).toMatchObject({ is: "moved", version: { reason: "unsent" } });
    void tab.leave();
    expect(await done(tab.open(1))).toBe("open_elsewhere");
    expect(tab.desks.here(1)).toBeUndefined();
  });

  test("a second text cannot be put in its place meanwhile, and what waits is told", async () => {
    const tab = new Tab(browser);
    let end: () => void = () => undefined;
    const first = tab.desks.replaceText(1, false, () => new Promise<void>((go) => (end = go)));
    expect(tab.desks.news().replacing).toEqual([1]);
    await pass(100);
    const second = tab.desks.replaceText(1, true, () => Promise.resolve());
    await expect(second).rejects.toMatchObject({ code: "being_restored" });
    end();
    await done(first.then(() => true));
    expect(tab.desks.news().replacing).toEqual([]);
  });
});

describe("an earlier version is put back", () => {
  /** As restore.ts does it, with an answer that comes after so long. */
  const restore = (tab: Tab, words: string[], ms = 1_000, take = false) =>
    tab.desks.replaceText(1, take, async (token) => {
      await pass(0);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return server.restore(1, 1, token, doc(...words));
    });
  /** As the writing screen does it: what this window still has, or else what the server has. */
  const show = async (tab: Tab) => {
    const here = tab.desks.here(1);
    if (here === undefined) return tab.open(1);
    here.watcher = () => undefined;
    tab.desk = here;
    void here.saver.flush();
    return "open";
  };
  const code = (work: Promise<unknown>) =>
    work.then(
      () => "done",
      (cause: unknown) => (cause as ApiError).code,
    );

  test("a screen that opens the piece meanwhile waits, and gets the text that was put back", async () => {
    const tab = new Tab(browser);
    const restoring = code(restore(tab, ["old"], 5_000));
    await pass(1_000);
    let isOpen = false;
    const opening = show(tab).then((is) => {
      isOpen = true;
      return is;
    });
    await pass(3_000);
    expect(isOpen).toBe(false);
    expect(await done(restoring)).toBe("done");
    expect(await done(opening)).toBe("open");
    expect(tab.text()).toEqual(["old"]);
    tab.type("new");
    await pass(4_000);
    expect(tab.state()).toMatchObject({ is: "saved" });
    expect(textOf(1)).toEqual(["old", "new"]);
    expect(tab.desks.here(1)).toBe(tab.desk);
    expect(server.versions.map(({ text }) => wordsOf(text))).toEqual([["one"]]);
  });

  test("it waits too when the piece was being closed, or was opened a moment before", async () => {
    const tab = new Tab(browser);
    await done(tab.open(1));
    tab.type("last");
    browser.delay = () => 700;
    void tab.leave();
    const restoring = code(restore(tab, ["old"]));
    const opening = show(tab);
    expect(await done(restoring)).toBe("done");
    expect(await done(opening)).toBe("open");
    expect(tab.text()).toEqual(["old"]);
    expect(server.versions.map(({ text }) => wordsOf(text))).toEqual([["one", "last"]]);
  });

  test("words that cannot be sent stop it, and whoever waits for the piece gets them back", async () => {
    const tab = new Tab(browser);
    await done(tab.open(1));
    browser.online = false;
    tab.type("last");
    void tab.leave();
    await pass(1_000);
    const restoring = code(restore(tab, ["old"]));
    const opening = show(tab);
    expect(await done(restoring)).toBe(NOT_SAVED);
    expect(await done(opening)).toBe("open");
    expect(tab.text()).toEqual(["one", "last"]);
    browser.online = true;
    tab.desks.retry();
    tab.type("more");
    await pass(5_000);
    expect(textOf(1)).toEqual(["one", "last", "more"]);
    expect(tab.desks.here(1)).toBe(tab.desk);
    expect(server.versions).toEqual([]);
  });

  test("and with nobody waiting they are sent later, and the piece is let go of", async () => {
    const tab = new Tab(browser);
    await done(tab.open(1));
    browser.online = false;
    tab.type("last");
    void tab.leave();
    await pass(1_000);
    expect(await done(code(restore(tab, ["old"])))).toBe(NOT_SAVED);
    expect(tab.desks.news().waiting).toMatchObject([{ piece: 1 }]);
    browser.online = true;
    tab.desks.retry();
    await pass(5_000);
    expect(textOf(1)).toEqual(["one", "last"]);
    expect(tab.desks.here(1)).toBeUndefined();
    expect(server.rows.get(1)?.token).toBeNull();
  });

  test("unsent words of an earlier window are in the version that is kept", async () => {
    await unsentWords("a");
    const tab = new Tab(browser);
    expect(await done(code(restore(tab, ["old"])))).toBe("done");
    expect(server.versions.map(({ text }) => wordsOf(text))).toEqual([["one", "a"]]);
    expect(browser.drafts.all.size).toBe(0);
    expect(server.rows.get(1)?.token).toBeNull();
  });

  test("it does not touch a piece that a screen shows, and lets go when it fails", async () => {
    const tab = new Tab(browser);
    await done(tab.open(1));
    expect(await done(code(restore(tab, ["old"])))).toBe("open_elsewhere");
    expect(tab.desks.here(1)).toBe(tab.desk);
    await done(tab.leave());
    const failing = tab.desks.replaceText(1, false, () =>
      Promise.reject(new ApiError(0, "offline")),
    );
    expect(await done(code(failing))).toBe("offline");
    expect(await done(tab.open(1))).toBe("open");
    // An answer that never comes does not keep the piece closed.
    await done(tab.leave());
    const restoring = code(tab.desks.replaceText(1, false, never));
    const opening = tab.open(1);
    expect(await done(restoring)).toBe("offline");
    expect(await done(opening)).toBe("open");
  });
});

function randomFrom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function anything(seed: number, steps: number): Promise<void> {
  const random = randomFrom(seed);
  const below = (n: number) => Math.floor(random() * n);
  const one = <T>(all: readonly T[]) => all[below(all.length)] as T;
  const log: string[] = [];
  const home = browser;
  const away = new Browser(server, "Safari on iPad");
  const browsers = [home, away];
  const tabs: Tab[] = [];
  /** Every word that must be somewhere at the end, when it was typed, and in which window. */
  const typed = new Map<string, { at: number; tab: Tab | null }>();
  /** Browsers whose storage has not always worked. */
  const broken = new Set<Browser>();
  let words = 0;
  let last = 2;
  let trouble = 0;
  let bad = true;
  server.isBad = (text) => bad && wordsOf(text).some((word) => word.startsWith("bad"));
  for (const each of browsers) {
    each.delay = () => (random() < 0.05 ? 20_000 + below(60_000) : 1 + below(900));
    each.fate = () => {
      if (random() >= trouble) return "arrives";
      return one(["is lost", "loses its answer", "loses its answer", "is refused"] as const);
    };
  }
  const living = () => tabs.filter((tab) => tab.alive && !tab.isReplaced);
  const pieces = () => [...server.rows.values()].filter(({ into }) => into === null);
  const isIn = (tab: Tab | null, one: Tab): boolean =>
    tab === one || (one.before !== null && isIn(tab, one.before));
  /** Where a word is, apart from this window. */
  const elsewhere = (tab: Tab | null) => {
    const texts: Doc[] = [...server.rows.values(), ...server.versions].map(({ text }) => text);
    for (const { drafts } of browsers)
      for (const one of [...drafts.all.values(), ...drafts.last.values()])
        texts.push(one.text, ...(one.sent === null ? [] : [one.sent]));
    for (const one of living())
      if (one !== tab)
        texts.push(one.desk?.read() ?? doc(), ...one.desks.news().offers.map(({ text }) => text));
    return new Set(texts.flatMap(wordsOf));
  };
  /** The person was asked, or it was a crash: what was only there may be gone. */
  const forgive = (tab: Tab, since: number) => {
    const there = elsewhere(tab);
    for (const [word, one] of typed)
      if (one.at >= since && isIn(one.tab, tab) && !there.has(word)) typed.delete(word);
  };
  const closeOne = (tab: Tab) => {
    const isAtRisk = tab.desks.isAtRisk();
    if (!broken.has(tab.browser)) expect(isAtRisk, `seed ${seed}`).toBe(false);
    tab.close();
    if (isAtRisk) forgive(tab, 0);
  };
  const newTab = async (takes = 0.4) => {
    const where = one(browsers);
    const tab = new Tab(where);
    tabs.push(tab);
    tab.desks.run();
    void tab.open(one(pieces()).id, random() < takes);
    await pass(below(3000));
  };
  const steps_: [number, string, () => unknown][] = [
    [
      40,
      "type",
      async () => {
        // Now and then a key is quicker than the lock.
        const mayType = (tab: Tab) => {
          const { is = "saved", locked = true, ended = true } = tab.state() ?? {};
          return !locked || (!(ended && is === "changed") && random() < 0.1);
        };
        const open = living().filter((tab) => tab.desk !== null && mayType(tab));
        if (open.length === 0) {
          await newTab(0.8);
          return;
        }
        const tab = one(open);
        for (let count = 1 + below(6); count > 0 && mayType(tab); count--) {
          const word = `${random() < 0.01 ? "bad" : "w"}${++words}`;
          tab.type(word);
          typed.set(word, { at: Date.now(), tab });
          await pass(below(1200));
        }
      },
    ],
    [20, "wait", () => pass(below(8000))],
    [3, "wait long", () => pass(below(200_000))],
    [6, "a new window", () => newTab()],
    [
      5,
      "another piece",
      async () => {
        const [tab] = living();
        if (tab === undefined) return;
        void tab.leave();
        void tab.open(one(pieces()).id, random() < 0.4);
        await pass(below(2000));
      },
    ],
    [
      4,
      "close",
      () => {
        const all = living();
        if (all.length > 0) closeOne(one(all));
      },
    ],
    [
      3,
      "crash",
      () => {
        const all = living();
        if (all.length === 0) return;
        const tab = one(all);
        // What was typed there in the last half second may not be on the disk yet, and what a
        // storage that does not work was given never is.
        const isKept = tab.onlyHere.size === 0 && tab.browser.disk === "works";
        tab.close(true);
        forgive(tab, isKept ? Date.now() - 500 : 0);
      },
    ],
    [
      6,
      "go on",
      async () => {
        for (const tab of living()) {
          const state = tab.state();
          if (tab.desk === null || state === undefined) continue;
          if (state.version === null || (state.is !== "changed" && random() < 0.5)) continue;
          const { id } = tab.desk.piece;
          await done(tab.leave());
          void tab.open(id, state.is === "moved");
        }
        await pass(below(2000));
      },
    ],
    [
      5,
      "the outline",
      () => {
        const row = one(pieces());
        const other = one(pieces().filter((piece) => piece !== row));
        const word = `o${++words}`;
        typed.set(word, { at: 0, tab: null });
        if (random() < 0.5) server.outlineChanges(1, row.id, (text) => doc(word, ...wordsOf(text)));
        else {
          // Its second half goes to the other piece.
          const all = wordsOf(row.text);
          const half = all.splice(Math.ceil(all.length / 2));
          server.outlineChanges(1, row.id, () => doc(...all, word));
          server.outlineChanges(1, other.id, (text) => doc(...wordsOf(text), ...half));
        }
      },
    ],
    [
      2,
      "the trash",
      () => {
        const row = one(pieces());
        row.place = row.place === "trash" ? "body" : "trash";
      },
    ],
    [
      1,
      "combine",
      () => {
        const [from, into] = pieces().filter(({ place }) => place === "body");
        if (from === undefined || into === undefined) return;
        server.combine(1, from.id, into.id, (a, b) => doc(...wordsOf(a), ...wordsOf(b)));
        server.add(++last, doc());
      },
    ],
    [
      5,
      "an earlier version",
      async () => {
        const [tab] = living();
        if (tab === undefined) return;
        const { id } = one(pieces());
        void tab.leave();
        const word = `v${++words}`;
        tab.desks
          .replaceText(id, random() < 0.4, async (token) => {
            await new Promise((resolve) => setTimeout(resolve, below(9_000)));
            // The answer may be lost.
            server.restore(1, id, token, doc(word));
            if (random() < trouble) throw new ApiError(0, "offline");
          })
          .catch(() => undefined);
        await pass(below(2_000));
        // Back and forth, before anything is open.
        for (let count = below(3); count > 0; count--) {
          void tab.open(id);
          await pass(below(400));
          void tab.leave();
          await pass(below(400));
        }
        const here = tab.desks.here(id);
        if (here === undefined) void tab.open(id);
        else {
          here.watcher = () => undefined;
          tab.desk = here;
        }
        await pass(below(2_000));
      },
    ],
    [
      1,
      "delete for good",
      () => {
        const gone = server.deleteForGood(one(pieces()).id);
        for (const word of gone.flatMap(wordsOf)) typed.delete(word);
        server.add(++last, doc());
      },
    ],
    [
      5,
      "the storage",
      () => {
        const where = one(browsers);
        where.disk = one(["works", "works", "full", "fails", "hangs"] as const);
        where.hasLast = random() < 0.7;
        if (where.disk !== "works" || !where.hasLast) broken.add(where);
      },
    ],
    [
      5,
      "a loose piece",
      async () => {
        for (const tab of living())
          for (const offer of tab.desks.news().offers) {
            if (offer.version !== null) {
              if (random() < 0.5) tab.desks.withdraw(offer);
              continue;
            }
            if (offer.why === "bad_text") continue;
            const id = offer.loose ?? ++last;
            if (offer.loose === null) server.add(id, doc());
            void tab.desks.putInto(offer, id).catch(() => undefined);
          }
        await pass(below(3000));
      },
    ],
    [
      1,
      "the page anew",
      () => {
        const all = living();
        if (all.length === 0) return;
        const tab = one(all).renew();
        tabs.push(tab);
        tab.desks.run();
      },
    ],
    [
      6,
      "the connection",
      () => {
        const where = one(browsers);
        where.online = !where.online;
        if (where.online) for (const tab of living()) if (tab.browser === where) tab.desks.retry();
      },
    ],
    [5, "trouble", () => (trouble = one([0, 0, 0.3, 0.8]))],
    [
      4,
      "the session",
      () => {
        const where = one(browsers);
        where.user = where.user === 1 ? one([null, 2]) : 1;
        if (where.user === 1)
          for (const tab of living()) if (tab.browser === where) tab.desks.retry();
      },
    ],
    [
      2,
      "wake up",
      () => {
        for (const tab of living()) tab.desks.hidden(false);
      },
    ],
  ];
  const sum = steps_.reduce((all, [weight]) => all + weight, 0);
  await newTab();
  for (let step = 0; step < steps; step++) {
    let at = below(sum);
    const found = steps_.find(([weight]) => (at -= weight) < 0);
    if (found === undefined) continue;
    const [, name, work] = found;
    log.push(name);
    await work();
  }
  const lost = () => {
    const there = new Set<string>();
    for (const { text } of [...server.rows.values(), ...server.versions])
      for (const word of wordsOf(text)) there.add(word);
    for (const tab of living())
      for (const { text } of tab.desks.news().offers)
        for (const word of wordsOf(text)) there.add(word);
    return [...typed.keys()].filter((word) => !there.has(word));
  };
  // Everyone comes back, and nobody looks at the pieces themselves.
  trouble = 0;
  for (const row of server.rows.values()) if (random() < 0.8) row.place = "body";
  if (random() < 0.3) one(pieces()).place = "trash";
  for (const tab of living()) closeOne(tab);
  await pass(200_000);
  for (const where of browsers) {
    where.online = true;
    where.disk = "works";
    where.hasLast = true;
    where.user = 1;
    where.delay = () => 5;
    const tab = new Tab(where);
    tabs.push(tab);
    tab.desks.run();
  }
  await pass(200_000);
  const say = `seed ${seed}: ${log.slice(-60).join(", ")}`;
  for (const tab of living()) expect(tab.desks.news().waiting, say).toEqual([]);
  expect(lost(), say).toEqual([]);
  // Nothing went out in the name of the other person who signed in.
  expect(
    server.versions.filter(({ by }) => by !== 1),
    say,
  ).toEqual([]);
  // Whatever is still kept here is offered, and only because its text is refused.
  for (const { browser, desks } of living())
    expect(new Set([...browser.drafts.all.keys(), ...browser.drafts.last.keys()]).size, say).toBe(
      desks.news().offers.filter(({ version }) => version === null).length,
    );
  bad = false;
}

describe("anything at all", () => {
  const first = Number(process.env.SEED ?? Date.now() % 1_000_000);
  const rounds = Number(process.env.ROUNDS ?? 300);
  const steps = Number(process.env.STEPS ?? 150);
  test(
    `every word is in the text, in a version, or offered (seed ${first})`,
    { timeout: 600_000 },
    async () => {
      for (let round = 0; round < rounds; round++) {
        server = new ModelServer();
        server.add(1, doc("one"));
        server.add(2, doc("two"));
        browser = new Browser(server, "Chrome on Windows");
        await anything(first + round, steps);
        vi.clearAllTimers();
      }
    },
  );
});
