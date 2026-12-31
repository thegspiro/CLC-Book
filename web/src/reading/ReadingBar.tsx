import { Link } from "react-router";
import { useAction } from "../action";
import { api } from "../api";
import { messageFor } from "../messages";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import type { Scheme } from "../viewing/schemes";
import { textSizes, useViewing, type TextSize } from "../viewing/viewing";

const schemeNames: Record<Scheme, string> = {
  light: "Light",
  dark: "Dark",
  contrast: "High contrast",
};
const sizeNames: Record<TextSize, string> = {
  16: "Small text",
  18: "Medium text",
  20: "Large text",
  22: "Larger text",
  24: "Largest text",
};

interface Props {
  book: string;
  isGuest: boolean;
  /** The guest has left, and may see nothing more of what was for guests. */
  left: () => void;
}

/** The bar over all that readers see. */
export function ReadingBar({ book, isGuest, left }: Props) {
  const { busy, error, run } = useAction();
  const leave = () =>
    void run(async () => {
      await api.post("/read/leave");
      left();
    });
  return (
    <>
      <Link className="brand reader-brand" to="/read">
        {book}
      </Link>
      <div className="reader-tools">
        <ViewingMenu />
        {isGuest && (
          <Button busy={busy} onClick={leave}>
            Leave
          </Button>
        )}
      </div>
      {isGuest && error !== null && (
        <Notice tone="error">
          <p>You have not left yet. {messageFor(error)}</p>
        </Notice>
      )}
    </>
  );
}

function ViewingMenu() {
  const viewing = useViewing();
  const { scheme, followDevice, textSize } = viewing;
  const items = (): MenuItem[][] => [
    [
      ...(Object.keys(schemeNames) as Scheme[]).map((one) => ({
        label: schemeNames[one],
        checked: !followDevice && one === scheme,
        onSelect: () => {
          viewing.setScheme(one);
        },
      })),
      {
        label: "Same as my device",
        checked: followDevice,
        onSelect: () => {
          viewing.setFollowDevice(true);
        },
      },
    ],
    textSizes.map((size) => ({
      label: sizeNames[size],
      checked: size === textSize,
      onSelect: () => {
        viewing.setTextSize(size);
      },
    })),
  ];
  return (
    <Menu className="button button-plain reader-viewing" items={items}>
      Viewing
      <Icon name="down" />
    </Menu>
  );
}
