import { useEffect, useMemo, useRef, useState } from "react";
import { codeOf, isEnded, useSession } from "../session";
import { usePhotos } from "./PhotosProvider";
import type { Photo } from "./types";

/**
 * All that is known of one photo, asked for anew when it is opened and when the list has a newer
 * one, as after its file was read. What was known before is there at once.
 */
export function usePhoto(id: number) {
  const { photos, whole, open } = usePhotos(false); // its page has asked for the list
  const { state, ended } = useSession();
  const [problem, setProblem] = useState<{ id: number; code: string } | null>(null);
  const now = useRef({ open, ended });
  useEffect(() => {
    now.current = { open, ended };
  });
  const read = useRef(async (id: number): Promise<Photo | null> => {
    try {
      const photo = await now.current.open(id);
      setProblem(null);
      return photo;
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) now.current.ended(code);
      else setProblem({ id, code });
      return null;
    }
  });
  const isHere = state.status === "in" && state.expired === undefined;
  useEffect(() => {
    if (isHere) void read.current(id);
  }, [id, isHere]);
  const known = whole.get(id);
  const row = photos?.find((one) => one.id === id);
  // Only from the list, which does not know of a change that was made here a moment ago.
  const newer = known && row && row.revision > known.revision ? row.revision : null;
  useEffect(() => {
    if (newer !== null) void read.current(id);
  }, [id, newer]);
  // Its picture and whether it is removed are as the list has them, which is asked now and then.
  const photo = useMemo((): Photo | null => {
    if (known === undefined || row === undefined) return known ?? null;
    const { state, problem, removed, width, height, file, file_name } = row;
    return { ...known, state, problem, removed, width, height, file, file_name };
  }, [known, row]);
  return {
    photo,
    error: problem?.id === id ? problem.code : null,
    reload: () => read.current(id),
  };
}
