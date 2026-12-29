import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { isHomeScreenApp, ShareFile } from "./ShareFile";

const share = vi.fn<(what: { files: File[] }) => Promise<void>>();
const failed = vi.fn();
const answer = (disposition: string) => {
  const fetch = vi.fn(() =>
    Promise.resolve(
      new Response("%PDF", {
        headers: { "Content-Type": "application/pdf", "Content-Disposition": disposition },
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const show = () =>
  render(
    <ShareFile path="/exports/1/file" onStart={() => undefined} onFailed={failed}>
      Download
    </ShareFile>,
  );
const press = () => fireEvent.click(screen.getByRole("button", { name: "Download" }));
const isIdle = () =>
  waitFor(() => {
    expect(screen.getByRole("button").getAttribute("aria-disabled")).toBeNull();
  });

beforeEach(() => {
  share.mockReset().mockResolvedValue();
  failed.mockReset();
  vi.stubGlobal("navigator", { share, standalone: true, maxTouchPoints: 5 });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("only the app on an iPhone or iPad needs this", () => {
  expect(isHomeScreenApp()).toBe(true);
  vi.stubGlobal("navigator", { standalone: false, maxTouchPoints: 5 }); // Safari itself
  expect(isHomeScreenApp()).toBe(false);
  vi.stubGlobal("navigator", { standalone: true, maxTouchPoints: 0 }); // a Mac
  expect(isHomeScreenApp()).toBe(false);
  vi.stubGlobal("navigator", { maxTouchPoints: 5 }); // Android
  expect(isHomeScreenApp()).toBe(false);
});

test.each([
  ['attachment; filename="Draft.pdf"', "Draft.pdf"],
  ["attachment; filename*=utf-8''Caf%C3%A9%20draft.pdf", "Café draft.pdf"],
  ["", "CLC Book.pdf"],
])("the file goes to the system's sheet with its name: %s", async (disposition, name) => {
  answer(disposition);
  show();
  press();
  await waitFor(() => {
    expect(share).toHaveBeenCalledOnce();
  });
  const [file] = share.mock.calls[0]?.[0].files ?? [];
  expect(file?.name).toBe(name);
  expect(file?.type).toBe("application/pdf");
  await isIdle();
  expect(failed).not.toHaveBeenCalled();
});

test("a file that took too long needs one more press, and is not loaded again", async () => {
  const fetch = answer("");
  share.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
  show();
  press();
  await screen.findByText("Ready. Press Download again.");
  await isIdle();
  press();
  await waitFor(() => {
    expect(screen.queryByText(/^Ready/)).toBeNull();
  });
  expect(share).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledOnce();
  expect(failed).not.toHaveBeenCalled();
});

test("closing the sheet is no failure", async () => {
  answer("");
  share.mockRejectedValueOnce(new DOMException("", "AbortError"));
  show();
  press();
  await waitFor(() => {
    expect(share).toHaveBeenCalledOnce();
  });
  await isIdle();
  expect(failed).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toBe("");
});

test("a refusal and a lost connection are told, and nothing is shared", async () => {
  vi.stubGlobal("fetch", () =>
    Promise.resolve(new Response('{"error":"file_gone"}', { status: 404 })),
  );
  show();
  press();
  await waitFor(() => {
    expect(failed).toHaveBeenLastCalledWith(new ApiError(404, "file_gone"));
  });
  await isIdle();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Load failed")));
  press();
  await waitFor(() => {
    expect(failed).toHaveBeenLastCalledWith(new ApiError(0, "offline"));
  });
  expect(share).not.toHaveBeenCalled();
});
