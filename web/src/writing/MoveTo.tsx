import { useId, useLayoutEffect, useRef, useState, type SubmitEvent } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { PlaceLine } from "./places";
import type { Target } from "./types";

/** From this many places on, there is a field to search them. */
const MANY = 20;

export function MoveTo(props: {
  title: string;
  places: PlaceLine[];
  /** Null to leave it where it is. */
  onClose: (to: Target | null) => void;
}) {
  const { title, places, onClose } = props;
  const id = useId();
  const [chosen, setChosen] = useState(() => places.findIndex((place) => place.here));
  const [search, setSearch] = useState("");
  const [missing, setMissing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const words = search.trim().toLowerCase();
  const lines = places
    .map((place, index) => ({ ...place, index }))
    .filter(
      ({ to, label, within }) =>
        words === "" || (to !== null && `${label} ${within}`.toLowerCase().includes(words)),
    );
  const place = lines.find((line) => line.index === chosen);

  // Starts at the present place, which can be far down.
  useLayoutEffect(() => {
    list.current?.querySelector(":checked")?.scrollIntoView({ block: "center" });
  }, []);

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (place === undefined) setMissing(true);
    else onClose(place.here ? null : place.to);
  };
  return (
    <Dialog
      title={title}
      onClose={() => {
        onClose(null);
      }}
    >
      <form onSubmit={submit}>
        {places.filter(({ to }) => to !== null).length > MANY && (
          <div className="field">
            <label htmlFor={`${id}-search`}>Find a place</label>
            <input
              id={`${id}-search`}
              type="search"
              autoComplete="off"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setMissing(false);
              }}
            />
          </div>
        )}
        <div ref={list} role="radiogroup" aria-label="Places" className="places">
          {lines.map(({ label, within, depth, to, here, index }) =>
            to === null ? (
              <p key={index} className={`place-title depth-${depth}`}>
                {label}
              </p>
            ) : (
              <label key={index} className={`place depth-${words === "" ? depth : 0}`}>
                <input
                  type="radio"
                  name={`${id}-place`}
                  checked={chosen === index}
                  data-focus={here || undefined}
                  onChange={() => {
                    setChosen(index);
                    setMissing(false);
                  }}
                />
                <span>
                  {label}
                  {words !== "" && within !== "" && !label.includes(within) && (
                    <span className="quiet"> in {within}</span>
                  )}
                  {here && <span className="quiet"> (It is here now)</span>}
                </span>
              </label>
            ),
          )}
          {lines.length === 0 && <p>No place has that name.</p>}
        </div>
        {missing && (
          <p role="alert" className="field-error">
            Choose a place first.
          </p>
        )}
        <div className="actions">
          <Button
            onClick={() => {
              onClose(null);
            }}
          >
            Cancel
          </Button>
          <Button kind="main" type="submit">
            Move
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
