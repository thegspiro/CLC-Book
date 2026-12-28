import { Notice } from "../ui/Notice";
import { useTypedAhead } from "./typedAhead";

/** What was typed for a chapter that did not open to write in, so that it can be copied. */
export function HeldWords({ inNotice = false }: { inNotice?: boolean }) {
  const words = useTypedAhead();
  if (words === "") return null;
  const said = (
    <>
      <p>This is not in the text. Copy what you typed if you want to keep it:</p>
      <p className="held-words">{words}</p>
    </>
  );
  return inNotice ? <Notice tone="attention">{said}</Notice> : said;
}
