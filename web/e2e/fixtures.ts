import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test as base,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "@playwright/test";
import { preview } from "vite";
import { run, sql, until } from "./run";
import { pressSignOut } from "./screen";

const web = fileURLToPath(new URL("..", import.meta.url));
const server = fileURLToPath(new URL("../../server", import.meta.url));
const python = process.env.E2E_PYTHON ?? "";

interface Stack {
  origin: string;
  /** The database, for sql(). */
  database: string;
  /** The folder for uploaded files. */
  data: string;
  /** Empties the database and returns a setup link for a new Test Admin. */
  newAdmin(): Promise<string>;
  /** Another link for the same person, as after losing every device. */
  setupLink(): Promise<string>;
  /** As for an update, or when the power goes. */
  stopServer(): Promise<void>;
  startServer(): Promise<void>;
  /** Signs in Test Admin without a passkey. Returns the name and value of the cookie. */
  newSession(): Promise<[string, string]>;
  /** The process that makes the PDFs, for when it is not there. */
  stopWorker(): Promise<void>;
  startWorker(): void;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer().on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  // As Docker does. A server ends only once every connection to it has.
  const late = setTimeout(() => {
    process.stdout.write(`${child.spawnargs.join(" ")} did not end in 10 s\n`);
    child.kill("SIGKILL");
  }, 10_000);
  await ended;
  clearTimeout(late);
}

/** A fingerprint reader that always says yes. Returns its id. */
export async function addReader(cdp: CDPSession): Promise<string> {
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      ...{ protocol: "ctap2", transport: "internal", hasResidentKey: true },
      ...{ hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    },
  });
  return authenticatorId;
}

/** What holds the passkeys of a device. */
interface Device {
  cdp: CDPSession;
  authenticatorId: string;
}

interface Fixtures {
  setupUrl: string;
  /** Goes on as if at another device, with none of the passkeys of the one before. */
  newDevice: () => Promise<Device>;
  watch: undefined;
}

interface Options {
  /**
   * Whether the browser has a stand-in for a passkey, as only Chromium does. Without one a test
   * begins signed in, and the site has a certificate of its own: WebKit takes a cookie that is
   * for safe connections only from https, also from this computer.
   */
  passkeys: boolean;
}

