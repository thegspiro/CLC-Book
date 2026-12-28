/** The color schemes. schemes.css holds the same values for the page; a test compares them. */

export const schemes = {
  light: {
    bg: "#F4F4F2",
    page: "#FFFFFF",
    ink: "#1C1D21",
    mut: "#5A5C63", // quiet text
    line: "#D9D9D5",
    ctl: "#85868C", // outline of a control
    pri: "#27407A", // main button, links
    on: "#FFFFFF", // text on pri
    sel: "#E4E9F5", // selected
    acc: "#A8410A", // needs you
    aon: "#FFFFFF", // text on acc
    bw: "1px", // outline width
  },
  dark: {
    bg: "#202226",
    page: "#17181B",
    ink: "#E8E8EA",
    mut: "#A9ABB3",
    line: "#3A3D44",
    ctl: "#7F828B",
    pri: "#B3C6F5",
    on: "#14203F",
    sel: "#2C3654",
    acc: "#F2A566",
    aon: "#2B1503",
    bw: "1px",
  },
  contrast: {
    bg: "#FFFFFF",
    page: "#FFFFFF",
    ink: "#000000",
    mut: "#000000",
    line: "#000000",
    ctl: "#000000",
    pri: "#00209F",
    on: "#FFFFFF",
    sel: "#FFE94D",
    acc: "#8F1A00",
    aon: "#FFFFFF",
    bw: "2px",
  },
} as const;

export type Scheme = keyof typeof schemes;
