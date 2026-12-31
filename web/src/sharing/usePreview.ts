/** What readers would get of a part. Making it takes the server about a second. */

import { useEffect, useEffectEvent, useState } from "react";
import { apiFor } from "../api";
import type { Audience } from "../reading/types";
import { codeOf, isEnded, useMe, useSession } from "../session";
import type { PreviewData } from "./types";

interface Made {
  request: string;
  preview: PreviewData | null;
  error: string | null;
}

export function usePreview(piece_id: number, heading_id: string | null, audience: Audience) {
  const { user_key } = useMe();
  const { ended } = useSession();
  const [round, setRound] = useState(0);
  const [made, setMade] = useState<Made | null>(null);
  const body = JSON.stringify({ piece_id, heading_id, audience });
  const request = `${round} ${body}`;
  const onEnded = useEffectEvent(ended);
  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    apiFor(user_key)
      .post<PreviewData>("/sharing/preview", JSON.parse(body) as object, { signal })
      .then(
        (preview) => {
          if (!signal.aborted) setMade({ request, preview, error: null });
        },
        (cause: unknown) => {
          if (signal.aborted) return;
          const code = codeOf(cause);
          if (isEnded(code)) onEnded(code);
          else setMade({ request, preview: null, error: code });
        },
      );
    return () => {
      stop.abort();
    };
  }, [body, request, user_key]);
  return {
    /** The one before stays until the next is there, so that the page does not jump. */
    preview: made?.preview ?? null,
    error: made?.request === request ? made.error : null,
    isMaking: made?.request !== request,
    again: () => {
      setRound((now) => now + 1);
    },
  };
}
