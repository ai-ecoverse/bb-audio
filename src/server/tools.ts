import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Tool } from "@earendil-works/pi-ai";
import type { Device } from "../shared/devices.ts";
import type { Subject, UiCommand, View } from "../shared/protocol.ts";
import {
  commandGroups,
  printsCredential,
  resolveNames,
  type RunCli,
  splitCommand,
  summarize,
} from "./commands.ts";
import { decisionsFor, listDecisions } from "./decisions.ts";
import { linkThreads, MARK_THREADS, messageInput } from "./mentions.ts";
import type { GivenAnswer, Queue } from "./queue.ts";
import { ABOUT, deliver, listQueue, queueTools, tellAbout } from "./queue-tools.ts";
import { mostRelevant } from "./relevance.ts";
import {
  clip,
  excerpt,
  findProject,
  findThread,
  listThreads,
  type LookupOptions,
  rankProjects,
  rankTitles,
  type Thread,
  titleOf,
} from "./threads.ts";

type Sdk = BbPluginApi["sdk"];

export interface ToolHost {
  sdk: Sdk;
  view(): View;
  runCli: RunCli;
  /** Say something to the user later, once they are quiet. */
  news(text: string): void;
  /** Run a command in the page that is talking; rejects when it cannot. */
  ui(command: UiCommand): Promise<void>;
  /** Tell the user when this thread finishes. */
  watch(threadId: string): void;
  /** Hang up once the model has said goodbye. */
  hangUp(): void;
  /** Null where the Decisions plugin has no queue, or is not there. */
  queue: Queue | null;
  /** The page's app shows the card of what is being talked about. */
  showsCards: boolean;
  /** What the user talks on, or null where that is not known. */
  device: Device | null;
  /** What the conversation is about from now on. */
  about(subject: Subject | null): void;
  answered(answer: GivenAnswer): void;
  takenBack(answerId: string): void;
}

export interface Outcome {
  /** What the model reads. */
  text: string;
  /** What the user sees in the voice control, and memory keeps. */
  label?: string;
  ok: boolean;
}

export interface VoiceTool {
  description: string;
  properties: Record<string, { type: string; description: string; enum?: string[] }>;
  required: string[];
  run(args: Record<string, string>, host: ToolHost): Promise<Outcome>;
}

const THREAD = {
  type: "string",
  description:
    'The thread\'s title as the user said it, its id, or "current" for the thread on screen.',
};

const statusOf = (thread: Thread): string => {
  if (thread.archivedAt !== null) return "archived";
  if (thread.hasPendingInteraction === true) return "waiting for the user";
  return thread.runtime?.displayStatus ?? thread.status;
};

const describe = (thread: Thread): string =>
  `"${titleOf(thread)}" (${thread.id}, ${statusOf(thread)})`;

/** How many threads a list names to the model. */
const LISTED = 8;

/** After this the conversation goes on, and the result follows as news. */
const PATIENCE_MS = 15_000;

const failed = (text: string): Outcome => ({ text, ok: false });

