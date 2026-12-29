/** What the writing page asks of the server, for the one person whose page it is. */

import { apiFor } from "../api";
import type { WritingServer } from "./desks";
import type { PieceText, Version } from "./types";

export function writingServer(userKey: string, device: string): WritingServer {
  // Someone else may have signed in in another window. The server then does none of this.
  const api = apiFor(userKey);
  return {
    open: (id, name, take) =>
      api.post<{ token: string; piece: PieceText }>(`/pieces/${id}/editing`, {
        ...{ device: name, take },
      }),
    read: (id) => api.get(`/pieces/${id}`),
    save: (id, token, revision, text, signal) =>
      api.put(`/pieces/${id}/text`, { token, revision, text }, { signal, outlives: true }),
    async setAside(id, text, signal) {
      const body = { text, reason: "unsent", device };
      const path = `/pieces/${id}/versions`;
      const kept = await api.post<Version & { piece_id: number }>(path, body, { signal });
      const { piece_id, ...version } = kept;
      return version.from_title === null ? version : { ...version, into: piece_id };
    },
    leave: (id, token, closing = false) =>
      api.post(`/pieces/${id}/editing/leave`, { token }, { outlives: closing }),
  };
}
