const shapes = {
  check: <path d="M4 10.5l4 4L16 6" />,
  attention: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 5.5v5.5M10 13.6v.9" />
    </>
  ),
  down: <path d="M5 8l5 5 5-5" />,
  up: <path d="M5 12l5-5 5 5" />,
  right: <path d="M8 5l5 5-5 5" />,
  flag: <path d="M5 18V3h10.5l-2.5 3.5 2.5 3.5H5" />,
  pencil: <path d="M3.5 16.5l.8-3.6L13.6 3.6l2.8 2.8-9.3 9.3zM11.6 5.6l2.8 2.8" />,
  star: <path d="M10 2.6l2.3 4.8 5.2.7-3.8 3.6.9 5.2-4.6-2.5-4.6 2.5.9-5.2L2.5 8.1l5.2-.7z" />,
  /** As the mark in the text: a box with a question mark. */
  needed: (
    <path d="M5.5 3h9A2.5 2.5 0 0 1 17 5.5v9a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 3 14.5v-9A2.5 2.5 0 0 1 5.5 3zM7.8 8a2.2 2.2 0 1 1 3.3 1.9c-.8.5-1.1.9-1.1 1.7M10 14v.1" />
  ),
  /** One goes and another comes. */
  suggested: <path d="M3 7h13M12.5 3.5L16 7l-3.5 3.5M17 13H4M7.5 9.5L4 13l3.5 3.5" />,
  note: <path d="M4 3.5h12v9L12 16.5H4zM7 7.5h6M7 11h3.5" />,
  more: <path d="M4.5 10h.01M10 10h.01M15.5 10h.01" />,
  handle: <path d="M7 4.5h.01M7 10h.01M7 15.5h.01M13 4.5h.01M13 10h.01M13 15.5h.01" />,
  person: (
    <path d="M10 10a3.25 3.25 0 1 0 0-6.5 3.25 3.25 0 0 0 0 6.5zM3.75 17a6.25 5 0 0 1 12.5 0" />
  ),
  menu: <path d="M3 5.5h14M3 10h14M3 14.5h10" />,
  find: <path d="M8.75 14.5a5.75 5.75 0 1 0 0-11.5 5.75 5.75 0 0 0 0 11.5zM13 13l4 4" />,
  close: <path d="M5 5l10 10M15 5L5 15" />,
  undo: <path d="M7.5 4L3.5 8l4 4M4 8h8a4.5 4.5 0 0 1 0 9H9" />,
  redo: <path d="M12.5 4l4 4-4 4M16 8H8a4.5 4.5 0 0 0 0 9h3" />,
  left: <path d="M2.5 4h15v12h-15zM7.5 4v12" />,
  details: <path d="M2.5 4h15v12h-15zM12.5 4v12" />,
  bullets: <path d="M8 5h10M8 10h10M8 15h10M3.5 5h.01M3.5 10h.01M3.5 15h.01" />,
  numbers: (
    <path d="M9 5h9M9 10h9M9 15h9M2.5 4l1.5-1v5M2.3 12.5c.3-1.2 2.7-1.2 2.7.2 0 1-2.7 2.6-2.7 3.3h2.9" />
  ),
  quote: <path d="M3 4.5v11M7.5 5h10M7.5 10h10M7.5 15h6" />,
  cite: (
    <path d="M4 15.5c2.6-1 4-2.9 4-5.5V4.5H3V10h2.5c0 1.6-.8 2.7-2.3 3.6zM13 15.5c2.6-1 4-2.9 4-5.5V4.5h-5V10h2.5c0 1.6-.8 2.7-2.3 3.6z" />
  ),
  tag: <path d="M3 3h7.2l7 7-7.2 7.2-7-7zM6.8 6.8h.01" />,
  photo: <path d="M2.5 4h15v12h-15zM3 14.5L7.5 10l3.5 3.5 2-2 4 4M13 7.5h.01" />,
  scene: <path d="M2.5 4h15M2.5 16h15M5 10h.01M10 10h.01M15 10h.01" />,
  info: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9v5.5M10 5.5v.9" />
    </>
  ),
};

/** Always beside words that say the same, or in a button that has a name. */
export function Icon({ name }: { name: keyof typeof shapes }) {
  return (
    <svg className={`icon icon-${name}`} aria-hidden="true" viewBox="0 0 20 20">
      {shapes[name]}
    </svg>
  );
}