/** A certificate that is good for nothing but these tests. */
async function certificate(folder: string): Promise<{ key: string; cert: string }> {
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  await run("openssl", [
    ...["req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "2", "-subj", "/CN=localhost"],
    ...["-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert],
  ]);
  return { key: await readFile(key, "utf8"), cert: await readFile(cert, "utf8") };
}

/** Each worker has its own database, server, and site, so that no test meets another's account. */
export const test = base.extend<Fixtures, Options & { stack: Stack }>({
  passkeys: [true, { option: true, scope: "worker" }],
  stack: [
    async ({ passkeys }, use, worker) => {
      const database = `clcbook_${worker.workerIndex}`;
      const [apiPort, webPort] = [await freePort(), await freePort()];
      const origin = `${passkeys ? "http" : "https"}://localhost:${webPort}`;
      const data = await mkdtemp(join(tmpdir(), "clcbook-e2e-"));
      const env = {
        ...process.env,
        PUBLIC_ORIGIN: origin,
        DB_HOST: "127.0.0.1",
        DB_PORT: process.env.MYSQL_PORT,
        DB_NAME: database,
        DB_USER: "root",
        DB_PASSWORD: process.env.MYSQL_SECRET,
        DATA_DIR: data,
        BACKUP_DIR: data,
      };
      const setupLink = async () => {
        const args = ["-m", "clcbook.cli", "setup-link", "--name", "Test Admin"];
        const printed = await run(python, args, { cwd: server, env });
        const link = printed.split("\n").find((line) => line.startsWith(origin));
        if (link === undefined) throw new Error(`no link in: ${printed}`);
        return link;
      };

      await sql(`CREATE DATABASE ${database}`);
      await run(python, ["-m", "alembic", "upgrade", "head"], { cwd: server, env });
      const factory = ["--factory", "clcbook.app:from_environment"];
      const target = `http://127.0.0.1:${apiPort}`;
      let api: ChildProcess | null = null;
      const startServer = async () => {
        api ??= spawn(
          python,
          ["-m", "uvicorn", ...factory, "--port", String(apiPort), "--log-level", "warning"],
          { cwd: server, env, stdio: "inherit" },
        );
        await until("The server", 30, async () => {
          if (!(await fetch(`${target}/api/health`)).ok) throw new Error("not healthy");
        });
      };
      const stopServer = async () => {
        const running = api;
        api = null;
        if (running !== null) await stop(running);
      };
      let maker: ChildProcess | null = null;
      const startWorker = () => {
        maker ??= spawn(python, ["-m", "clcbook.cli", "work"], {
          ...{ cwd: server, env, stdio: "inherit" },
        });
      };
      const stopWorker = async () => {
        const running = maker;
        maker = null;
        if (running !== null) await stop(running);
      };
      try {
        await startServer();
        startWorker();
        const site = await preview({
          root: web,
          logLevel: "error",
          preview: {
            host: "localhost",
            port: webPort,
            strictPort: true,
            ...(passkeys ? {} : { https: await certificate(data) }),
            proxy: { "/api": { target } },
          },
        });
        try {
          await use({
            origin,
            database,
            data,
            ...{ setupLink, startServer, stopServer, startWorker, stopWorker },
            async newSession() {
              const file = fileURLToPath(new URL("session.py", import.meta.url));
              const path = { ...env, PYTHONPATH: server };
              const [name = "", token = ""] = (await run(python, [file], { env: path })).split(" ");
              return [name, token];
            },
            async newAdmin() {
              await startServer(); // if the test before ended without it
              startWorker();
              const tables = [
                ...["comment_replies", "comments"],
                ...["guest_devices", "guest_passwords", "shares"],
                ...["photo_folder_files", "photo_folder_runs"],
                ...["source_passages", "source_parts", "source_files", "uploads"],
                ...["import_answers", "imports", "exports", "jobs", "book_layout"],
                // What went into another piece or part goes with it.
                ...["outline_steps", "piece_versions", "pieces"],
                ...["source_versions", "sources", "citation_settings"],
                ...["photo_looks", "photo_files", "photo_versions", "photo_people", "photos"],
                ...["mention_refusals", "subject_links", "subject_versions", "subjects"],
                ...["audit_log", "challenges", "login_sessions", "setup_links"],
                ...["recovery_codes", "passkeys", "users"],
              ];
              // A transcript names its recording, which is in the same table.
              const apart = "UPDATE source_files SET recording_id = NULL;";
              await sql(
                `USE ${database}; ${apart} ${tables.map((t) => `DELETE FROM ${t};`).join(" ")}`,
              );
              return setupLink();
            },
          });
        } finally {
          await site.close();
        }
      } finally {
        await stopWorker();
        await stopServer();
        await sql(`DROP DATABASE ${database}`);
        await rm(data, { recursive: true });
      }
    },
    { scope: "worker", timeout: 60_000 },
  ],
  baseURL: async ({ stack }, use) => {
    await use(stack.origin);
  },
  setupUrl: async ({ stack, passkeys, context }, use) => {
    const link = await stack.newAdmin();
    if (passkeys) {
      await use(link);
      return;
    }
    const [name, value] = await stack.newSession();
    await context.addCookies([{ name, value, url: stack.origin, secure: true, httpOnly: true }]);
    await use(`${stack.origin}/outline`);
  },
  newDevice: [
    async ({ page, passkeys }, use) => {
      if (!passkeys) {
        await use(() => Promise.reject(new Error("There are no passkeys here. Skip this test.")));
        return;
      }
      const cdp = await page.context().newCDPSession(page);
      let current: string | undefined;
      const newDevice = async () => {
        // Chrome allows one built-in reader at a time.
        if (current !== undefined)
          await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: current });
        const authenticatorId = await addReader(cdp);
        current = authenticatorId;
        return { cdp, authenticatorId };
      };
      await newDevice();
      await use(newDevice);
    },
    { auto: true },
  ],
  // Fails on any page error, which includes everything the Content-Security-Policy blocks.
  watch: [
    async ({ page }, use) => {
      const problems: string[] = [];
      watchFor(page.context(), problems);
      await use(undefined);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

/** Of index.html, where Chrome needs it for the keys on the screen. Safari does not know it. */
const FOR_CHROME = 'Viewport argument key "interactive-widget" not recognized and ignored.';

const code = (page: Page) => page.locator(".code");

/** Collects every error on every page of a browser, as a second window or a phone is. */
export function watchFor(context: BrowserContext, problems: string[]): void {
  const isWebKit = context.browser()?.browserType().name() === "webkit";
  context.on("weberror", (error) => problems.push(String(error.error())));
  context.on("console", (message) => {
    // A refusal by the server, such as 401 when signed out, is logged by the browser.
    if (isWebKit && message.text() === FOR_CHROME) return;
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource"))
      problems.push(message.text());
  });
}

/** From a setup link to the outline. Returns the recovery code, if there were passkeys for it. */
export async function setUp(page: Page, setupUrl: string): Promise<string> {
  await page.goto(setupUrl);
  if (new URL(setupUrl).pathname === "/outline") {
    await expect(page.getByRole("heading", { name: "Outline", exact: true })).toBeVisible();
    return "";
  }
  await page.getByRole("button", { name: "Create passkey" }).click();
  return saveCode(page);
}

/** Past the page with the recovery code, to the outline. Returns the code. */
export async function saveCode(page: Page): Promise<string> {
  await expect(code(page)).toHaveText(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}-[0-9A-Z]{6}$/);
  const shown = (await code(page).textContent()) ?? "";
  await page.getByLabel("I have saved or printed this code").check();
  await page.getByRole("button", { name: "Continue" }).click();
  // The name of the person is on the screen before it too.
  await expect(page.getByRole("heading", { name: "Outline", exact: true })).toBeVisible();
  return shown;
}

export async function setUpAndSignOut(page: Page, setupUrl: string): Promise<string> {
  const shown = await setUp(page, setupUrl);
  await pressSignOut(page);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  return shown;
}

/**
 * How many pixels the content is wider than the page, without the room kept for a scrollbar.
 * Prints what is too wide.
 */
export async function overflow(page: Page): Promise<number> {
  const first = await tooWide(page);
  if (first.over <= 0) return first.over;
  // The head takes its narrow form a moment after the window: only what stays too wide is a fault.
  await page.waitForTimeout(300);
  const { over, wide } = await tooWide(page);
  if (over > 0) process.stdout.write(`${over} pixels too wide: ${wide.join("; ") || "nothing"}\n`);
  return over;
}

function tooWide(page: Page): Promise<{ over: number; wide: string[] }> {
  return page.evaluate(() => {
    const html = document.documentElement;
    const { width } = html.getBoundingClientRect();
    const all = [...document.querySelectorAll("*")].filter(
      (one) => one.getBoundingClientRect().right > width + 1 || one.scrollWidth > width + 1,
    );
    return {
      over: html.scrollWidth - Math.round(width),
      wide: all.map((one) => {
        const { left, right } = one.getBoundingClientRect();
        const name = `${one.localName}.${one.getAttribute("class") ?? ""}`;
        return `${name} ${Math.round(left)} to ${Math.round(right)}, inside ${one.scrollWidth}`;
      }),
    };
  });
}

export async function axeViolations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}
