import { schemes, type Scheme } from "./schemes";

/** A small drawing of the app in a scheme. Its colors are attributes, which the site's
 * Content-Security-Policy allows, and it looks the same whatever scheme is in use. */
export function Swatch({ scheme }: { scheme: Scheme }) {
  const c = schemes[scheme];
  return (
    <svg className="swatch" aria-hidden="true" viewBox="0 0 220 132">
      <rect width="220" height="132" fill={c.bg} />
      <rect x="52" y="20" width="116" height="112" fill={c.page} />
      <path
        d="M0 20h220M52 20v112M168 20v112"
        stroke={c.line}
        strokeWidth={scheme === "contrast" ? 2.5 : 1}
      />
      <rect x="8" y="6" width="26" height="8" rx="3" fill={c.sel} />
      <rect x="6" y="40" width="40" height="11" rx="3" fill={c.sel} />
      <g stroke={c.ink} strokeWidth="3" strokeLinecap="round">
        <path d="M10 31h28M12 45h22M10 60h30M10 72h24M64 54h92M64 64h88M64 74h92M64 84h60" />
        <path d="M64 38h54" strokeWidth="6" />
        <path d="M178 58h32M178 68h26" />
      </g>
      <path d="M64 89h26" stroke={c.pri} strokeWidth="2" />
      <rect x="64" y="102" width="44" height="16" rx="4" fill={c.pri} />
      <path d="M74 110h24" stroke={c.on} strokeWidth="3" />
      <circle cx="180" cy="40" r="5" fill={c.acc} />
    </svg>
  );
}
