import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { excerpt } from "./threads.ts";

export interface CommandResult {
  output: string;
  /** null when the command was stopped before it finished. */
  code: number | null;
}

/** Runs `bb` with these arguments. Never through a shell. */
export type RunCli = (args: string[]) => Promise<CommandResult>;

/** Long enough for an update or an install, short enough to end a command that only watches. */
const MAX_RUN_MS = 10 * 60_000;
const MAX_OUTPUT = 400_000;

/**
 * The CLI of the bb this plugin runs in, as the user: the server's environment
 * names no thread, so messages do not look as if an agent had sent them.
 */
export function bbCli(serverUrl: string): RunCli {
  return (args) =>
    new Promise((resolve, reject) => {
      const script = process.env.BB_CLI;
      const [file, first] = script ? [process.execPath, [script]] : ["bb", []];
      const child = spawn(file, [...first, ...args], {
        cwd: homedir(),
        env: { ...process.env, BB_SERVER_URL: serverUrl, NO_COLOR: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: MAX_RUN_MS,
      });
      let output = "";
      const collect = (text: string) => {
        if (output.length < MAX_OUTPUT) output += text;
      };
      child.stdout.setEncoding("utf8").on("data", collect);
      child.stderr.setEncoding("utf8").on("data", collect);
      child.on("error", reject);
      child.on("close", (code) => resolve({ output: stripVTControlCharacters(output).trim(), code }));
    });
}

/** Splits a command line into arguments, honouring quotes and backslashes and nothing else. */
export function splitCommand(line: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!;
    if (char === "\\" && quote !== "'" && at + 1 < line.length) {
      at += 1;
      word = (word ?? "") + line[at];
    } else if (quote !== undefined) {
      if (char === quote) quote = undefined;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= "";
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? "") + char;
    }
  }
  if (quote !== undefined) throw new Error(`The command has an unclosed ${quote}. Put text with an apostrophe in double quotes.`);
  if (word !== undefined) words.push(word);
  return words[0] === "bb" ? words.slice(1) : words;
}

export interface OnScreen {
  threadId: string | null;
  projectId: string | null;
  /** The id of a project the user named, if there is one. */
  findProject(name: string): Promise<string | undefined>;
}

const NOT_SHOWN = "Nothing like that is on screen, so ask the user which one.";

/**
 * Puts ids where the command line has what the user would say: "current" or
 * --self for the thread on screen, and after --project "current" or a name.
 */
export async function resolveNames(args: string[], screen: OnScreen): Promise<string[]> {
  const shown = (id: string | null): string => {
    if (id === null) throw new Error(NOT_SHOWN);
    return id;
  };
  const resolved: string[] = [];
  for (const [at, arg] of args.entries()) {
    if (args[at - 1] === "--project" && !arg.startsWith("proj_")) {
      const id = arg === "current" ? shown(screen.projectId) : await screen.findProject(arg);
      if (id === undefined) throw new Error(`No project matches "${arg}".`);
      resolved.push(id);
    } else {
      resolved.push(arg === "current" || arg === "--self" ? shown(screen.threadId) : arg);
    }
  }
  return resolved;
}

/** Their output is a credential, which would go to the voice provider and be read aloud. */
const CREDENTIALS = [
  ["access", "pair"],
  ["plugin", "token"],
  ["connect", "machine-code"],
];

export function printsCredential(args: string[]): boolean {
  const words = args.filter((arg) => !arg.startsWith("-"));
  return CREDENTIALS.some((path) => path.every((word, at) => words[at] === word)) && !args.includes("--help");
}

export const summarize = ({ output, code }: CommandResult): string => {
  const text = output === "" ? "It printed nothing." : excerpt(output, 6000);
  if (code === 0) return `Done.\n${text}`;
  return `${code === null ? "It was stopped before it finished." : `It failed with exit code ${code}.`}\n${text}`;
};

/** The command groups, bb's own and those its plugins add. */
export async function commandGroups(run: RunCli): Promise<string> {
  const [core, plugins] = await Promise.all([run(["--help"]), run(["plugin", "list"])]);
  const own = core.output.split(/^Commands:$/m)[1]?.split(/^\S/m)[0]?.trimEnd() ?? core.output;
  const added = [...plugins.output.matchAll(/^\s*command: bb (.+)$/gm)].map(([, line]) => `  ${line}`);
  return `Commands of bb:${own}\nAdded by plugins:\n${added.join("\n")}`;
}
