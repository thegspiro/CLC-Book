import { useState } from "react";
import { Icon } from "../ui/Icon";

/** A button that copies this, and says so. */
export function Copy(props: {
  text: string;
  children: string;
  /** Of what, for those who only hear the button. */
  about?: string;
  /** Quieter, in a list of many. */
  quiet?: boolean;
}) {
  const { text, children, about, quiet = false } = props;
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch {
      setResult("failed"); // some browsers have no clipboard for a page
    }
  };
  return (
    <>
      <button
        type="button"
        className={quiet ? "link-button" : "button button-plain"}
        onClick={() => void copy()}
      >
        {children}
        {about !== undefined && <span className="sr-only">{` ${about}`}</span>}
      </button>
      <span className="copy-result" role="status">
        {result === "copied" && (
          <>
            <Icon name="check" />
            <span>Copied.</span>
          </>
        )}
        {result === "failed" && (
          <span>
            It could not be copied. Select it here: <span className="copy-by-hand">{text}</span>
          </span>
        )}
      </span>
    </>
  );
}
