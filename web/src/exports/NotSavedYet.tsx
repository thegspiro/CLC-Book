import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { listed } from "./words";

/** Asks before a file is made without the last words. */
export function NotSavedYet(props: {
  /** Of the file, as in "the PDF". */
  name: string;
  unsaved: readonly string[];
  onMake: () => void;
  onClose: () => void;
}) {
  const { name, unsaved, onMake, onClose } = props;
  return (
    <Dialog title="Some words are not saved yet" onClose={onClose}>
      <p>
        {`What you changed last in ${listed(unsaved)} is not saved yet, so it would not be in the ${name}.`}
      </p>
      <div className="actions">
        <Button
          onClick={() => {
            onClose();
            onMake();
          }}
        >
          Make it without them
        </Button>
        <Button kind="main" data-focus="" onClick={onClose}>
          Not yet
        </Button>
      </div>
    </Dialog>
  );
}
