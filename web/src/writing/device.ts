const systems: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/CrOS/, "Chromebook"],
  [/Windows/, "Windows"],
  [/Mac/, "Mac"],
  [/Linux/, "Linux"],
];
const browsers: [RegExp, string][] = [
  [/Edg/, "Edge"],
  [/OPR/, "Opera"],
  [/SamsungBrowser/, "Samsung Internet"],
  [/Firefox|FxiOS/, "Firefox"],
  [/Chrome|CriOS/, "Chrome"],
  [/Safari/, "Safari"],
];

/** What this device can be called, so that a person can tell it from their others. */
export function deviceName({ userAgent, maxTouchPoints } = navigator): string {
  const nameIn = (all: [RegExp, string][]) => all.find(([sign]) => sign.test(userAgent))?.[1];
  let system = nameIn(systems);
  if (system === "Mac" && maxTouchPoints > 1) system = "iPad"; // it says it is a Mac
  return [nameIn(browsers) ?? "Browser", system].filter(Boolean).join(" on ");
}
