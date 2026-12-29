import { Navigate } from "react-router";
import { useMe } from "../session";
import { lastPath } from "../writing/lastPlace";

/** "/" and "/write": the piece that was written in last on this device. */
export function LastPiece() {
  return <Navigate to={lastPath(useMe().user_key)} replace />;
}
