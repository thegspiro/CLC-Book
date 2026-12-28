import { useId, type ReactNode } from "react";
import { Notice } from "./Notice";

/** Over the bottom of the window, so that it is seen wherever the page is and moves nothing. */
export function Float(props: { error: string | null; news: string | null; children: ReactNode }) {
  const { error, news, children } = props;
  const id = useId();
  if (error === null && news === null) return null;
  return (
    <div className="float" key={error ?? id}>
      <Notice tone={error === null ? "info" : "error"}>
        <p role={error === null ? "status" : undefined}>{error ?? news}</p>
        {children}
      </Notice>
    </div>
  );
}
