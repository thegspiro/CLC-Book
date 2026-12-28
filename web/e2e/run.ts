import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Runs a command to its end and returns what it printed. */
export async function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
  input?: string,
): Promise<string> {
  const running = execute(command, args, options);
  // A command that ended before it read this says why by itself.
  running.child.stdin?.on("error", () => undefined).end(input);
  return (await running).stdout.trim();
}

/** Runs SQL as root in the throwaway MySQL. */
export async function sql(statements: string): Promise<void> {
  const { MYSQL_CONTAINER = "", MYSQL_SECRET = "" } = process.env;
  // Not as an argument, which can only be so long.
  const args = [
    ...["exec", "-i", "-e", `MYSQL_PWD=${MYSQL_SECRET}`, MYSQL_CONTAINER],
    ...["mysql", "-h127.0.0.1", "-uroot", "--default-character-set=utf8mb4"],
  ];
  await run("docker", args, {}, statements);
}

export async function until(what: string, seconds: number, ready: () => Promise<unknown>) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    try {
      await ready();
      return;
    } catch (error) {
      if (Date.now() > deadline)
        throw new Error(`${what} was not ready in ${seconds} s`, { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}
