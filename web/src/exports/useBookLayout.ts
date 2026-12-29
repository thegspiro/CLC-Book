import { useState } from "react";
import { api } from "../api";
import { codeOf, useSession } from "../session";
import { useOnce } from "../useOnce";
import type { BookLayout } from "./types";

/** How the book looks, read when the screen opens. */
export function useBookLayout() {
  const { signedOut } = useSession();
  const [layout, setLayout] = useState<BookLayout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    setError(null);
    try {
      setLayout(await api.get<BookLayout>("/exports/layout"));
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_signed_in") signedOut(true);
      else setError(code);
    }
  };
  useOnce(load);
  return { layout, error, load };
}
