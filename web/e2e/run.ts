import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** Runs a command to its end and returns what it printed. */
export async function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  return (await execute(command, args, options)).stdout.trim();
}

/** Runs SQL as root in the throwaway MySQL. */
export async function sql(statements: string): Promise<void> {
  const { MYSQL_CONTAINER = "", MYSQL_SECRET = "" } = process.env;
  await run("docker", [
    ...["exec", "-e", `MYSQL_PWD=${MYSQL_SECRET}`, MYSQL_CONTAINER],
    ...["mysql", "-h127.0.0.1", "-uroot", "--default-character-set=utf8mb4", "-e", statements],
  ]);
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
