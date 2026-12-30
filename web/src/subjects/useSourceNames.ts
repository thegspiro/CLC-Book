import { useSources } from "../sources/SourcesProvider";
import { titleOf } from "../sources/words";
import { aboutSource } from "../writing/notes/SourcePicker";
import type { Content } from "./types";
import type { SourceNames } from "./words";

/** What the library calls the sources of these, for a comparison. It is asked only if one has any. */
export function useSourceNames(all: (Content | null)[]): SourceNames {
  const hasAny = all.some((one) => one?.facts?.rows?.some(({ source_id }) => source_id !== null));
  const { sources } = useSources(hasAny);
  return (id) => {
    const source = sources?.find((one) => one.id === id);
    if (source === undefined) return `number ${id}, which could not be looked up`;
    return `${titleOf(source)}, ${aboutSource(source)}`;
  };
}
