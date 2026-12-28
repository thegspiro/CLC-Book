import type { ReactNode } from "react";
import { Icon } from "./Icon";

interface Props {
  /** error is announced at once; attention needs the person; the others only tell. */
  tone: "error" | "attention" | "info" | "done";
  title?: string;
  children?: ReactNode;
}

const icons = { error: "attention", attention: "attention", info: "info", done: "check" } as const;

export function Notice({ tone, title, children }: Props) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "error" ? "alert" : undefined}>
      <Icon name={icons[tone]} />
      <div className="notice-body">
        {title !== undefined && <h2>{title}</h2>}
        {children}
      </div>
    </div>
  );
}
