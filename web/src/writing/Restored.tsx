/** Said on the writing page after an earlier version was brought back, with the way back. */

import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Button, ButtonLink } from "../ui/Button";
import { Float } from "../ui/Float";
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

export function RestoredFloat(props: { piece: number; news: RestoredNews; onClose: () => void }) {
  const { piece, news, onClose } = props;
  const [now] = useState(() => Date.now());
  const { from, kept } = news;
  const before =
    kept === null
      ? "It was the same already, so nothing was changed."
      : `What was here before is kept with the earlier versions as “${whyOf(kept)}”, ${whenLabel(kept.created_at, now)}.`;
  return (
    <Float error={null} news={`This is the text from ${whenLabel(from, now)}. ${before}`}>
      <div className="actions">
        {kept !== null && (
          <ButtonLink to={versionsPath(piece, kept.id, "now")}>See the text from before</ButtonLink>
        )}
        <Button onClick={onClose}>Close</Button>
      </div>
    </Float>
  );
}
