import { Button } from "./Button";
import { Dialog } from "./Dialog";

/** What signing out means for words that the browser could not keep. */
export const onlyInWindow =
  "This browser cannot keep them, so they are only in this window, and are lost when it closes. Copy them first, or wait until they are saved.";

/** Before a page is left whose last words are not saved. */
export function NotSaved(props: {
  title?: string;
  words: string;
  /** What the button to go on says. */
  go: string;
  onGo: () => void;
  onClose: () => void;
}) {
  const { title = "Your last words are not saved", words, go, onGo, onClose } = props;
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{words}</p>
      <div className="actions">
        <Button
          onClick={() => {
            onClose();
            onGo();
          }}
        >
          {go}
        </Button>
        <Button kind="main" data-focus="" onClick={onClose}>
          Stay here
        </Button>
      </div>
    </Dialog>
  );
}
