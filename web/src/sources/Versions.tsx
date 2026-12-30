import { EarlierVersions } from "../forms/EarlierVersions";
import { useSources } from "./SourcesProvider";
import { way } from "./SourceEditor";
import type { Content, Source } from "./types";

/** How a source was before each change. */
export function Versions({ source, isChanged }: { source: Source; isChanged: boolean }) {
  const { versions, save, reload } = useSources();
  return (
    <EarlierVersions
      {...{ way, isChanged }}
      one={source}
      contentOf={({ kind, fields, note, always_listed }): Content => ({
        ...{ kind, fields, note: note ?? "", always_listed },
      })}
      server={{ versions, save, reload }}
      called="The source"
    />
  );
}
