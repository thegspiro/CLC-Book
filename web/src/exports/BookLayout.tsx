import { useId } from "react";
import { exportMessage } from "../messages";
import { useMe } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { may } from "../writing/places";
import { useBookLayout } from "./useBookLayout";
import { lookName, sizeName } from "./words";

/** How the book looks now, and the way to change it. */
export function BookLayout() {
  const { layout, error, load } = useBookLayout();
  const { role } = useMe();
  const id = useId();
  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id}>The look of your book</h2>
      {error !== null && (
        <Notice tone="error">
          <p>{`The look could not be read. ${exportMessage(error)}`}</p>
          <Button onClick={() => void load()}>Try again</Button>
        </Notice>
      )}
      {layout === null && error === null && (
        <p className="loading" role="status">
          Looking up how it is set
        </p>
      )}
      {layout !== null && (
        <>
          <dl className="look-now">
            <div>
              <dt>Look</dt>
              <dd>{lookName(layout.look)}</dd>
            </div>
            <div>
              <dt>Page size</dt>
              <dd>{sizeName(layout.page_size)}</dd>
            </div>
            <div>
              <dt>Title</dt>
              <dd>{layout.title === "" ? "None yet" : layout.title}</dd>
            </div>
          </dl>
          {may(role, "arrange the book") && (
            <div className="actions">
              <ButtonLink to="/export/layout">Change the look</ButtonLink>
            </div>
          )}
        </>
      )}
    </section>
  );
}
