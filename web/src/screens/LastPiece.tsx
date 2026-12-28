import { Navigate } from "react-router";
import { useMe } from "../session";
import { lastPlace } from "../writing/lastPlace";

/** "/" and "/write": the piece that was written in last on this device. */
export function LastPiece() {
  const last = lastPlace(useMe().user_key);
  return <Navigate to={last === null ? "/outline" : `/write/${last.piece}`} replace />;
}
