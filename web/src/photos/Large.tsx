import { useState } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Picture } from "./Picture";
import type { Photo } from "./types";
import { captionWords } from "./words";

/** One photo, as large as there is room, and larger still for whoever looks for a face in it. */
export function Large({ photo }: { photo: Photo }) {
  const [isClose, setClose] = useState(false);
  const alt = captionWords(photo.caption).trim() || "A photo without a caption";
  const isReady = photo.state === "ready";
  const look = () => {
    if (isReady) setClose(true);
  };
  return (
    <div className="photo-large">
      <div className="photo-large-picture" onClick={look}>
        <Picture {...{ photo, alt }} size="large" />
      </div>
      {isReady && (
        <button type="button" className="tool photo-look" onClick={look}>
          Look closer
        </button>
      )}
      {isClose && (
        <Dialog
          title="Look closer"
          onClose={() => {
            setClose(false);
          }}
        >
          {/* It can be moved with the arrow keys, which needs the focus. */}
          <div className="photo-closer" role="group" aria-label="The photo" tabIndex={0}>
            <Picture {...{ photo, alt }} size="large" />
          </div>
          <div className="actions">
            <Button
              data-focus=""
              onClick={() => {
                setClose(false);
              }}
            >
              Close
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
