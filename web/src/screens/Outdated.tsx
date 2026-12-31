import { Button } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";

/** In place of a screen whose file could not be loaded. Only a new page asks for it again. */
export function Outdated({ forReaders = false }: { forReaders?: boolean }) {
  return (
    // Readers have no account, and nothing of the app but the pages they were given.
    <Layout menu={!forReaders} account={!forReaders}>
      <div className="column">
        <Title>Reload the page</Title>
        <p>
          This part of the site could not be loaded. The site may have been updated since you opened
          it, or there is no connection.
        </p>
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
