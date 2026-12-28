const shapes = {
  check: <path d="M4 10.5l4 4L16 6" />,
  attention: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 5.5v5.5M10 13.6v.9" />
    </>
  ),
  info: (
    <>
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9v5.5M10 5.5v.9" />
    </>
  ),
};

/** Always beside words that say the same. */
export function Icon({ name }: { name: keyof typeof shapes }) {
  return (
    <svg className={`icon icon-${name}`} aria-hidden="true" viewBox="0 0 20 20">
      {shapes[name]}
    </svg>
  );
}
