import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";

/** Passkeys only work at the address they were made at. */
export function WrongAddress({ address }: { address: string }) {
  return (
    <Layout sheet>
      <Title>This is not the book’s address</Title>
      <p>You can only sign in at the book’s own address. Open it here:</p>
      <p>
        <a className="link link-tall address" href={address}>
          {address}
        </a>
      </p>
      <p className="quiet">Save that page as a bookmark, so you land in the right place.</p>
    </Layout>
  );
}
