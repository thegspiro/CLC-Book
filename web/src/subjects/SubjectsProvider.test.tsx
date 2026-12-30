import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import { SessionProvider, useSession } from "../session";
import { fakeServer, me } from "../testing";
import { useOnce } from "../useOnce";
import { gone, hill, some, subjectsModel, thomas, tommy } from "./sample";
import { SubjectsProvider, useSubjects } from "./SubjectsProvider";

type Shared = ReturnType<typeof useSubjects>;

/** Shows what useSubjects() gives, and hands it out. */
async function open(isWanted = true) {
  const model = subjectsModel(some);
  const server = fakeServer({ "GET /me": me, ...model.routes });
  let shared: Shared | null = null;
  function Probe() {
    shared = useSubjects(isWanted);
    return <p>{shared.subjects?.length ?? "none"}</p>;
  }
  function WhenIn() {
    const { state, load } = useSession();
    useOnce(load);
    return state.status === "in" ? (
      <SubjectsProvider>
        <Probe />
      </SubjectsProvider>
    ) : null;
  }
  render(
    <SessionProvider>
      <WhenIn />
    </SessionProvider>,
  );
  await screen.findByText(isWanted ? some.length : "none");
  const now = () => {
    if (shared === null) throw new Error("not shown");
    return shared;
  };
  return { ...model, server, shared: now };
}

test("the list is asked for once, and only when something needs it", async () => {
  const { server } = await open();
  expect(server.count("GET /subjects")).toBe(1);
  const other = await open(false);
  expect(other.server.count("GET /subjects")).toBe(0);
});

test("a new record is sent with its key, and is in the list at once", async () => {
  const { server, shared } = await open();
  const { kind, thing, name, others, note } = { ...hill, name: "Mill Lane" };
  const content = { kind, thing, name, others, note };
  let id = 0;
  await act(async () => {
    ({ id } = await shared().add("abcdefghijkl", content));
  });
  expect(server.bodies["POST /subjects"]).toEqual({ key: "abcdefghijkl", ...content });
  expect(shared().subjects?.at(-1)?.name).toBe("Mill Lane");
  expect(shared().endOf(id)?.name).toBe("Mill Lane");
  await act(async () => {
    expect((await shared().add("abcdefghijkl", content)).id).toBe(id);
  });
  expect(shared().subjects).toHaveLength(some.length + 1);
});

test("the end of a merged record is found", async () => {
  const { shared } = await open();
  expect(shared().endOf(tommy.id)).toEqual(thomas);
  expect(shared().endOf(gone.id)).toEqual(gone);
  expect(shared().endOf(9999)).toBeNull();
});

test("after a merge the list has the names that the other took up", async () => {
  const { shared } = await open();
  await act(() => shared().merge(hill.id, thomas.id));
  expect(
    shared()
      .endOf(hill.id)
      ?.others.map(({ name }) => name),
  ).toContain("Hill Street Hall");
});

test("a list that cannot be read says why, and keeps what was there", async () => {
  const { server, shared } = await open();
  server.routes["GET /subjects"] = { status: 503, error: "unavailable" };
  await act(async () => {
    expect(await shared().reload()).toBeNull();
  });
  expect(shared().error).toBe("unavailable");
  expect(shared().subjects).toHaveLength(some.length);
});

test("the app has the provider, and asks for no records before a screen needs them", async () => {
  const server = fakeServer({ "GET /me": me, "GET /sources": { edition: "18", sources: [] } });
  history.replaceState(null, "", "/sources");
  const origin = "https://book.example.org";
  render(<App origin={origin} site={{ public_origin: origin }} />);
  await waitFor(() => {
    expect(server.calls).toContain("GET /sources");
  });
  expect(server.calls).not.toContain("GET /subjects");
});
