import { EarlierVersions } from "../forms/EarlierVersions";
import { way } from "./SubjectEditor";
import { useSubjects } from "./SubjectsProvider";
import type { Content, Subject } from "./types";

/** How a record was before each change. */
export function Versions({ subject, isChanged }: { subject: Subject; isChanged: boolean }) {
  const { versions, save, reload } = useSubjects();
  return (
    <EarlierVersions
      {...{ way, isChanged }}
      one={subject}
      contentOf={({ kind, thing, name, others, note }): Content => ({
        ...{ kind, thing, name, others, note },
      })}
      server={{ versions, save, reload }}
      called="It"
    />
  );
}
