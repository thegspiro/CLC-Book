import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Start } from "./App";
import { takeSetupToken } from "./setupToken";
import "./viewing/schemes.css";
import "./fonts.css";
import "./styles.css";

// First of all, so that the secret in a setup link is in the address for as short as possible.
takeSetupToken();

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no root");
createRoot(root).render(
  <StrictMode>
    <Start origin={window.location.origin} />
  </StrictMode>,
);
