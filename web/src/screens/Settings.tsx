import { useId } from "react";
import { NavLink, Outlet } from "react-router";
import { useBackups } from "../backups";
import { useSession } from "../session";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";
import type { Scheme } from "../viewing/schemes";
import { Swatch } from "../viewing/Swatch";
import { useViewing } from "../viewing/viewing";

/** The list of sections, with the chosen one beside it. */
export function Settings() {
  const admin = useBackups() !== null;
  return (
    <Layout menu account>
      <div className="settings">
        <nav aria-label="Settings sections" className="sections">
          <NavLink to="/settings" end>
            Viewing
          </NavLink>
          <NavLink to="/settings/passkeys">Passkeys</NavLink>
          <NavLink to="/settings/recovery-code">Recovery code</NavLink>
          {admin && <NavLink to="/settings/backups">Backups</NavLink>}
          {admin && <NavLink to="/import">Bring in a Word file</NavLink>}
        </nav>
        <div className="section">
          <Outlet />
        </div>
      </div>
    </Layout>
  );
}

const choices: { scheme: Scheme; name: string; about: string }[] = [
  { scheme: "light", name: "Light", about: "Dark text on white, for a bright room" },
  { scheme: "dark", name: "Dark", about: "Pale text on near-black, for the evening" },
  {
    scheme: "contrast",
    name: "High contrast",
    about: "Black on white, heavy outlines, no gray text",
  },
];

export function ViewingSettings() {
  const { scheme, followDevice, setScheme, setFollowDevice } = useViewing();
  const id = useId();
  const keep = (chosen: Scheme) => {
    if (chosen === scheme) setScheme(chosen);
  };
  return (
    <>
      <Title>Viewing</Title>
      <fieldset className="schemes">
        <legend>Color scheme</legend>
        <div className="scheme-choices">
          {choices.map((choice) => (
            <label key={choice.scheme} className="scheme">
              <input
                type="radio"
                name="scheme"
                checked={scheme === choice.scheme}
                aria-labelledby={`${id}-${choice.scheme}`}
                aria-describedby={`${id}-${choice.scheme}-about`}
                onChange={() => {
                  setScheme(choice.scheme);
                }}
                // The one already checked reports no change, yet choosing it, by click or by
                // space bar, means to keep it and stop following the device.
                onClick={() => {
                  keep(choice.scheme);
                }}
                // Chromium sends no click for the space bar on a checked choice.
                onKeyUp={(event) => {
                  if (event.key === " ") keep(choice.scheme);
                }}
              />
              <Swatch scheme={choice.scheme} />
              <span className="scheme-name">
                <span id={`${id}-${choice.scheme}`}>{choice.name}</span>
                <Icon name="check" />
              </span>
              <span id={`${id}-${choice.scheme}-about`}>{choice.about}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="tick">
        <input
          type="checkbox"
          checked={followDevice}
          onChange={(event) => {
            setFollowDevice(event.target.checked);
          }}
        />
        Switch between light and dark when my device does
      </label>
      <p className="quiet">These choices are yours alone and apply on this device.</p>
    </>
  );
}

export function RecoverySettings() {
  const { startNewCode } = useSession();
  return (
    <>
      <Title>Recovery code</Title>
      <p>
        Your printed recovery code lets you sign in if you lose your device. It works once, and you
        get a new one each time you use it.
      </p>
      <p>
        If you cannot find the printed code, or someone else may have seen it, make a new one. The
        old code stops working right away, so have your printer ready.
      </p>
      <div className="actions">
        <Button kind="main" onClick={startNewCode}>
          Make a new recovery code
        </Button>
      </div>
    </>
  );
}
