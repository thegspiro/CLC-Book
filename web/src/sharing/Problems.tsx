import { useId } from "react";
import { Link } from "react-router";
import { Icon } from "../ui/Icon";
import type { Problem } from "./types";
import { aboutProblem, settleWords } from "./words";

/** What could give a real name away. Each is fixed where it is, or ticked as fine. */
export function Problems(props: {
  problems: readonly Problem[];
  /** The piece that is looked at, and its title. */
  at: { piece_id: number; title: string };
  isFine: (problem: Problem) => boolean;
  tick: (problem: Problem, isFine: boolean) => void;
}) {
  const { problems, at, isFine, tick } = props;
  const id = useId();
  const many = settleWords(problems);
  return (
    <>
      {many !== null && (
        <>
          <p>{many.says}</p>
          <div className="share-actions">
            {many.links.map(({ to, words }) => (
              <Link key={to} className="link link-tall" to={to}>
                {words}
              </Link>
            ))}
          </div>
        </>
      )}
      <ul className="checks">
        {problems.map((problem, index) => {
          const { says, excerpt, links } = aboutProblem(problem, at);
          const fine = isFine(problem);
          const about = `${id}-${index}`;
          return (
            <li key={problem.key} className={fine ? "check share-fine" : "check"}>
              <Icon name={fine ? "check" : "attention"} />
              <div>
                <div id={about}>
                  <p>{says}</p>
                  {excerpt !== "" && (
                    <p className="check-excerpt" dir="auto">
                      {excerpt}
                    </p>
                  )}
                </div>
                <div className="share-actions">
                  {links.map(({ to, words }) => (
                    <Link key={to} className="link link-tall" to={to}>
                      {words}
                    </Link>
                  ))}
                  <label className="tick">
                    <input
                      type="checkbox"
                      checked={fine}
                      aria-describedby={about}
                      onChange={(event) => {
                        tick(problem, event.target.checked);
                      }}
                    />
                    This is fine
                  </label>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
