/** What the writing page asks of the server, for the one person whose page it is. */

import { api, ApiError } from "../api";
import { codeOf, type Me } from "../session";
import type { WritingServer } from "./desks";
import type { PieceText, Version } from "./types";

export function writingServer(userKey: string, device: string): WritingServer {
  /** Someone else may have signed in in another window, and the browser sends their cookie. */
  const isStillMe = async () => {
    const { user_key } = await api.get<Me>("/me");
    if (user_key !== userKey) throw new ApiError(401, "other_person");
  };
  return {
    async open(id, name, take) {
      const [opened] = await Promise.all([
        api.post<{ token: string; piece: PieceText }>(`/pieces/${id}/editing`, {
          ...{ device: name, take },
        }),
        isStillMe(),
      ]);
      return opened;
    },
    read: (id) => api.get(`/pieces/${id}`),
    async save(id, token, revision, text, signal) {
      try {
        const body = { token, revision, text };
        return await api.put(`/pieces/${id}/text`, body, { signal, outlives: true });
      } catch (cause) {
        // The server says these also of another person's token, which it cannot tell apart.
        if (["moved_elsewhere", "not_allowed"].includes(codeOf(cause))) await isStillMe();
        throw cause;
      }
    },
    async setAside(id, text, signal) {
      await isStillMe();
      const body = { text, reason: "unsent", device };
      const version = await api.post<Version>(`/pieces/${id}/versions`, body, { signal });
      if (typeof version.from_title !== "string") return version;
      // The piece has gone into another. They are safe, whether or not it can be told into which.
      const more = api.get<{ piece_id: number }>(`/versions/${version.id}`);
      return more.then(
        ({ piece_id }) => ({ ...version, into: piece_id }),
        () => version,
      );
    },
    leave: (id, token, closing = false) =>
      api.post(`/pieces/${id}/editing/leave`, { token }, { outlives: closing }),
  };
}
