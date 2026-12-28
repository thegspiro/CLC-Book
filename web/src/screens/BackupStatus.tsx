import { useBackups, type BackupStatus } from "../backups";
import { messageFor } from "../messages";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";

const local = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" }).format(
    new Date(time),
  );

export function BackupSettings() {
  const backups = useBackups();
  if (backups === null) throw new Error("only the admin sees the backups");
  const { status, error, busy, check } = backups;
  return (
    <>
      <Title>Backups</Title>
      <p>
        Every night, the server saves a copy of everything you have written and of every file you
        have added.
      </p>
      {error !== null && (
        <Notice tone="error" title="The backups could not be checked.">
          <p>{messageFor(error)}</p>
        </Notice>
      )}
      {error === null && status === null && (
        <p className="loading" role="status">
          Checking the backups
        </p>
      )}
      {error === null && status !== null && <State status={status} />}
      <p>
        A backup on the same server does not protect against fire or theft, so now and then copy the
        backup folder to a drive that you keep somewhere else.
      </p>
      <div className="actions">
        <Button busy={busy} onClick={() => void check()}>
          Check again
        </Button>
      </div>
    </>
  );
}

function State({ status }: { status: BackupStatus }) {
  const { state, last_success, message, needs_attention } = status;
  const good =
    last_success === null
      ? "There is no good backup yet."
      : `Last good backup: ${local(last_success)}.`;
  switch (state) {
    case "ok":
      return (
        <Notice tone="done" title="Your backups are working.">
          {last_success !== null && <p>Last backup: {local(last_success)}.</p>}
        </Notice>
      );
    case "failed":
      return (
        <Notice tone="attention" title="The last backup failed.">
          {message !== null && <p className="reason">{message}</p>}
          <p>{good}</p>
          <p>
            Once this is put right, the server tries again by itself within an hour. To try at once,
            run this on the server:
          </p>
          <Command>docker compose run --rm backup backup-now</Command>
        </Notice>
      );
    case "late":
      return (
        <Notice tone="attention" title="The last backup is more than a day old.">
          {message !== null && <p className="reason">{message}</p>}
          <p>{good}</p>
          <StartBackups />
        </Notice>
      );
    case "never":
      return needs_attention ? (
        <Notice tone="attention" title="No backup has been made yet.">
          <p>There should have been one by now.</p>
          <StartBackups />
        </Notice>
      ) : (
        <Notice tone="info" title="No backup has been made yet.">
          <p>The first one is made within minutes of setting up. Check again a little later.</p>
        </Notice>
      );
  }
}

function StartBackups() {
  return (
    <>
      <p>The backup service may have stopped. To start it, run this on the server:</p>
      <Command>docker compose up -d</Command>
      <p>If this message is still here an hour later, look at what the service says:</p>
      <Command>docker compose logs --tail 50 backup</Command>
    </>
  );
}

/** Breaks between words only, since browsers would also break after the dashes of --tail. */
function Command({ children }: { children: string }) {
  const words = children.split(/(?<= )/);
  return (
    <code className="command">
      {words.map((word, index) => (
        <span key={index}>{word}</span>
      ))}
    </code>
  );
}
