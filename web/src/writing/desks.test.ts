import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { createDesks, type Desk, type Desks } from "./desks";
import { memoryDrafts } from "./drafts";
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
  readonly desks: Desks;
  desk: Desk | null = null;
  back: number | null = null;
  constructor(
    readonly browser: Browser,
    readonly user = 1,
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
    const stored = async <T>(work: () => Promise<T>): Promise<T> => {
      if (!this.alive) return never();
      // It takes its time, and a window that closes meanwhile takes it along.
      await wait(10);
      return work();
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
        put: (draft) => stored(() => drafts.put(draft)),
        putNow: drafts.putNow,
        remove: (id) => stored(() => drafts.remove(id)),
        replace: (id, draft) => stored(() => drafts.replace(id, draft)),
        of: (who) => stored(() => drafts.of(who)),
      },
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
      const { desk, back } = await this.desks.open(id, take);
      desk.watcher = () => undefined;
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
  browser.online = true;
  await pass(60_000);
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
  browser.drafts.of = () => Promise.reject(new Error("none"));
  browser.drafts.put = () => Promise.reject(new Error("none"));
  const tab = new Tab(browser);
  expect(await done(tab.open(1))).toBe("open");
  expect(tab.state()?.kept).toBe(false);
  tab.type("a");
  expect(tab.desks.isAtRisk()).toBe(true);
  await pass(3000);
  expect(textOf(1)).toEqual(["one", "a"]);
  expect(tab.desks.isAtRisk()).toBe(false);
});

// --- anything at all, in any order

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
  /** Every word that must be somewhere at the end, and when it was typed. */
  const typed = new Map<string, number>();
  let words = 0;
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
  const living = () => tabs.filter((tab) => tab.alive);
  const newTab = async (takes = 0.4) => {
    const where = one(browsers);
    const tab = new Tab(where);
    tabs.push(tab);
    tab.desks.run();
    void tab.open(1 + below(2), random() < takes);
    await pass(below(3000));
  };
  const steps_: [number, string, () => unknown][] = [
    [
      40,
      "type",
      async () => {
        // Now and then a key is quicker than the lock.
        const mayType = (tab: Tab) => tab.state()?.locked === false || random() < 0.1;
        const open = living().filter((tab) => tab.desk !== null && mayType(tab));
        if (open.length === 0) {
          await newTab(0.8);
          return;
        }
        const tab = one(open);
        for (let count = 1 + below(6); count > 0 && mayType(tab); count--) {
          const word = `${random() < 0.01 ? "bad" : "w"}${++words}`;
          tab.type(word);
          typed.set(word, Date.now());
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
        void tab.open(1 + below(2), random() < 0.4);
        await pass(below(2000));
      },
    ],
    [
      4,
      "close",
      () => {
        const all = living();
        if (all.length > 0) one(all).close();
      },
    ],
    [
      3,
      "crash",
      () => {
        const all = living();
        if (all.length === 0) return;
        one(all).close(true);
        // What was typed in the last half second may not be on the disk yet.
        for (const [word, at] of typed) if (Date.now() - at < 500) typed.delete(word);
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
        const row = server.rows.get(1 + below(2));
        if (row === undefined) return;
        const word = `o${++words}`;
        typed.set(word, 0);
        if (random() < 0.5) server.outlineChanges(1, row.id, (text) => doc(word, ...wordsOf(text)));
        else {
          // Its second half goes to the other piece.
          const all = wordsOf(row.text);
          const half = all.splice(Math.ceil(all.length / 2));
          server.outlineChanges(1, row.id, () => doc(...all, word));
          server.outlineChanges(1, 3 - row.id, (text) => doc(...wordsOf(text), ...half));
        }
      },
    ],
    [
      2,
      "the trash",
      () => {
        const row = server.rows.get(1 + below(2));
        if (row !== undefined) row.place = row.place === "trash" ? "body" : "trash";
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
  const second = server.rows.get(2);
  if (second !== undefined && random() < 0.3) second.place = "trash";
  for (const tab of living()) tab.close();
  await pass(200_000);
  for (const where of browsers) {
    where.online = true;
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
  for (const tab of living())
    expect(tab.browser.drafts.all.size, say).toBe(
      tab.desks.news().offers.filter(({ version }) => version === null).length,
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
