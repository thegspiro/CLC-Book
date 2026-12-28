import { Button } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";
import { HeldWords } from "../writing/HeldWords";

/** In place of a screen whose file could not be loaded. Only a new page asks for it again. */
export function Outdated() {
  return (
    <Layout menu account>
      <div className="column">
        <Title>Reload the page</Title>
        <p>
          This part of the site could not be loaded. The site may have been updated since you opened
          it, or there is no connection.
        </p>
        <HeldWords />
        <div className="actions">
          <Button
            kind="main"
            onClick={() => {
              window.location.reload();
            }}
          >
            Reload
          </Button>
        </div>
      </div>
    </Layout>
  );
}
