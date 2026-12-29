/** Said after an earlier version was brought back, with the way back. */

import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router";
import { useSession } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Float } from "../ui/Float";
import { Notice } from "../ui/Notice";
import { restores, type Outcome } from "./restores";
import type { Version } from "./types";
import { versionsPath, whenLabel, whyOf } from "./versions";

export interface RestoredNews {
  /** When the version is from that was brought back. */
  from: string;
  /** What was there before, or null if that was the same. */
  kept: Version | null;
}

function newsIn(state: unknown): RestoredNews | null {
  return (state as { restored?: RestoredNews } | null)?.restored ?? null;
}

/** It came along with the move to this page, and is taken from there, so that it is said once. */
export function useRestored() {
  const location = useLocation();
  const { pathname } = location;
  const state: unknown = location.state;
  const navigate = useNavigate();
  const [news, setNews] = useState(() => newsIn(state));
  const isThere = newsIn(state) !== null;
  useEffect(() => {
    if (isThere) void navigate(pathname, { replace: true, state: null });
  }, [isThere, navigate, pathname]);
  return {
    restored: news,
    forgetRestored: () => {
      setNews(null);
    },
  };
}

const keptWords = (where: "here" | "there", kept: Version | null, now: number) =>
  kept === null
    ? "It was the same already, so nothing was changed."
    : `What was ${where} before is kept with the earlier versions as “${whyOf(kept)}”, ${whenLabel(kept.created_at, now)}.`;

/** What came of restoring on a page that was left meanwhile, for who is signed in. */
export function useRestoredMeanwhile(): Outcome[] {
  const { state } = useSession();
  const all = useSyncExternalStore(restores.watch, restores.all);
  return state.status === "in" ? all.filter(({ user }) => user === state.me.user_key) : [];
}

/** `onClosed` gives the focus to what is there after the button. */
export function RestoredMeanwhile({ all, onClosed }: { all: Outcome[]; onClosed: () => void }) {
  const [now] = useState(() => Date.now());
  const { pathname } = useLocation();
  return (
    <section aria-label="Restored meanwhile" className="held-notices">
      {all.map((one) => {
        const { piece, title, from, kept, error } = one;
        const close = () => {
          restores.close(one);
          onClosed();
        };
        return (
          <Notice key={piece} tone={error === null ? "info" : "error"}>
            <p role={error === null ? "status" : undefined}>
              {error ??
                `“${title}” has the text from ${whenLabel(from, now)} again. ${keptWords("there", kept, now)}`}
            </p>
            <div className="actions">
              {kept !== null && (
                <ButtonLink to={versionsPath(piece, kept.id, "now")}>
                  See the text from before
                </ButtonLink>
              )}
              {pathname !== `/write/${piece}` && (
                <ButtonLink to={`/write/${piece}`}>Open it</ButtonLink>
              )}
              <Button onClick={close}>Close</Button>
            </div>
          </Notice>
        );
      })}
    </section>
  );
}

export function RestoredFloat(props: { piece: number; news: RestoredNews; onClose: () => void }) {
  const { piece, news, onClose } = props;
  const [now] = useState(() => Date.now());
  const { from, kept } = news;
  return (
    <Float
      error={null}
      news={`This is the text from ${whenLabel(from, now)}. ${keptWords("here", kept, now)}`}
    >
      <div className="actions">
        {kept !== null && (
          <ButtonLink to={versionsPath(piece, kept.id, "now")}>See the text from before</ButtonLink>
        )}
        <Button onClick={onClose}>Close</Button>
      </div>
    </Float>
  );
}
