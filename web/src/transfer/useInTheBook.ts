import { useState } from "react";
import { useMe } from "../session";
import { useOnce } from "../useOnce";
import { importServer } from "./server";

/** Whether a Word file is in the book. Without an answer there is no link to what came of it. */
export function useInTheBook(): boolean {
  const { user_key, role } = useMe();
  const [hasFile, setHasFile] = useState(false);
  useOnce(() => {
    importServer(user_key)
      .inTheBook()
      .then(
        (files) => {
          setHasFile(files.length > 0);
        },
        () => undefined,
      );
  }, role === "admin");
  return hasFile;
}
