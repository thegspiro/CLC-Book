import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { run, sql, until } from "./run";

/** Starts a throwaway MySQL for the whole run, and removes it, and nothing else, at the end. */
export default async function start(): Promise<() => Promise<void>> {
  if (!process.env.E2E_PYTHON)
    throw new Error("Set E2E_PYTHON to the Python that has the server's packages.");
  if (!existsSync(new URL("../dist/index.html", import.meta.url)))
    throw new Error("Run `npm run build` first: these tests use the built app.");

  const secret = randomBytes(16).toString("hex");
  const container = await run("docker", [
    ...["run", "--detach", "--rm", "--tmpfs", "/var/lib/mysql"],
    ...["--publish", "127.0.0.1::3306", "--env", `MYSQL_ROOT_PASSWORD=${secret}`, "mysql:9.7"],
  ]);
  const stop = async () => {
    await run("docker", ["stop", "--time", "1", container]);
  };
  try {
    const address = await run("docker", ["port", container, "3306/tcp"]);
    // The workers inherit these.
    process.env.MYSQL_CONTAINER = container;
    process.env.MYSQL_SECRET = secret;
    process.env.MYSQL_PORT = address.split(":").at(-1);
    // Over TCP, which the image's first, temporary server does not listen on.
    await until("MySQL", 90, () => sql("SELECT 1"));
  } catch (error) {
    await stop();
    throw error;
  }
  return stop;
}
