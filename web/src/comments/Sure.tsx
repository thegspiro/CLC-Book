import { Button } from "../ui/Button";

/** Asks before something is deleted. Whoever shows it gives the focus to what keeps it. */
export function Sure(props: {
  children: string;
  isBusy?: boolean;
  onKeep: () => void;
  onDelete: () => void;
}) {
  const { children, isBusy = false, onKeep, onDelete } = props;
  return (
    <div className="guest-comment-sure" role="group" aria-label="Delete it?">
      <p>{children}</p>
      <div className="actions">
        <Button data-part="keep" onClick={onKeep}>
          Keep it
        </Button>
        <Button busy={isBusy} onClick={onDelete}>
          Delete
        </Button>
      </div>
    </div>
  );
}
