import { useEffect, useState } from "react";
import { usePhotos, useSavingNow } from "./PhotosProvider";
import type { TakenBack } from "./saving";

/**
 * What was typed for this photo and is on its way to the server goes back to whoever comes to it.
 * Null until then: what the server may have at this moment can only be waited for. If nothing was
 * changed in it, it goes on its way again afterwards.
 */
export function useTakenBack(photo: number): { of: number; taken: TakenBack | null } | null {
  const { saving } = usePhotos(false);
  const its = useSavingNow().find((one) => one.photo === photo);
  const isAway = its?.isAway ?? false;
  const [got, setGot] = useState<{ of: number; taken: TakenBack | null } | null>(null);
  const isHere = got?.of === photo;
  useEffect(() => {
    if (isHere || isAway) return;
    const taken = saving.takeBack(photo);
    // In development each effect runs twice, and the second time there is nothing left to take.
    setGot((now) => (now?.of === photo ? now : { of: photo, taken }));
  }, [isHere, isAway, saving, photo]);
  const back = isHere ? got.taken : null;
  useEffect(() => {
    if (back === null) return;
    return () => {
      saving.giveBack(photo, back);
    };
  }, [back, saving, photo]);
  return isHere ? got : null;
}