/** "3 threads:" and the first few of them. */
const listing = (count: number, noun: string, shown: string[]): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}${count > shown.length ? `, the first ${shown.length} are` : ""}:\n${shown.join("\n")}`;

async function projectOnScreen({ sdk, view }: ToolHost): Promise<string | null> {
  const { threadId, projectId } = view();
  if (projectId !== null || threadId === null) return projectId;
  return (await sdk.threads.get({ threadId })).projectId;
}

const projectNamed = async (name: string, host: ToolHost): Promise<string | undefined> =>
  /^(current|this|this project)$/i.test(name)
    ? ((await projectOnScreen(host)) ?? undefined)
    : (await findProject(host.sdk, name))?.id;

async function withThread(
  args: Record<string, string>,
  host: ToolHost,
  work: (thread: Thread) => Promise<Outcome>,
  options: LookupOptions & { exact?: boolean } = {},
): Promise<Outcome> {
  const spoken = args.thread ?? "";
  const lookup = await findThread(host.sdk, spoken, host.view().threadId, options);
  if ("candidates" in lookup) {
    if (lookup.candidates.length === 0) return failed(`No thread matches "${spoken}".`);
    return failed(
      `More than one thread could be "${spoken}": ${lookup.candidates.map(describe).join("; ")}. Ask the user which one, then call again with its id.`,
    );
  }
  if (options.exact === true && !lookup.exact) {
    return failed(
      `The closest thread is ${describe(lookup.found)}, but the name differs. Ask the user to confirm, then call again with its id.`,
    );
  }
  host.about({ threadId: lookup.found.id, entryId: null });
  return work(lookup.found);
}

/** What the user would otherwise ask next about a thread that just opened. */
async function briefing({ sdk, device }: ToolHost, { id }: Thread): Promise<string> {
  const [reply, waiting] = await Promise.all([
    sdk.threads.output({ threadId: id }).then(
      ({ output }) => (output === null ? "It has not replied yet." : `Latest reply:\n${excerpt(output, 3000)}`),
      () => "Its latest reply could not be read.",
    ),
    listDecisions(sdk, { device, elsewhere: false }).then(
      (all) => all.find(({ threadId }) => threadId === id)?.asks ?? [],
      () => [],
    ),
  ]);
  return waiting.length === 0 ? reply : `Waits for the user:\n${waiting.join("\n")}\n${reply}`;
}

const OTHER_DEVICES = "other_devices";

/** Only offered in a talk that knows its device; elsewhere nothing is left out. */
const WHERE = {
  type: "string",
  enum: ["this_device", OTHER_DEVICES],
  description: `Leave out for what can be done on the device the user talks on; on the iPhone, what is for the Apple Watch or the car counts too. ${OTHER_DEVICES}: only what does not count there. Use that only when the user asks about other devices, or about something in particular that is not in the usual list.`,
};

export const voiceTools: Record<string, VoiceTool> = {
  show_thread: {
    description:
      "Open a thread on the user's screen. You get its state, its agent's latest reply and what waits for the user, to say in one sentence how it stands.",
    properties: { thread: THREAD },
    required: ["thread"],
    run: (args, host) =>
      withThread(
        args,
        host,
        async (thread) => {
          await host.ui({ kind: "thread", threadId: thread.id });
          return {
            text: `Now showing ${describe(thread)}.\n${await briefing(host, thread)}`,
            label: `Opened ${titleOf(thread)}`,
            ok: true,
          };
        },
        { guess: true },
      ),
  },
  find_threads: {
    description:
      "List threads, the ones the user most likely means first: by recency within a project, and otherwise also by how busy their project is. Use it to answer which threads exist, are running, or need the user.",
    properties: {
      query: { type: "string", description: "Words from the title. Leave out to list all." },
      project: {
        type: "string",
        description: 'Only threads of this project: its name, or "current" for the one on screen.',
      },
      status: {
        type: "string",
        enum: ["any", "running", "waiting", "archived"],
        description: "Only threads in this state: running, or waiting for the user.",
      },
    },
    required: [],
    async run(args, host) {
      let threads = await listThreads(host.sdk, args.status === "archived");
      const project = args.project?.trim() ?? "";
      const projectId = project === "" ? undefined : await projectNamed(project, host);
      if (project !== "" && projectId === undefined) return failed(`No project matches "${project}".`);
      const query = args.query?.trim() ?? "";
      const ranked = query === "" ? undefined : rankTitles(query, threads).map(({ thread }) => thread);
      threads = ranked?.filter((thread) => projectId === undefined || thread.projectId === projectId) ??
        mostRelevant(threads, projectId);
      if (args.status === "running") threads = threads.filter((thread) => thread.status === "active");
      if (args.status === "waiting") threads = threads.filter((thread) => thread.hasPendingInteraction === true);
      if (threads.length === 0) return { text: "No threads match.", ok: true };
      const names = new Map((await host.sdk.projects.list()).map(({ id, name }) => [id, name]));
      const shown = threads.slice(0, LISTED).map((thread) => {
        const name = names.get(thread.projectId);
        return projectId !== undefined || name === undefined ? describe(thread) : `${describe(thread)} in ${name}`;
      });
      return { text: listing(threads.length, "thread", shown), ok: true };
    },
  },
  find_projects: {
    description: "List projects, those with the most recent threads first, or the ones that fit a name.",
    properties: { query: { type: "string", description: "Words from the name. Leave out to list all." } },
    required: [],
    async run(args, host) {
      const projects = await rankProjects(host.sdk, args.query);
      if (projects.length === 0) return { text: "No projects match.", ok: true };
      const shown = projects
        .slice(0, LISTED)
        .map(({ id, name, recentThreads }) => `${name} (${id}), ${recentThreads} open threads active this week`);
      return { text: listing(projects.length, "project", shown), ok: true };
    },
  },
  read_thread: {
    description: "Read a thread's state and its agent's latest reply, to summarize for the user.",
    properties: { thread: THREAD },
    required: ["thread"],
    run: (args, host) =>
      withThread(
        args,
        host,
        async (thread) => {
          const { output } = await host.sdk.threads.output({ threadId: thread.id });
          const reply = output === null ? "It has not replied yet." : `Latest reply:\n${excerpt(output, 6000)}`;
          return { text: `${describe(thread)}\n${reply}`, label: `Read ${titleOf(thread)}`, ok: true };
        },
        { guess: true },
      ),
  },
  list_decisions: {
    description:
      "List what is waiting for the user: decision cards, open questions, approvals and failed threads. Use it for one thread or, without one, for all.",
    properties: { thread: { ...THREAD, description: `${THREAD.description} Leave out for all threads.` } },
    required: [],
    run(args, host) {
      const { queue, device } = host;
      const scope = { device, elsewhere: device !== null && args.where === OTHER_DEVICES };
      if (!args.thread?.trim()) {
        if (queue !== null) return listQueue(host, queue, null, scope.elsewhere);
        return listDecisions(host.sdk, scope).then((all) => ({ text: decisionsFor(all, null, scope), ok: true }));
      }
      return withThread(
        args,
        host,
        async (thread) =>
          queue === null
            ? { text: decisionsFor(await listDecisions(host.sdk, scope), thread.id, scope), ok: true }
            : listQueue(host, queue, thread.id, scope.elsewhere),
        { guess: true },
      );
    },
  },
  tell_thread: {
    description:
      "Send a message to a thread's agent, as the user. The thread opens on screen, and you hear when it finishes.",
    properties: {
      thread: THREAD,
      message: {
        type: "string",
        description:
          `The message, written as the user would type it: complete, in their words, without filler.${MARK_THREADS}`,
      },
    },
    required: ["thread", "message"],
    run(args, host) {
      if (host.queue !== null && args.about?.trim()) return tellAbout(args, host, host.queue);
      return withThread(args, host, async (thread) => {
        const { parts, plain, note } = await linkThreads(
          host.sdk,
          args.message?.trim() ?? "",
          host.view().threadId,
        );
        if (plain === "") return failed("The message is empty. Ask the user what to send.");
        const send = async () => {
          await host.sdk.threads.send({ threadId: thread.id, mode: "auto", input: [messageInput(parts)] });
          host.watch(thread.id);
        };
        const when = await deliver(host, { threadId: thread.id, title: titleOf(thread), plain, send });
        await host.ui({ kind: "thread", threadId: thread.id }).catch(() => undefined);
        return {
          text: `${when}, to ${describe(thread)}: ${plain}${note}`,
          label: `Told ${titleOf(thread)}: ${clip(plain, 140)}`,
          ok: true,
        };
      });
    },
  },
  archive_thread: {
    description: "Archive a thread. It can be brought back with unarchive_thread.",
    properties: { thread: THREAD },
    required: ["thread"],
    run: (args, host) =>
      withThread(
        args,
        host,
        async (thread) => {
          await host.sdk.threads.archive({ threadId: thread.id });
          return { text: `Archived ${describe(thread)}.`, label: `Archived ${titleOf(thread)}`, ok: true };
        },
        { exact: true },
      ),
  },
  unarchive_thread: {
    description: "Bring a thread back from the archive and open it.",
    properties: { thread: THREAD },
    required: ["thread"],
    run: (args, host) =>
      withThread(
        args,
        host,
        async (thread) => {
          await host.sdk.threads.unarchive({ threadId: thread.id });
          await host.ui({ kind: "thread", threadId: thread.id }).catch(() => undefined);
          return { text: `Unarchived ${describe(thread)}.`, label: `Unarchived ${titleOf(thread)}`, ok: true };
        },
        { archived: true },
      ),
  },
  stop_thread: {
    description: "Interrupt the work a thread's agent is doing now.",
    properties: { thread: THREAD },
    required: ["thread"],
    run: (args, host) =>
      withThread(
        args,
        host,
        async (thread) => {
          await host.sdk.threads.stop({ threadId: thread.id });
          return { text: `Stopped ${describe(thread)}.`, label: `Stopped ${titleOf(thread)}`, ok: true };
        },
        { exact: true },
      ),
  },
  show_project: {
    description: "Open a project on the user's screen.",
    properties: { project: { type: "string", description: "The project's name." } },
    required: ["project"],
    async run(args, host) {
      const spoken = args.project ?? "";
      const project = await findProject(host.sdk, spoken);
      if (project === undefined) return failed(`No project matches "${spoken}".`);
      await host.ui({ kind: "project", projectId: project.id });
      return { text: `Now showing the project ${project.name}.`, label: `Opened ${project.name}`, ok: true };
    },
  },
  start_thread: {
    description:
      "Start a new thread at once, with the task as its first message. Use it when the user says to start, kick off or have an agent do something; use draft_new_thread when they want to review the prompt first. The screen stays where it is.",
    properties: {
      prompt: { type: "string", description: `The task for the new thread, written out in full.${MARK_THREADS}` },
      project: {
        type: "string",
        description: 'The project\'s name, when the user named one. Leave it out for the project on screen.',
      },
      title: { type: "string", description: "A short title, only when the user gave one." },
    },
    required: ["prompt"],
    async run(args, host) {
      const named = args.project?.trim() ?? "";
      const projectId = named === "" ? await projectOnScreen(host) : await projectNamed(named, host);
      if (projectId === null) return failed("No project is on screen. Ask the user which project.");
      if (projectId === undefined) return failed(`No project matches "${named}".`);
      const { parts, plain, note } = await linkThreads(host.sdk, args.prompt ?? "", host.view().threadId);
      if (plain.trim() === "") return failed("The task is empty. Ask the user what the thread should do.");
      const title = args.title?.trim();
      const thread = await host.sdk.threads.spawn({
        projectId,
        environment: { type: "project-default" },
        input: [messageInput(parts)],
        ...(title ? { title } : {}),
        origin: "plugin",
        originPluginId: "audio",
      });
      host.watch(thread.id);
      const project = await host.sdk.projects.get({ projectId }).catch(() => undefined);
      const where = project === undefined ? "" : ` in ${project.name}`;
      return {
        text: `Started ${describe(thread)}${where}: ${plain}${note}`,
        label: `Started a thread${where}: ${clip(title || plain, 140)}`,
        ok: true,
      };
    },
  },
  draft_new_thread: {
    description:
      "Open the new-thread screen and add a prompt to the end of its draft, keeping what is already there. The user reviews it and presses send.",
    properties: {
      prompt: { type: "string", description: `The task for the new thread, written out in full.${MARK_THREADS}` },
      project: { type: "string", description: "The project's name, when the user named one." },
    },
    required: ["prompt"],
    async run(args, host) {
      const project = args.project ? await findProject(host.sdk, args.project) : undefined;
      if (args.project && project === undefined) return failed(`No project matches "${args.project}".`);
      const { parts, plain, note } = await linkThreads(host.sdk, args.prompt ?? "", host.view().threadId);
      await host.ui({ kind: "compose", prompt: plain, parts, projectId: project?.id });
      return {
        text: `The draft is on screen. The user has to send it.${note}`,
        label: "Drafted a new thread",
        ok: true,
      };
    },
  },
  dictate: {
    description:
      "Type text into the message box on the user's screen without sending it. Use it when the user dictates, or says to write or type something.",
    properties: {
      text: {
        type: "string",
        description: `The dictated text, punctuated, in the user's own words.${MARK_THREADS}`,
      },
    },
    required: ["text"],
    async run(args, host) {
      const { parts, plain, note } = await linkThreads(host.sdk, args.text ?? "", host.view().threadId);
      await host.ui({ kind: "insert", text: plain, parts });
      return { text: `Typed. The user has to send it.${note}`, label: "Typed your dictation", ok: true };
    },
  },
  look_at_screen: {
    description: "Find out which thread or project the user is looking at.",
    properties: {},
    required: [],
    async run(_args, host) {
      const { threadId, projectId } = host.view();
      if (threadId !== null) {
        return { text: `The thread ${describe(await host.sdk.threads.get({ threadId }))}.`, ok: true };
      }
      if (projectId !== null) {
        return { text: `The project ${(await host.sdk.projects.get({ projectId })).name}.`, ok: true };
      }
      return { text: "Neither a thread nor a project.", ok: true };
    },
  },
  bb_help: {
    description:
      "Look up bb's command line, which can do everything bb can. Without a command it lists all groups; with one, such as \"thread\" or \"thread update\", its subcommands and options.",
    properties: {
      command: { type: "string", description: 'The group or command, such as "automation" or "thread pin".' },
    },
    required: [],
    async run(args, host) {
      const words = splitCommand(args.command ?? "").filter((word) => !word.startsWith("-"));
      if (words.length === 0) return { text: await commandGroups(host.runCli), ok: true };
      const { output, code } = await host.runCli([...words, "--help"]);
      return { text: excerpt(output, 9000), ok: code === 0 };
    },
  },
  bb_command: {
    description:
      "Run a bb command, for anything no other tool does: pin or rename threads, automations, projects, machines, providers, terminals, plugins, settings, usage, updates and more. It runs at once. Automations are listed one project at a time, so say which project the answer covers. Look the syntax up with bb_help first, except for these: thread pin current; thread unpin current; thread unread current; thread update current --title \"New title\"; automation list --project current; settings usage; updates status; machine list; status.",
    properties: {
      command: {
        type: "string",
        description:
          'The command line without "bb", such as: thread update current --title "Release notes". Put text in double quotes. "current" stands for the thread on screen. After --project, "current" is the project on screen, and a project\'s name works too. Other threads need their id, which find_threads gives. There is no shell, so no pipes.',
      },
    },
    required: ["command"],
    async run(args, host) {
      const words = await resolveNames(splitCommand(args.command ?? ""), {
        threadId: host.view().threadId,
        projectId: await projectOnScreen(host),
        findProject: async (name) => (await findProject(host.sdk, name))?.id,
      });
      if (words.length === 0) return failed("The command is empty.");
      if (printsCredential(words)) {
        return failed("That prints a credential, which must not be read aloud. The user can run it in a terminal.");
      }
      const name = clip(`bb ${words.join(" ")}`, 140);
      const running = host.runCli(words);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), PATIENCE_MS);
      });
      const result = await Promise.race([running, late]).finally(() => clearTimeout(timer));
      if (result === undefined) {
        running.then(
          (done) => host.news(`The command "${name}" has ended. ${summarize(done)}`),
          (error) => host.news(`The command "${name}" failed: ${String(error)}`),
        );
        return { text: "It is still running. You will hear when it ends.", label: `Started ${name}`, ok: true };
      }
      const ok = result.code === 0;
      return { text: summarize(result), label: ok ? `Ran ${name}` : `Failed: ${name}`, ok };
    },
  },
  end_conversation: {
    description: "End this voice call when the user says goodbye to you or asks to hang up.",
    properties: {},
    required: [],
    async run(_args, host) {
      host.hangUp();
      return { text: "Say a short goodbye. The call ends after it.", ok: true };
    },
  },
};

