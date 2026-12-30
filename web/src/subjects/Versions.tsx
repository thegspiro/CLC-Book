import { useState } from "react";
import { EarlierVersions } from "../forms/EarlierVersions";
import { way } from "./SubjectEditor";
import { useSubjects } from "./SubjectsProvider";
import type { Content, Subject, Version } from "./types";
import { useSourceNames } from "./useSourceNames";
import { differences } from "./words";

/** How a record was before each change. */
export function Versions({ subject, isChanged }: { subject: Subject; isChanged: boolean }) {
  const { versions, save, reload } = useSubjects(false);
  const [read, setRead] = useState<Version[]>([]);
  const nameOf = useSourceNames([subject, ...read]);
  return (
    <EarlierVersions
      way={{ ...way, differences: (one, other) => differences(one, other, nameOf) }}
      isChanged={isChanged}
      one={subject}
      contentOf={({ kind, thing, name, published = "", others, note, facts = {} }): Content => ({
        ...{ kind, thing, name, published, others, note, facts },
      })}
      server={{
        ...{ save, reload },
        versions: async (id) => {
          const found = await versions(id);
          setRead(found);
          return found;
        },
      }}
      called="It"
    />
  );
}
