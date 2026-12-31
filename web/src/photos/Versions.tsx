import { EarlierVersions } from "../forms/EarlierVersions";
import { differences } from "./form";
import { way } from "./PhotoEditor";
import { usePhotos } from "./PhotosProvider";
import { useNames } from "./Picks";
import type { Content, Photo } from "./types";

/** What was written about a photo before each change. */
export function Versions(props: {
  photo: Photo;
  isChanged: boolean;
  reload: () => Promise<Photo | null>;
}) {
  const { photo, isChanged, reload } = props;
  const { save, server } = usePhotos(false);
  const nameOf = useNames();
  return (
    <EarlierVersions
      way={{ ...way, differences: (one, other) => differences(one, other, nameOf) }}
      {...{ isChanged, one: photo }}
      contentOf={({ caption, credit, taken, place_id, people, permission, note }): Content => ({
        ...{ caption, credit, taken, place_id, people, permission, note },
      })}
      server={{
        ...{ save, versions: server.versions },
        reload: async () => {
          const now = await reload();
          return now && [now];
        },
      }}
      called="It"
    />
  );
}