const toolsWith = (queue: Queue | null): Record<string, VoiceTool> =>
  queue === null ? voiceTools : { ...voiceTools, ...queueTools(queue) };

/** What a tool takes in this talk, which for some depends on the Decisions plugin or the device. */
function parametersOf(name: string, { properties, required }: VoiceTool, queue: Queue | null, device: Device | null) {
  if (name === "list_decisions" && device !== null) return { properties: { ...properties, where: WHERE }, required };
  if (name === "tell_thread" && queue !== null) {
    return { properties: { ...properties, about: ABOUT }, required: ["message"] };
  }
  return { properties, required };
}

export const toolDefinitions = (queue: Queue | null, device: Device | null): Tool[] =>
  Object.entries(toolsWith(queue)).map(
    ([name, tool]) =>
      ({
        name,
        description: tool.description,
        parameters: { type: "object", ...parametersOf(name, tool, queue, device), additionalProperties: false },
      }) as unknown as Tool,
  );

export async function runTool(
  name: string,
  args: Record<string, unknown>,
  host: ToolHost,
): Promise<Outcome> {
  const tools = toolsWith(host.queue);
  const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
  if (tool === undefined) return failed(`There is no tool named ${name}.`);
  const texts: Record<string, string> = {};
  for (const [key, value] of Object.entries(args)) if (typeof value === "string") texts[key] = value;
  try {
    return await tool.run(texts, host);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { text: `That failed: ${reason}`, label: `${name.replaceAll("_", " ")} failed: ${reason}`, ok: false };
  }
}
