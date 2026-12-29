import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { loadFormatter } from "./index.ts";
import { cite, HOPE, note, RIVERS, words } from "./testing.ts";

function run(input: string): { status: number | null; stdout: string; stderr: string } {
  const cli = fileURLToPath(new URL("cli.ts", import.meta.url));
  return spawnSync(process.execPath, [cli], { input, encoding: "utf8" });
}

void test("a book of two chapters", async () => {
  const sources = [RIVERS, HOPE];
  const chapters = [
    [note(cite(1, "5")), note(words("See"), cite(1))],
    [note(cite(1), cite(9))],
    [],
  ];
  const { status, stdout } = run(JSON.stringify({ edition: "17", sources, chapters }));
  assert.equal(status, 0);
  const formatter = await loadFormatter("17");
  assert.deepEqual(JSON.parse(stdout), {
    chapters: chapters.map((notes) => formatter.chapter(notes, sources)),
    bibliography: formatter.bibliography([1], sources),
  });
});

void test("an error does not say what was in the book", () => {
  for (const input of [
    '{"secret',
    '{"edition": "secret"}',
    '{"edition": "18", "sources": "secret"}',
  ]) {
    const { status, stdout, stderr } = run(input);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /The formatter failed: \w+\n$/);
    assert.doesNotMatch(stderr, /secret/);
  }
});
