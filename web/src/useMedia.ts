import { useSyncExternalStore } from "react";

/** Whether this is true of the device, such as "(pointer: fine)", also when it changes. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (tell) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", tell);
      return () => {
        list.removeEventListener("change", tell);
      };
    },
    () => window.matchMedia(query).matches,
  );
}
