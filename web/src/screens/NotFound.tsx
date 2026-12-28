import { ButtonLink } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";

export function NotFound() {
  return (
    <Layout menu account>
      <div className="column">
        <Title>There is no page here</Title>
        <p>The address may have a typing mistake, or the page may have moved.</p>
        <div className="actions">
          <ButtonLink kind="main" to="/outline">
            Go to the outline
          </ButtonLink>
        </div>
      </div>
    </Layout>
  );
}
