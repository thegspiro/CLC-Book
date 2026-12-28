import { useAction } from "./action";
import { api } from "./api";
import { promptForPasskey, type Ceremony } from "./passkeys";
import type { Me } from "./session";

/** Signing in with a passkey, from the button to the answer. */
export function useSignIn(arrived: (me: Me) => void) {
  const { busy, error, run } = useAction();
  const signIn = () =>
    void run(async () => {
      const { challenge_id, options } = await api.post<Ceremony>("/auth/options");
      const credential = await promptForPasskey(options);
      if (credential === null) return;
      arrived(await api.post<Me>("/auth/verify", { challenge_id, credential }));
    });
  return { busy, error, signIn };
}
