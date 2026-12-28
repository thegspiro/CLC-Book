import { useState } from "react";
import { messageFor } from "../messages";
import { Button } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";

/** Nothing can be shown until the server answers. */
export function Problem({ code, retry }: { code: string; retry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    await retry();
    setBusy(false);
  };
  return (
    <Layout sheet>
      <Title>The book cannot be reached</Title>
      <p role="alert">{messageFor(code)}</p>
      <p>Your work is kept on the server, so nothing you saved is lost.</p>
      <div className="actions">
        <Button kind="main" busy={busy} onClick={() => void again()}>
          Try again
        </Button>
      </div>
    </Layout>
  );
}
