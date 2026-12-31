import { useState } from "react";
import { Notice } from "../ui/Notice";
import { nameOfPiece } from "./book";
import type { Desk } from "./desk";
import { Paged } from "./parts";
import { pictureAddress } from "./server";
import type { Picture } from "./types";
import { counted } from "../writing/words";

export function Pictures({ desk }: { desk: Desk }) {
  const { book, importId } = desk;
  const { pictures } = book.found;
  const by = new Map(pictures.map((one) => [`${one.n}`, one]));
  const blurred = pictures.filter(({ is_sharp }) => is_sharp === false).length;
  return (
    <>
      {pictures.length > 0 && (
        <Notice tone="info">
          <p>
            When you bring the book in, these go into your photos, and stand in the chapters where
            they stood in Word. One in a footnote goes into your photos only.
          </p>
        </Notice>
      )}
      {blurred > 0 && (
        <p>
          {`${counted(blurred, "picture is", "pictures are")} not sharp enough to print at the size ${blurred === 1 ? "it has" : "they have"} in Word. Once the book is in, you can give each a sharper file.`}
        </p>
      )}
      <Paged
        ids={[...by.keys()]}
        isWanted={() => true}
        isLeft={() => false}
        what={["picture", "pictures"]}
        none="No pictures were found in the file."
      >
        {(id) => {
          const one = by.get(id);
          return (
            one !== undefined && (
              <One picture={one} importId={importId} chapter={nameOfPiece(book, one.piece)} />
            )
          );
        }}
      </Paged>
    </>
  );
}

function One(props: { picture: Picture; importId: number; chapter: string }) {
  const { picture, importId, chapter } = props;
  const { n, caption, credit, can_be_shown, is_sharp } = picture;
  const [isBroken, setBroken] = useState(false);
  return (
    <div className="import-picture">
      <div className="import-picture-frame">
        {can_be_shown && !isBroken ? (
          <img
            src={pictureAddress(importId, n)}
            alt={caption === "" ? `Picture ${n + 1}, without a caption` : caption}
            loading="lazy"
            onError={() => {
              setBroken(true);
            }}
          />
        ) : (
          <p className="quiet">
            {isBroken
              ? "This picture could not be loaded. It is kept all the same."
              : "A browser cannot show this kind of picture. It is kept all the same."}
          </p>
        )}
      </div>
      <div className="import-picture-about">
        <p className="quiet" dir="auto">
          {chapter}
        </p>
        <p dir="auto">{caption === "" ? <span className="quiet">No caption</span> : caption}</p>
        {credit !== "" && (
          <p className="quiet" dir="auto">
            {credit}
          </p>
        )}
        {is_sharp === false && <p className="import-attention">Not sharp enough to print</p>}
      </div>
    </div>
  );
}
