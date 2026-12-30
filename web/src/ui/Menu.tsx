import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { forReaders, keysOf } from "../keyNames";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  /** For one of several of which one is on. */
  checked?: boolean;
  /** Which keys do the same, such as "Ctrl+B". */
  keys?: string;
  /** A line below it, for what the name alone does not say. */
  about?: string;
  /** Before it, only to be seen. */
  sign?: ReactNode;
}

interface Props {
  /** The name of the button, where what it shows does not say enough. */
  label?: string;
  className?: string;
  /** Kept on the button as data-part, to find it by. */
  part?: string;
  /** Among others that are one stop for the Tab key. */
  tabIndex?: number;
  /** It keeps its place and the focus, but does not open. */
  off?: boolean;
  /** Asked for only when it opens. A line is drawn between the groups. */
  items: () => MenuItem[][];
  children: ReactNode;
}

/** A button with a list of things to do. */
export function Menu(props: Props) {
  const { label, className = "button button-plain", part, off = false, items, children } = props;
  // Which choice has the focus first, or closed.
  const [open, setOpen] = useState<"first" | "last" | null>(null);
  const wrapper = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  const close = () => {
    setOpen(null);
  };
  return (
    <span
      ref={wrapper}
      className="menu-wrapper"
      // Held down it would press what it has just opened, or the button again and again.
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}
    >
      <button
        ref={button}
        type="button"
        className={className}
        data-part={part}
        tabIndex={props.tabIndex}
        aria-label={label}
        aria-disabled={off || undefined}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        aria-controls={open === null ? undefined : id}
        onClick={() => {
          if (!off) setOpen(open === null ? "first" : null);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          if (off) return;
          setOpen(event.key === "ArrowDown" ? "first" : "last");
        }}
      >
        {children}
      </button>
      {open !== null && (
        <List
          id={id}
          groups={items()}
          start={open}
          wrapper={wrapper}
          close={close}
          backToButton={() => {
            button.current?.focus();
          }}
        />
      )}
    </span>
  );
}

function List(props: {
  id: string;
  groups: MenuItem[][];
  start: "first" | "last";
  wrapper: React.RefObject<HTMLSpanElement | null>;
  close: () => void;
  backToButton: () => void;
}) {
  const { id, groups, start, wrapper, close, backToButton } = props;
  const list = useRef<HTMLDivElement>(null);
  const choices = () => [...(list.current?.querySelectorAll("button") ?? [])];

  // On the side of the button where there is room for it, before it is painted.
  useLayoutEffect(() => {
    const [menu, around] = [list.current, wrapper.current?.getBoundingClientRect()];
    if (menu === null || around === undefined) return;
    const { clientWidth, clientHeight } = document.documentElement;
    const below = clientHeight - around.bottom;
    menu.classList.toggle("menu-above", below < menu.offsetHeight + 8 && around.top > below);
    menu.classList.toggle("menu-left", around.left + menu.offsetWidth > clientWidth - 8);
    choices()
      .at(start === "first" ? 0 : -1)
      ?.focus({ preventScroll: true });
    menu.scrollIntoView({ block: "nearest" });
  }, [start, wrapper]);

  useEffect(() => {
    const outside = (event: Event) => {
      if (!(event.target instanceof Node && wrapper.current?.contains(event.target))) close();
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
    };
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const all = choices();
    const at = all.findIndex((choice) => choice === document.activeElement);
    let next: HTMLButtonElement | undefined;
    if (event.key === "ArrowDown") next = all[(at + 1) % all.length];
    else if (event.key === "ArrowUp") next = all.at(at - 1);
    else if (event.key === "Home") next = all[0];
    else if (event.key === "End") next = all.at(-1);
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // a dialog around it stays open
      backToButton();
      close();
      return;
    } else if (event.key === "Tab") {
      // From the button on, since the choice that has the focus is going away.
      backToButton();
      close();
      return;
    } else if (/^\S$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const letter = event.key.toLowerCase();
      next = [...all.slice(at + 1), ...all.slice(0, at + 1)].find((choice) =>
        (choice.querySelector("b") ?? choice).textContent.toLowerCase().startsWith(letter),
      );
    } else return;
    event.preventDefault();
    next?.focus();
  };

  return (
    <div ref={list} id={id} role="menu" className="menu-list" onKeyDown={onKeyDown}>
      {groups
        .filter((group) => group.length > 0)
        .map((group, index) => (
          <div key={index} role="group" className="menu-group">
            {group.map(({ label, onSelect, checked, keys, about, sign }) => (
              <button
                key={label}
                type="button"
                role={checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={checked}
                aria-keyshortcuts={keys === undefined ? undefined : forReaders(keys)}
                tabIndex={-1}
                onClick={() => {
                  backToButton();
                  close();
                  onSelect();
                }}
              >
                {sign !== undefined && <span aria-hidden="true">{sign}</span>}
                {about === undefined ? (
                  label
                ) : (
                  <span className="menu-words">
                    <b>{label}</b> <span>{about}</span>
                  </span>
                )}
                {keys !== undefined && <kbd aria-hidden="true">{keysOf(keys)}</kbd>}
              </button>
            ))}
          </div>
        ))}
    </div>
  );
}
