/** `node write-csp.ts dist/index.html` prints the nginx file with that page's policy. */
import { readFileSync } from "node:fs";
import { nginxPolicy } from "./csp.ts";

const path = process.argv[2];
if (path === undefined) throw new Error("name the built index.html");
process.stdout.write(nginxPolicy(readFileSync(path, "utf8")));
