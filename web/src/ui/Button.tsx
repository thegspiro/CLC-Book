import type { ComponentProps, ReactNode } from "react";
import { Link } from "react-router";

type Kind = "main" | "plain";

interface Props extends Omit<ComponentProps<"button">, "className" | "disabled"> {
  /** One main button per screen. */
  kind?: Kind;
  /** Working: it keeps its words, its place, and the focus, and ignores presses. */
  busy?: boolean;
}

export function Button({ kind = "plain", busy = false, type = "button", onClick, ...rest }: Props) {
  return (
    <button
      {...rest}
      type={type}
      className={`button button-${kind}`}
      aria-disabled={busy || undefined}
      onClick={(event) => {
        if (busy) event.preventDefault();
        else onClick?.(event);
      }}
    />
  );
}

export function ButtonLink(props: { to: string; kind?: Kind; children: ReactNode }) {
  const { to, kind = "plain", children } = props;
  return (
    <Link to={to} className={`button button-${kind}`}>
      {children}
    </Link>
  );
}
