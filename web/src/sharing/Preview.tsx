import { useId, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useAction } from "../action";
import { apiFor } from "../api";
import { isUnanswered, sharingMessage } from "../messages";
import { Blocks } from "../reading/Blocks";
import type { Audience } from "../reading/types";
import { codeOf, useMe } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOutline } from "../writing/outline";
import { findHeading, findPiece, isPart, numbered, titled } from "../writing/tree";
import { WaitingWords } from "../writing/UnsentWords";
import { Problems } from "./Problems";
import { useTicks } from "./ticks";
import type { PreviewData, SharingData } from "./types";
import { usePreview } from "./usePreview";
import { useSharing } from "./useSharing";
import { NOTHING_WRITTEN, readers, settings, warningWords, whyNot } from "./words";

interface Props {
  piece_id: number;
  /** Null for the whole chapter. */
  heading_id: string | null;
}

/** One part as readers will get it, what to look at first, and the button that publishes it. */
export function Preview({ piece_id, heading_id }: Props) {
  const { user_key } = useMe();
  const { outline } = useOutline();
  const { sharing } = useSharing();
  const [search, setSearch] = useSearchParams();
  const audience: Audience = search.get("for") === "public" ? "public" : "guests";
  const { preview, error, isMaking, again } = usePreview(piece_id, heading_id, audience);
  const { isFine, tick, forget } = useTicks(`${user_key} ${piece_id} ${heading_id ?? ""}`);
  const publishing = useAction();
  const navigate = useNavigate();
  /** Something was another by the time the button was pressed. */
  const [hasChanged, setChanged] = useState(false);
  const id = useId();

  const piece = outline === null ? null : (findPiece(outline, piece_id)?.entry ?? null);
  const section =
    outline === null || heading_id === null
      ? undefined
      : findHeading(outline, { piece_id, heading_id });
  const chapter = piece === null || isPart(piece) ? null : numbered(piece);
  const name =
    [chapter, section && titled(section.title)].filter(Boolean).join(", ") ||
    (preview === null ? "" : titled(preview.title));

  const problems = preview?.problems ?? [];
  const left = problems.filter((problem) => !isFine(problem)).length;
  const isEmpty = preview?.warnings.some(({ code }) => code === NOTHING_WRITTEN) ?? false;
  const why = whyNot({ isMaking, isEmpty, left });
  const hasPassword = sharing?.passwords.some(({ canceled_at }) => canceled_at === null) ?? true;

  const publish = ({ digest }: PreviewData) =>
    void publishing.run(async () => {
      setChanged(false);
      const body = { piece_id, heading_id, audience, digest, fine: problems.map(({ key }) => key) };
      let now: SharingData;
      try {
        now = await apiFor(user_key).post<SharingData>("/sharing/publish", body);
      } catch (cause) {
        const code = codeOf(cause);
        // What is there now has to be looked at first. The ticks go by their keys, so they stay.
        if (code !== "changed_since" && code !== "names_left") throw cause;
        setChanged(true);
        again();
        return;
      }
      forget();
      const own = now.parts.filter((part) => part.heading_id === heading_id);
      const published = own.find((part) => part.piece_id === piece_id) ?? own[0];
      void navigate("/sharing", { state: { published: published?.id } });
    });

  return (
    <div className="export share-preview">
      <div className="share-head">
        <Title names={name === "" ? "Before you publish, CLC Book" : `Publish ${name}, CLC Book`}>
          Before you publish
        </Title>
        {name !== "" && <p className="lead">{name}</p>}
      </div>
      <WaitingWords />
      {error !== null ? (
        <Notice tone="error">
          <p>{sharingMessage(error)}</p>
          <div className="actions">
            <Button onClick={again}>Try again</Button>
            <ButtonLink to="/sharing">Back to Sharing</ButtonLink>
          </div>
        </Notice>
      ) : (
        <div className="share-columns">
          <div className="share-side">
            <fieldset className="plain">
              <legend>Who can read it</legend>
              {(["guests", "public"] as const).map((one) => (
                <div key={one}>
                  <label className="tick">
                    <input
                      type="radio"
                      name={id}
                      checked={audience === one}
                      aria-describedby={`${id}-${one}`}
                      onChange={() => {
                        publishing.clear();
                        setSearch({ for: one }, { replace: true });
                      }}
                    />
                    {settings[one].name}
                  </label>
                  <p id={`${id}-${one}`} className="quiet tick-about">
                    {settings[one].about}
                    {one === "public" && ". Search engines are asked not to list it."}
                  </p>
                </div>
              ))}
            </fieldset>
            {audience === "guests" && !hasPassword && (
              <Notice tone="attention">
                <p>
                  There is no guest password yet, so no guest could open it. You can add one on the
                  Sharing screen.
                </p>
              </Notice>
            )}
            {preview !== null && (
              <section className="export-part" aria-labelledby={`${id}-first`} aria-busy={isMaking}>
                <h2 id={`${id}-first`}>Look at this first</h2>
                <p>
                  Readers see published names in place of real ones. That hides a name, not a
                  person: whoever knows the story may still tell who is meant.
                </p>
                <Problems
                  {...{ problems, isFine, tick }}
                  at={{ piece_id, title: piece?.title ?? "" }}
                />
                {problems.length === 0 && (
                  <p className="share-note">
                    <Icon name="check" />
                    <span>No real name was found that should be hidden.</span>
                  </p>
                )}
                <Told {...preview} />
              </section>
            )}
            <div className="share-publish">
              <Button
                kind="main"
                busy={why !== null || publishing.busy}
                aria-describedby={why === null ? undefined : `${id}-why`}
                onClick={() => {
                  if (preview !== null) publish(preview);
                }}
              >
                Publish for {readers[audience]}
              </Button>
              <ButtonLink to="/sharing">Back to Sharing</ButtonLink>
            </div>
            {why !== null && (
              <p id={`${id}-why`} className="share-why">
                {why}
              </p>
            )}
            {hasChanged && (
              <Notice tone="error">
                <p>
                  Something in it was changed after this preview was made, so nothing was published.
                  The preview is made anew. Look at it again, then publish it. What you ticked is
                  still ticked where it is the same.
                </p>
              </Notice>
            )}
            {publishing.error !== null && (
              <Notice tone="error">
                <p>
                  {isUnanswered(publishing.error)
                    ? "No answer came, so it is not known whether it was published. Look on the Sharing screen before you try again."
                    : `Nothing was published. ${sharingMessage(publishing.error)}`}
                </p>
              </Notice>
            )}
          </div>
          <section className="share-page" aria-labelledby={`${id}-page`} aria-busy={isMaking}>
            <h2 id={`${id}-page`}>What readers will see</h2>
            <p role="status" className={isMaking ? "share-making" : "sr-only"}>
              {isMaking
                ? "Making the preview. This takes a second or two."
                : "The preview is ready."}
            </p>
            {preview !== null && (
              <div className="share-paper">
                <p className="share-paper-title">{preview.title}</p>
                <Blocks blocks={preview.blocks} idPrefix="preview" />
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** Nothing has to be done about these. */
function Told({ warnings, real_names }: PreviewData) {
  const said = warnings.filter(({ code }) => code !== NOTHING_WRITTEN);
  if (said.length === 0 && real_names.length === 0) return null;
  return (
    <>
      <h3>Good to know</h3>
      <ul className="share-notes">
        {real_names.length > 0 && (
          <li className="share-note">
            <Icon name="person" />
            <span>
              {real_names.length === 1
                ? "This person has no published name, so readers see the real one: "
                : "These people have no published name, so readers see their real ones: "}
              <strong>{new Intl.ListFormat("en-US").format(real_names)}</strong>.
            </span>
          </li>
        )}
        {said.map((warning) => (
          <li key={warning.code} className="share-note">
            <Icon name="info" />
            <span>{warningWords(warning)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
