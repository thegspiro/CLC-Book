const shapes = {
  check: <path d="M4 10.5l4 4L16 6" />,
  attention: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 5.5v5.5M10 13.6v.9" />
    </>
  ),
  down: <path d="M5 8l5 5 5-5" />,
  right: <path d="M8 5l5 5-5 5" />,
  flag: <path d="M5 18V3h10.5l-2.5 3.5 2.5 3.5H5" />,
  note: <path d="M4 3.5h12v9L12 16.5H4zM7 7.5h6M7 11h3.5" />,
  more: <path d="M4.5 10h.01M10 10h.01M15.5 10h.01" />,
  handle: <path d="M7 4.5h.01M7 10h.01M7 15.5h.01M13 4.5h.01M13 10h.01M13 15.5h.01" />,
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
