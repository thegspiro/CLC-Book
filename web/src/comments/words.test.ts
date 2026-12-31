import { expect, test } from "vitest";
import { around, failedWords, faultIn, waits, waitWords } from "./words";

test("a little of what stood around the words, without a word cut in two", () => {
  expect(around({ before: "", after: "." })).toEqual({ before: "", after: "." });
  const long = "On a wet Sunday in October,\neleven people carried their own ";
  expect(around({ before: long, after: ` ${long}` })).toEqual({
    before: "…eleven people carried their own ",
    after: " On a wet Sunday in October, eleven…",
  });
});

test("how many wait", () => {
  expect(waitWords(1)).toBe("1 comment waits for you");
  expect(waits(2)).toBe("2 comments wait");
  expect(waitWords(3)).toBe("3 comments wait for you");
});

test("a reply is measured in characters, without the space around it", () => {
  expect(faultIn(" \n")).toBe("Type your reply first.");
  expect(faultIn(` ${"🌧".repeat(4000)} `)).toBeNull();
  expect(faultIn("a".repeat(4001))).toMatch(/up to 4,000 characters. It has 4,001/);
});

test("without an answer it is not said that nothing was done", () => {
  expect(failedWords("reply", "offline")).toMatch(/not known whether your reply was sent/);
  expect(failedWords("delete", "unavailable")).toMatch(/not known/);
  expect(failedWords("reply", "server_error")).toMatch(/^Your reply was not sent, and is still/);
  expect(failedWords("deal with", "not_found")).toBe("This comment was deleted meanwhile.");
});
