/** Tells an open page that the site was updated. The page has the id of its own build in it. */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

/** Puts the same id in index.html and in build.json. It is made of nothing but the built files. */
export function buildId(): Plugin {
  let id = "";
  return {
    name: "build-id",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(page, { bundle = {} }) {
        const hash = createHash("sha256").update(page);
        for (const name of Object.keys(bundle).sort()) {
          const file = bundle[name];
          if (file === undefined || name.endsWith(".html")) continue;
          hash.update(name).update(file.type === "chunk" ? file.code : file.source);
        }
        id = hash.digest("hex").slice(0, 16);
        return [{ tag: "meta", attrs: { name: "build", content: id }, injectTo: "head" }];
      },
    },
    writeBundle({ dir = "dist" }) {
      writeFileSync(join(dir, "build.json"), `${JSON.stringify({ build: id })}\n`);
    },
  };
}
