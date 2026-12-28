import { useMe, useSession } from "../session";
import { ButtonLink } from "../ui/Button";
import { Notice } from "../ui/Notice";

/** About the person's passkeys: at most one thing to do, or nothing. */
export function Advice() {
  const { passkey_count } = useMe();
  const { state } = useSession();
  const arrival = state.status === "in" ? state.arrival : undefined;
  // Neither a recovery code nor a setup link turns off the passkeys that were there before.
  if (arrival === "recovery" || (arrival === "setup" && passkey_count > 1))
    return (
      <Notice tone="attention" title="If you lost a device">
        <p>
          Remove its passkey, so that it can no longer sign in.
          {arrival === "recovery" && " Then add a passkey on the device you are using now."}
        </p>
        <ButtonLink to="/settings/passkeys">Go to passkeys</ButtonLink>
      </Notice>
    );
  if (passkey_count === 1)
    return (
      <Notice tone="attention" title="You have one passkey">
        <p>
          If that device is lost or breaks, a second passkey on another device lets you keep signing
          in.
        </p>
        <ButtonLink to="/settings/passkeys">Add a second passkey</ButtonLink>
      </Notice>
    );
  return null;
}
