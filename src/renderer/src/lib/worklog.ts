/**
 * Ported from Odrie (src/lib/worklog.ts), the owner's project.
 * The work-log vocabulary: how every agent's tool calls read in plain words.
 * Each CLI names its tools differently; here each name becomes an action, and
 * each action knows how to say itself while running, when done, when it failed
 * and when several are counted together. Pure: no React, no app state.
 */
import type { ThoughtItem, ToolItem, WorkItem } from "@shared/agent";

interface Action {
  /** "Reading" */
  ing: string;
  /** "Read" */
  past: string;
  /** "read": follows "Couldn't" */
  base: string;
  /** what one / several of them are called in a group summary */
  one: string;
  many: (n: number) => string;
  /** shown when a row has no target of its own, e.g. "Updated the plan" */
  bare?: string;
  /** how the target is written */
  show?: "file" | "code" | "quote" | "host" | "text" | "none";
  /** what the target relates to the verb: "Searched for …" */
  prep?: string;
  /** the action ran even if it reports failure (a command that exits 1) */
  ran?: boolean;
  /** count distinct targets: reading one file three times is one file */
  distinct?: boolean;
}

const n = (noun: string) => (k: number) => `${k} ${noun}`;
const times = (what: string) => (k: number) => (k === 2 ? `${what} twice` : `${what} ${k} times`);

const ACTIONS = {
  /* files */
  read: { ing: "Reading", past: "Read", base: "read", one: "a file", many: n("files"), bare: "a file", show: "file", distinct: true },
  readMany: { ing: "Reading", past: "Read", base: "read", one: "several files", many: n("sets of files"), bare: "several files", show: "text" },
  viewImage: { ing: "Viewing", past: "Viewed", base: "view", one: "an image", many: n("images"), bare: "an image", show: "file", distinct: true },
  list: { ing: "Listing", past: "Listed", base: "list", one: "a folder", many: n("folders"), bare: "files", show: "file", distinct: true },
  find: { ing: "Finding files", past: "Found files", base: "find files", one: "", many: (k) => `${k} times`, show: "code", prep: "matching" },
  search: { ing: "Searching", past: "Searched", base: "search", one: "the code", many: times("the code"), bare: "the code", show: "quote", prep: "for" },
  outline: { ing: "Outlining", past: "Outlined", base: "outline", one: "a file", many: n("files"), bare: "a file", show: "file", distinct: true },
  edit: { ing: "Editing", past: "Edited", base: "edit", one: "a file", many: n("files"), bare: "a file", show: "file", distinct: true },
  patch: { ing: "Applying", past: "Applied", base: "apply", one: "a patch", many: n("patches"), bare: "a patch", show: "file", prep: "a patch to" },
  write: { ing: "Writing", past: "Wrote", base: "write", one: "a file", many: n("files"), bare: "a file", show: "file", distinct: true },
  create: { ing: "Creating", past: "Created", base: "create", one: "a file", many: n("files"), bare: "a file", show: "file", distinct: true },
  remove: { ing: "Deleting", past: "Deleted", base: "delete", one: "a file", many: n("files"), bare: "a file", show: "file", distinct: true },
  move: { ing: "Moving", past: "Moved", base: "move", one: "a file", many: n("files"), bare: "a file", show: "file" },
  copy: { ing: "Copying", past: "Copied", base: "copy", one: "a file", many: n("files"), bare: "a file", show: "file" },
  mkdir: { ing: "Creating", past: "Created", base: "create", one: "a folder", many: n("folders"), bare: "a folder", show: "file" },
  undo: { ing: "Undoing", past: "Undid", base: "undo", one: "an edit", many: n("edits"), bare: "an edit", show: "file", prep: "edits to" },
  notebookEdit: { ing: "Editing", past: "Edited", base: "edit", one: "a notebook", many: n("notebooks"), bare: "a notebook", show: "file", distinct: true },
  notebookRun: { ing: "Running", past: "Ran", base: "run", one: "a notebook cell", many: n("notebook cells"), bare: "a notebook cell", show: "none", ran: true },

  /* shell */
  shell: { ing: "Running", past: "Ran", base: "run", one: "a command", many: n("commands"), bare: "a command", show: "code", ran: true },
  test: { ing: "Running tests", past: "Ran tests", base: "run tests", one: "", many: (k) => (k === 2 ? "twice" : `${k} times`), show: "code", prep: "with", ran: true },
  build: { ing: "Building", past: "Built", base: "build", one: "the project", many: times("the project"), bare: "the project", show: "code", prep: "with", ran: true },
  check: { ing: "Checking", past: "Checked", base: "check", one: "the code", many: times("the code"), bare: "the code", show: "code", prep: "with", ran: true },
  format: { ing: "Formatting", past: "Formatted", base: "format", one: "the code", many: times("the code"), bare: "the code", show: "code", prep: "with", ran: true },
  install: { ing: "Installing", past: "Installed", base: "install", one: "packages", many: times("packages"), bare: "packages", show: "code", prep: "with", ran: true },
  gitLook: { ing: "Checking", past: "Checked", base: "check", one: "git", many: times("git"), bare: "git", show: "code", prep: "git with", ran: true },
  gitChange: { ing: "Running", past: "Ran", base: "run", one: "a git command", many: n("git commands"), bare: "a git command", show: "code", ran: true },
  fetchCmd: { ing: "Requesting", past: "Requested", base: "request", one: "a URL", many: n("URLs"), bare: "a URL", show: "host", ran: true },
  shellOutput: { ing: "Checking", past: "Checked", base: "check", one: "a running command", many: times("running commands"), bare: "a running command", show: "none" },
  shellInput: { ing: "Typing into", past: "Typed into", base: "type into", one: "a running command", many: times("running commands"), bare: "a running command", show: "none" },
  shellStop: { ing: "Stopping", past: "Stopped", base: "stop", one: "a running task", many: n("running tasks"), bare: "a running task", show: "none" },
  wait: { ing: "Waiting", past: "Waited", base: "wait", one: "", many: (k) => `${k} times`, show: "none" },
  monitor: { ing: "Watching", past: "Watched", base: "watch", one: "a process", many: n("processes"), bare: "a process", show: "text" },
  script: { ing: "Running", past: "Ran", base: "run", one: "a script", many: n("scripts"), bare: "a script", show: "none", ran: true },

  /* code intelligence */
  symbols: { ing: "Looking up", past: "Looked up", base: "look up", one: "code symbols", many: times("code symbols"), bare: "code symbols", show: "code" },
  diagnostics: { ing: "Checking", past: "Checked", base: "check", one: "diagnostics", many: times("diagnostics"), bare: "diagnostics", show: "file", prep: "diagnostics in" },
  diff: { ing: "Reviewing", past: "Reviewed", base: "review", one: "the changes", many: times("the changes"), bare: "the changes", show: "none" },

  /* web */
  webSearch: { ing: "Searching the web", past: "Searched the web", base: "search the web", one: "", many: (k) => (k === 2 ? "twice" : `${k} times`), show: "quote", prep: "for" },
  xSearch: { ing: "Searching X", past: "Searched X", base: "search X", one: "", many: (k) => (k === 2 ? "twice" : `${k} times`), show: "quote", prep: "for" },
  imageSearch: { ing: "Searching for images", past: "Searched for images", base: "search for images", one: "", many: (k) => `${k} times`, show: "quote", prep: "of" },
  fetch: { ing: "Fetching", past: "Fetched", base: "fetch", one: "a page", many: n("pages"), bare: "a page", show: "host", distinct: true },

  /* browser */
  browse: { ing: "Opening", past: "Opened", base: "open", one: "a page", many: n("pages"), bare: "a page", show: "host" },
  browserAct: { ing: "Using", past: "Used", base: "use", one: "the browser", many: (k) => `the browser for ${k} steps`, bare: "the browser", show: "none" },
  browserRead: { ing: "Reading", past: "Read", base: "read", one: "the page", many: n("pages"), bare: "the page", show: "none" },
  browserScript: { ing: "Running", past: "Ran", base: "run", one: "a script in the page", many: n("scripts in the page"), bare: "a script in the page", show: "none" },
  browserLogs: { ing: "Checking", past: "Checked", base: "check", one: "the browser's logs", many: times("the browser's logs"), bare: "the browser's logs", show: "none" },
  screenshot: { ing: "Taking", past: "Took", base: "take", one: "a screenshot", many: n("screenshots"), bare: "a screenshot", show: "none" },
  computer: { ing: "Using", past: "Used", base: "use", one: "the computer", many: (k) => `the computer for ${k} steps`, bare: "the computer", show: "none" },

  /* making things */
  makeImage: { ing: "Generating", past: "Generated", base: "generate", one: "an image", many: n("images"), bare: "an image", show: "none" },
  makeVideo: { ing: "Generating", past: "Generated", base: "generate", one: "a video", many: n("videos"), bare: "a video", show: "none" },
  publish: { ing: "Publishing", past: "Published", base: "publish", one: "a page", many: n("pages"), bare: "a page", show: "none" },

  /* organising */
  todo: { ing: "Updating", past: "Updated", base: "update", one: "its to-do list", many: times("its to-do list"), bare: "its to-do list", show: "none" },
  plan: { ing: "Planning", past: "Planned", base: "plan", one: "the work", many: times("the work"), bare: "the work", show: "none" },
  planDone: { ing: "Proposing", past: "Proposed", base: "propose", one: "a plan", many: n("plans"), bare: "a plan", show: "none" },
  goal: { ing: "Updating", past: "Updated", base: "update", one: "its goal", many: times("its goal"), bare: "its goal", show: "none" },
  subagent: { ing: "Running", past: "Ran", base: "run", one: "a subagent", many: n("subagents"), bare: "a subagent", show: "text", prep: "a subagent:" },
  subagentDefine: { ing: "Setting up", past: "Set up", base: "set up", one: "a subagent", many: n("subagents"), bare: "a subagent", show: "none" },
  subagentCheck: { ing: "Checking on", past: "Checked on", base: "check on", one: "a subagent", many: times("subagents"), bare: "a subagent", show: "none" },
  message: { ing: "Sending", past: "Sent", base: "send", one: "a message", many: n("messages"), bare: "a message", show: "none" },
  ask: { ing: "Asking", past: "Asked", base: "ask", one: "a question", many: n("questions"), bare: "a question", show: "none" },
  permission: { ing: "Asking for", past: "Asked for", base: "ask for", one: "permission", many: times("permission"), bare: "permission", show: "none" },
  skill: { ing: "Using", past: "Used", base: "use", one: "a skill", many: n("skills"), bare: "a skill", show: "text", prep: "the skill" },
  command: { ing: "Running", past: "Ran", base: "run", one: "a slash command", many: n("slash commands"), bare: "a slash command", show: "code" },
  workflow: { ing: "Running", past: "Ran", base: "run", one: "a workflow", many: n("workflows"), bare: "a workflow", show: "text", prep: "the workflow" },
  findTools: { ing: "Looking for", past: "Looked for", base: "look for", one: "tools", many: times("tools"), bare: "tools", show: "quote", prep: "tools:" },
  resourceList: { ing: "Listing", past: "Listed", base: "list", one: "connected resources", many: times("connected resources"), bare: "connected resources", show: "none" },
  resourceRead: { ing: "Reading", past: "Read", base: "read", one: "a connected resource", many: n("connected resources"), bare: "a connected resource", show: "none" },
  memoryRead: { ing: "Recalling", past: "Recalled", base: "recall", one: "its notes", many: times("its notes"), bare: "its notes", show: "none" },
  memoryWrite: { ing: "Saving", past: "Saved", base: "save", one: "a note", many: n("notes"), bare: "a note", show: "none" },
  memoryDelete: { ing: "Deleting", past: "Deleted", base: "delete", one: "a note", many: n("notes"), bare: "a note", show: "none" },
  schedule: { ing: "Scheduling", past: "Scheduled", base: "schedule", one: "a task", many: n("tasks"), bare: "a task", show: "none" },
  scheduleList: { ing: "Checking", past: "Checked", base: "check", one: "scheduled tasks", many: times("scheduled tasks"), bare: "scheduled tasks", show: "none" },
  scheduleStop: { ing: "Cancelling", past: "Cancelled", base: "cancel", one: "a scheduled task", many: n("scheduled tasks"), bare: "a scheduled task", show: "none" },
  worktree: { ing: "Switching", past: "Switched", base: "switch", one: "worktree", many: times("worktree"), bare: "worktree", show: "none" },
  session: { ing: "Updating", past: "Updated", base: "update", one: "the session", many: times("the session"), bare: "the session", show: "none" },
  settings: { ing: "Checking", past: "Checked", base: "check", one: "its settings", many: times("its settings"), bare: "its settings", show: "none" },
  clock: { ing: "Checking", past: "Checked", base: "check", one: "the time", many: times("the time"), bare: "the time", show: "none" },
  feedback: { ing: "Drafting", past: "Drafted", base: "draft", one: "feedback", many: times("feedback"), bare: "feedback", show: "none" },
  finish: { ing: "Wrapping up", past: "Wrapped up", base: "wrap up", one: "", many: (k) => `${k} times`, show: "none" },

  /* this notebook, through Tundra's own tools */
  nbRead: { ing: "Reading", past: "Read", base: "read", one: "the notebook", many: times("the notebook"), bare: "the notebook", show: "none" },
  nbCell: { ing: "Reading", past: "Read", base: "read", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbEdit: { ing: "Editing", past: "Edited", base: "edit", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbInsert: { ing: "Adding", past: "Added", base: "add", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbDelete: { ing: "Deleting", past: "Deleted", base: "delete", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbRun: { ing: "Running", past: "Ran", base: "run", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbType: { ing: "Changing the kind of", past: "Changed the kind of", base: "change the kind of", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbMove: { ing: "Moving", past: "Moved", base: "move", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbWait: { ing: "Waiting for", past: "Waited for", base: "wait for", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbStop: { ing: "Stopping", past: "Stopped", base: "stop", one: "the running cell", many: times("the running cell"), bare: "the running cell", show: "none" },
  nbOutput: { ing: "Reading the output of", past: "Read the output of", base: "read the output of", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbSearch: { ing: "Searching", past: "Searched", base: "search", one: "the notebook", many: times("the notebook"), bare: "the notebook", show: "none" },
  nbRename: { ing: "Renaming", past: "Renamed", base: "rename", one: "a name", many: n("names"), bare: "a name", show: "none" },
  nbUndo: { ing: "Undoing", past: "Undid", base: "undo", one: "a change", many: n("changes"), bare: "a change", show: "none" },
  nbGit: { ing: "Using git on", past: "Used git on", base: "use git on", one: "the notebook", many: n("notebooks"), bare: "the notebook", show: "none" },
  nbGitRead: { ing: "Reading the versions of", past: "Read the versions of", base: "read the versions of", one: "the notebook", many: n("notebooks"), bare: "the notebook", show: "none" },
  nbPicture: { ing: "Taking a picture of", past: "Took a picture of", base: "take a picture of", one: "a cell", many: n("pictures"), bare: "the notebook", show: "none" },
  nbHistory: { ing: "Looking back through", past: "Looked back through", base: "look back through", one: "the history", many: times("the history"), bare: "deleted cells", show: "none" },
  nbCompare: { ing: "Comparing versions of", past: "Compared versions of", base: "compare versions of", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbRestore: { ing: "Restoring", past: "Restored", base: "restore", one: "a cell", many: n("cells"), bare: "a cell", show: "none" },
  nbVars: { ing: "Checking", past: "Checked", base: "check", one: "variables", many: times("variables"), bare: "variables", show: "none" },
  nbInstall: { ing: "Installing", past: "Installed", base: "install", one: "packages", many: times("packages"), bare: "packages", show: "none" },
  nbSave: { ing: "Saving", past: "Saved", base: "save", one: "the notebook", many: times("the notebook"), bare: "the notebook", show: "none" },
  nbOther: { ing: "Checking", past: "Checked", base: "check", one: "the notebook", many: times("the notebook"), bare: "the notebook", show: "none" },

  /* connected apps and anything new */
  mcp: { ing: "Using", past: "Used", base: "use", one: "a connected tool", many: n("connected tools"), bare: "a connected tool", show: "text" },
  other: { ing: "Using", past: "Used", base: "use", one: "a tool", many: n("tools"), bare: "a tool", show: "text" },
} satisfies Record<string, Action>;

export type ActionId = keyof typeof ACTIONS;
export const ACTION_IDS = Object.keys(ACTIONS) as ActionId[];

/* ── kinds of work: what colour means (design.md §2) ───────── */

export type WorkKind = "think" | "read" | "search" | "edit" | "run" | "other";

export const KIND_LABEL: Record<WorkKind, string> = {
  think: "Thinking",
  read: "Reading",
  search: "Searching",
  edit: "Editing",
  run: "Running",
  other: "Other",
};

/** Exhaustive on purpose: a new action does not compile until it has a kind. */
const KINDS: Record<ActionId, WorkKind> = {
  read: "read", readMany: "read", viewImage: "read", list: "read", outline: "read", diff: "read",
  resourceList: "read", resourceRead: "read", memoryRead: "read",
  find: "search", search: "search", symbols: "search", webSearch: "search", xSearch: "search", imageSearch: "search",
  fetch: "search", fetchCmd: "search", browse: "search", browserAct: "search", browserRead: "search",
  browserScript: "search", browserLogs: "search", screenshot: "search", computer: "search", findTools: "search",
  edit: "edit", patch: "edit", write: "edit", create: "edit", remove: "edit", move: "edit", copy: "edit", mkdir: "edit",
  undo: "edit", notebookEdit: "edit", format: "edit", makeImage: "edit", makeVideo: "edit", publish: "edit",
  memoryWrite: "edit", memoryDelete: "edit",
  shell: "run", test: "run", build: "run", check: "run", install: "run", gitLook: "run", gitChange: "run",
  shellOutput: "run", shellInput: "run", shellStop: "run", wait: "run", monitor: "run", script: "run",
  notebookRun: "run", diagnostics: "run", command: "run",
  plan: "think", planDone: "think", goal: "think",
  todo: "other", subagent: "other", subagentDefine: "other", subagentCheck: "other", message: "other", ask: "other",
  permission: "other", skill: "other", workflow: "other", schedule: "other", scheduleList: "other",
  scheduleStop: "other", worktree: "other", session: "other", settings: "other", clock: "other", feedback: "other",
  finish: "other", mcp: "other", other: "other",
  nbRead: "read", nbCell: "read", nbVars: "read", nbOther: "read", nbEdit: "edit", nbInsert: "edit", nbDelete: "edit", nbWait: "run", nbStop: "run", nbOutput: "read", nbPicture: "read", nbGit: "edit", nbGitRead: "read", nbSearch: "search", nbRename: "edit", nbUndo: "edit", nbHistory: "read", nbCompare: "read", nbRestore: "edit", nbType: "edit", nbMove: "edit", nbSave: "edit", nbRun: "run", nbInstall: "run",
};

export const kindOf = (a: ActionId): WorkKind => KINDS[a];

/** The kind of one timeline item; notes are not work. */
export function kindOfItem(i: WorkItem): WorkKind | null {
  if (i.kind !== "tool") return i.kind === "thought" ? "think" : null;
  let k = itemKinds.get(i);
  if (!k) itemKinds.set(i, (k = kindOf(phrase(i).action)));
  return k;
}
/** Items are replaced, never changed, so each is worded once per version. */
const itemKinds = new WeakMap<WorkItem, WorkKind>();

/**
 * Tool names → actions. Keys are normalised (lowercase, letters and digits
 * only), so `read_file`, `ReadFile` and `readFile` share one entry.
 */
const NAMES: Partial<Record<ActionId, string>> = {
  read: "read readfile viewfile view openfile catfile viewcontentchunk viewcodeitem readnotebook readtextfile readworkspacefile",
  readMany: "readmanyfiles readmultiplefiles",
  viewImage: "viewimage readimage viewmedia readmediafile",
  list: "ls list listdir listdirectory listfiles listfolder viewdirectory readdirectory tree directorytree",
  find: "glob findbyname findfiles filesearch searchfiles findfile globfilesearch",
  search: "grep grepsearch search searchcode codesearch ripgrep rg searchfilecontent codebasesearch semanticsearch astgrep searchintext",
  outline: "viewfileoutline codeoutline fileoutline listcodedefinitionnames",
  edit: "edit editfile multiedit updatefile editfiles replacefilecontent multireplacefilecontent strreplace searchreplace replace sedfile strreplaceeditor strreplacebasededittool hashlineedit replaceinfile modifyfile smartedit changefile filechange",
  patch: "applypatch patch applydiff",
  write: "write writefile writetofile savefile overwritefile",
  create: "addfile createfile newfile createnewfile",
  remove: "deletefile removefile rm delete remove unlink",
  move: "movefile renamefile mv move rename",
  copy: "copyfile cp",
  mkdir: "createdirectory mkdir createfolder makedirectory",
  undo: "undoedit reverttolastedit revertfile",
  notebookEdit: "notebookedit editnotebook notebookeditcell",
  notebookRun: "notebookexecution notebookexecutecell executecell runnotebookcell",

  shell: "bash shell runcommand runshellcommand runterminalcommand runterminalcmd commandexecution execcommand terminal powershell localshell containerexec shellcommand executecommand exec runinterminal unifiedexec",
  shellOutput: "bashoutput taskoutput commandstatus getcommandorsubagentoutput gettaskoutput readterminal checkcommandstatus getterminaloutput readbackgroundoutput",
  shellInput: "sendcommandinput writestdin sendinput writetoterminal",
  shellStop: "killshell killbash taskstop killtask killcommandorsubagent killterminal stopcommand terminatecommand",
  wait: "wait wait5seconds sleep waittasks waitcommandsorsubagents waitagent waitforprevioustools",
  monitor: "monitor",
  script: "execute codeinterpreter python runpython codeexecution executecode repl javascript runjavascript",

  symbols: "lsp gotodefinition findreferences findsymbol getsymbols workspacesymbols documentsymbols gethover",
  diagnostics: "getdiagnostics readlints diagnostics getproblems lintfile",
  diff: "gitdiff getdiff reviewchanges viewdiff",

  webSearch: "websearch searchweb googlewebsearch internetsearch bravesearch exasearch",
  xSearch: "xsearch xkeywordsearch xsemanticsearch xusersearch xthreadfetch",
  imageSearch: "imagesearch searchimages",
  fetch: "webfetch fetch fetchurl readurlcontent openpage fetchwebpage browsepage httprequest urlfetch",

  browse: "openbrowserurl browsernavigate browseropen navigatepage browsertabopen",
  browserRead: "readbrowserpage browsergetdom browsersnapshot getpagetext browserreadpage listbrowserpages browsertabs",
  browserScript: "executebrowserjavascript browserevaluate javascripttool browserruncode",
  browserLogs: "capturebrowserconsolelogs browserlistnetworkrequests browsergetnetworkrequest browserconsolemessages browsernetworkrequests",
  screenshot: "capturebrowserscreenshot browsertakescreenshot screenshot takescreenshot",
  browserAct: "clickbrowserpixel browser browseraction browsersubagent",
  computer: "computer computeruse",

  makeImage: "generateimage imagegeneration imagegenerate experimentalimagegenerate createimage imagegen editimage imageedit imagine",
  makeVideo: "generatevideo videogeneration imagetovideo",
  publish: "artifact createartifact publishartifact",

  todo: "todowrite todoread todolist updatesteps writetodos updatetodos managetodolist taskcreate taskupdate tasklist taskget managetask",
  plan: "updateplan enterplanmode plan planenter taskboundary",
  planDone: "exitplanmode planexit submitplan notifyuser",
  goal: "creategoal getgoal updategoal",
  subagent: "task agent subagent invokesubagent spawnsubagent spawnagent delegate delegatetask runsubagent swarm codebaseinvestigator",
  subagentDefine: "definesubagent createsubagent",
  subagentCheck: "managesubagents resumeagent closeagent listagents checksubagent subagenthandback",
  message: "sendmessage sendtoproject pushnotification manageinbox notify followuptask",
  ask: "askuserquestion askquestion question askuser requestuserinput askfollowupquestion clarify",
  permission: "askpermission askcustompermission listpermissions requestpermissions",
  skill: "skill useskill activateskill loadskill",
  command: "slashcommand",
  workflow: "runworkflow workflow useworkflow",
  findTools: "toolsearch searchtool searchtools searchmarketplace toolsuggest listtools",
  resourceList: "listmcpresources listmcpresourcestool listresources listmcpresourcetemplates readmcpresourcedirtool listpluginaccounts",
  resourceRead: "readmcpresource readmcpresourcetool readresource",
  memoryRead: "memoryread readmemory searchmemory recall memorysearch memoryget",
  memoryWrite: "memory savememory memorywrite writememory remember updatememory createknowledge memorycreate",
  memoryDelete: "deleteknowledge memorydelete deletememory forget",
  schedule: "schedule croncreate schedulewakeup schedulercreate remotetrigger",
  scheduleList: "cronlist schedulerlist",
  scheduleStop: "crondelete schedulerdelete",
  worktree: "enterworktree exitworktree worktreecreate worktreelist worktreeremove",
  session: "sessionmove sessionrename compact contextcompaction",
  settings: "config getconfig updateconfig models",
  clock: "clockcurrtime currenttime gettime",
  feedback: "sendfeedback",
  finish: "finish taskcomplete attemptcompletion done complete",
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const BY_NAME = new Map<string, ActionId>();
for (const [id, names] of Object.entries(NAMES)) for (const name of names!.split(" ")) BY_NAME.set(name, id as ActionId);

/* ── arguments ─────────────────────────────────────────────── */

type Args = Record<string, unknown>;

/** A call's arguments, when the engine's compact JSON survived the cap. */
export function parseArgs(input?: string): Args {
  if (!input) return {};
  try {
    const v: unknown = JSON.parse(input);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Args) : {};
  } catch {
    return {};
  }
}

/** First non-empty string argument under any of these names (any casing). */
function arg(args: Args, ...names: string[]): string | undefined {
  for (const name of names)
    for (const [k, v] of Object.entries(args))
      if (norm(k) === name) {
        if (typeof v === "string" && v.trim()) return v.trim();
        if (Array.isArray(v) && typeof v[0] === "string") return v.filter((x) => typeof x === "string").join(" ");
      }
  return undefined;
}

const oneLine = (s: string, max = 90) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

function fileName(path: string): string {
  const parts = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts.at(-1) || path;
}

function host(url: string): string {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).host.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

/* ── shell commands, said by what they do ──────────────────── */

/**
 * What a single plain command does. Anything chained, redirected or substituted
 * stays "a command": guessing wrong about a command that changes something is
 * worse than being general.
 */
export function shellAction(command: string): { action: ActionId; target?: string } {
  const general = { action: "shell" as const };
  // `cd x && cmd` and `cmd | head` still do one thing
  let c = command.trim().replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*&&\s*/, "");
  c = c.replace(/\s+2>\s*(?:\/dev\/null|&1)/g, "").replace(/\s*\|\s*(?:head|tail|wc|sort|uniq|cat|less)(?:\s+-\S+|\s+\d+)*\s*$/, "").trim();
  // what is left outside complete quotes must be plain words
  if (!c || /[;&|<>`\n'"]|\$\(/.test(c.replace(/'[^']*'|"[^"`$]*"/g, ""))) return general;
  const words = (c.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])([\s\S]*)\1$/, "$2"));
  while (words.length && /^[A-Z_][A-Z0-9_]*=/.test(words[0])) words.shift();
  if (words[0] === "timeout") words.splice(0, 2);
  if (!words.length) return general;
  const bin = fileName(words[0]);
  const rest = words.slice(1);
  const plain = rest.filter((w) => !w.startsWith("-"));
  const sub = plain[0] ?? "";
  const any = (...w: string[]) => w.includes(sub);
  const file = plain.at(-1);

  switch (bin) {
    case "cat": case "head": case "tail": case "less": case "more": case "bat": case "nl": case "batcat":
      return file && !/^\d+$/.test(file) ? { action: "read", target: file } : general;
    case "sed":
      // only `sed -n '1,20p' file` is a read
      return rest[0] === "-n" && plain.length >= 2 && !rest.some((w) => /^(-i|--in-place)/.test(w)) && /^[\d,$p;]+$/.test(plain[0])
        ? { action: "read", target: file }
        : general;
    case "ls": case "tree": case "exa": case "eza": case "dir":
      return { action: "list", target: file };
    case "rg": case "ag": case "ack":
      return rest.includes("--files") ? { action: "list" } : { action: "search", target: sub || undefined };
    case "grep": case "egrep": case "fgrep":
      return { action: "search", target: sub || undefined };
    case "fd": case "fdfind":
      return rest.some((w) => /^(-x|-X|--exec)/.test(w)) ? general : { action: "find", target: sub || undefined };
    case "find": {
      if (rest.some((w) => /^-(delete|exec|execdir|ok|okdir|fprint)/.test(w))) return general;
      const i = rest.findIndex((w) => /^-i?name$/.test(w));
      return { action: "find", target: i >= 0 ? rest[i + 1] : undefined };
    }
    case "rm": case "rmdir": case "trash":
      return plain.length === 1 ? { action: "remove", target: file } : general;
    case "mv":
      return plain.length === 2 ? { action: "move", target: plain[0] } : general;
    case "cp":
      return plain.length === 2 ? { action: "copy", target: plain[0] } : general;
    case "mkdir":
      return plain.length === 1 ? { action: "mkdir", target: file } : general;
    case "sleep":
      return { action: "wait" };
    case "curl": case "wget": {
      const url = plain.find((w) => /^https?:\/\//.test(w));
      return url ? { action: "fetchCmd", target: url } : general;
    }
    case "git": {
      // global options such as `-C dir` move the subcommand
      const at = rest[0] === "-C" ? 2 : 0;
      const verb = rest[at] ?? "";
      const extra = rest.slice(at + 1);
      if (["status", "log", "diff", "show", "blame", "shortlog", "describe", "rev-parse", "ls-files", "reflog", "grep"].includes(verb))
        return { action: "gitLook", target: command.trim() };
      if (verb === "branch" && extra.every((w) => /^(-a|-r|-v|-vv|--list|--show-current|--all)$/.test(w)))
        return { action: "gitLook", target: command.trim() };
      return { action: "gitChange", target: command.trim() };
    }
    case "cargo":
      if (any("test", "nextest", "bench")) return { action: "test", target: c };
      if (any("build")) return { action: "build", target: c };
      if (any("check", "clippy")) return { action: "check", target: c };
      if (any("fmt")) return { action: rest.includes("--check") ? "check" : "format", target: c };
      if (any("add", "install")) return { action: "install", target: c };
      return general;
    case "npm": case "pnpm": case "yarn": case "bun": {
      if (any("install", "i", "add", "ci") || (bin === "yarn" && !rest.length)) return { action: "install", target: c };
      const script = any("run", "run-script") ? (plain[1] ?? "") : sub;
      if (/^(test|t|e2e|vitest|jest)(:|$)/.test(script)) return { action: "test", target: c };
      if (/^build(:|$)/.test(script)) return { action: "build", target: c };
      if (/^(lint|typecheck|type-check|check|tsc)(:|$)/.test(script)) return { action: "check", target: c };
      if (/^(format|fmt|prettier)(:|$)/.test(script)) return { action: "format", target: c };
      return general;
    }
    case "npx": case "bunx": case "pnpx": case "uvx":
      return sub ? { ...shellAction(rest.slice(rest.indexOf(sub)).join(" ")), target: c } : general;
    case "pip": case "pip3": case "poetry": case "uv": case "gem": case "brew": case "apt": case "apt-get": case "dnf":
      if (any("install", "add", "sync")) return { action: "install", target: c };
      if (bin === "uv" && any("run")) return { ...shellAction(rest.slice(rest.indexOf(sub) + 1).join(" ")), target: c };
      return general;
    case "python": case "python3": {
      const i = rest.indexOf("-m");
      if (i >= 0 && /^(pytest|unittest)$/.test(rest[i + 1] ?? "")) return { action: "test", target: c };
      if (i >= 0 && rest[i + 1] === "pip" && rest[i + 2] === "install") return { action: "install", target: c };
      return general;
    }
    case "node":
      return rest.includes("--test") ? { action: "test", target: c } : general;
    case "go":
      if (any("test")) return { action: "test", target: c };
      if (any("build")) return { action: "build", target: c };
      if (any("vet")) return { action: "check", target: c };
      if (any("fmt")) return { action: "format", target: c };
      if (any("get", "install")) return { action: "install", target: c };
      return general;
    case "pytest": case "jest": case "vitest": case "mocha": case "rspec": case "phpunit": case "ctest":
      return { action: "test", target: c };
    case "playwright": case "cypress":
      return any("test", "run") ? { action: "test", target: c } : general;
    case "make": case "just":
      if (any("test", "tests")) return { action: "test", target: c };
      if (any("check", "lint")) return { action: "check", target: c };
      if (!sub || any("build", "all")) return bin === "make" ? { action: "build", target: c } : general;
      return general;
    case "mvn": case "gradle": case "gradlew": case "dotnet":
      if (any("test")) return { action: "test", target: c };
      if (any("build", "package", "compile", "assemble")) return { action: "build", target: c };
      return general;
    case "vite": case "webpack": case "rollup": case "esbuild": case "next": case "tauri":
      return any("build") || bin === "webpack" || bin === "rollup" ? { action: "build", target: c } : general;
    case "tsc": case "mypy": case "pyright": case "eslint": case "ruff": case "flake8": case "shellcheck": case "clippy":
      if (bin === "ruff" && any("format")) return { action: "format", target: c };
      return { action: "check", target: c };
    case "prettier": case "black": case "gofmt": case "rustfmt": case "biome":
      return { action: rest.some((w) => /^(--check|-c|-l)$/.test(w)) || any("check", "lint") ? "check" : "format", target: c };
    default:
      return general;
  }
}

/* ── connected apps (MCP) ──────────────────────────────────── */

const UPPER = new Set(["api", "ui", "url", "id", "mcp", "sql", "css", "html", "pdf", "json", "kv", "d1", "r2", "ai", "db", "pr", "dom", "ip"]);
const CASED: Record<string, string> = { github: "GitHub", gitlab: "GitLab", vscode: "VS Code", youtube: "YouTube", graphql: "GraphQL", openai: "OpenAI", postgresql: "PostgreSQL", ios: "iOS" };

function words(s: string): string[] {
  return s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[\s_.:/-]+/).filter(Boolean);
}

function titled(s: string): string {
  return words(s)
    .map((w) => {
      const l = w.toLowerCase();
      return (Object.hasOwn(CASED, l) ? CASED[l] : undefined) ?? (UPPER.has(l) ? l.toUpperCase() : w[0].toUpperCase() + w.slice(1));
    })
    .join(" ");
}

/** `claude_ai_Claude_Docs` → "Claude Docs"; `plugin_github_github` → "GitHub". */
export function serverName(raw: string): string {
  let s = raw.replace(/^claude[_-]ai[_-]/i, "").replace(/^codex[_-]apps$/i, "Codex apps");
  const plugin = /^plugin[_-](.+)$/i.exec(s);
  if (plugin) {
    const parts = plugin[1].split("_");
    s = parts.at(-1) || plugin[1];
  }
  return titled(s.replace(/[_-]mcp([_-]server)?$/i, "")) || titled(raw);
}

/** Server and tool of a connected-app call, however its CLI writes one. */
function mcpOf(name: string, args: Args): { server: string; tool: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (m) return { server: m[1], tool: m[2] };
  const key = norm(name);
  if (key === "callmcptool" || key === "usetool" || key === "mcptoolcall" || key === "callmcp") {
    const tool = arg(args, "toolname", "tool", "name") ?? "";
    const server = arg(args, "servername", "server");
    if (server) return { server, tool };
    const joined = /^(.+?)__(.+)$/.exec(tool);
    return joined ? { server: joined[1], tool: joined[2] } : null;
  }
  // gemini-style `mcp_server_tool` and grok's bare `server__tool`
  const bare = /^([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*?)__([A-Za-z0-9_-]+)$/.exec(name);
  return bare ? { server: bare[1], tool: bare[2] } : null;
}

/* ── one call, resolved ────────────────────────────────────── */

export interface Phrase {
  action: ActionId;
  /** what it acts on, ready to show; empty when the action says it all */
  object: string;
  /** set in mono */
  mono: boolean;
  /** joins verb and object: "for", "with" */
  prep: string;
  /** the full target, for a tooltip and for counting distinct ones */
  full: string;
  /** counts together in a summary; the server's name for connected apps */
  group: string;
  /** came from a shell command: it ran even when it reports failure */
  viaShell?: boolean;
}

type Call = Pick<ToolItem, "name" | "target" | "input">;

const EXPLICIT: Partial<Record<ActionId, string[]>> = {
  search: ["pattern", "query", "regex", "searchterm"],
  find: ["pattern", "globpattern", "query", "filepattern"],
  webSearch: ["query", "q", "searchterm"],
  xSearch: ["query"],
  imageSearch: ["query"],
  findTools: ["query"],
  fetch: ["url", "uri"],
  browse: ["url"],
  subagent: ["description", "name", "agentname", "subagenttype", "role", "agent", "tasksummary"],
  skill: ["skill", "name", "skillname"],
  command: ["command"],
  workflow: ["name", "workflow", "workflowname"],
  symbols: ["symbol", "query", "operation"],
  monitor: ["description"],
};

/** A file argument that really names an image. */
const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function actionOf(name: string): ActionId {
  const key = norm(name);
  const hit = BY_NAME.get(key);
  if (hit) return hit;
  if (key.startsWith("browser") || key.endsWith("browser")) return "browserAct";
  if (key.startsWith("scheduler")) return "schedule";
  return "other";
}

export type CellRef = { id: string } | { index: number };

/** Which cell a call is about. */
export function cellRef(args: Args): CellRef | null {
  const inner = Object.values(args).find((v) => v && typeof v === "object" && !Array.isArray(v)) as Args | undefined;
  for (const a of [args, inner ?? {}]) {
    const id = arg(a, "cellid");
    if (id) return { id };
    const index = Object.entries(a).find(([k]) => norm(k) === "index")?.[1];
    if (typeof index === "number") return { index };
  }
  return null;
}

/** The cells a call with several steps is about. */
function stepRefs(args: Args): CellRef[] {
  const steps = Object.entries(args).find(([k, v]) => (norm(k) === "steps" || norm(k) === "cells") && Array.isArray(v) && v.length)?.[1];
  if (!Array.isArray(steps)) return [];
  return steps.map((s) => (s && typeof s === "object" ? cellRef(s as Args) : null)).filter((r): r is CellRef => r !== null);
}

const packagesOf = (args: Args): string => arg(args, "packages", "package") ?? "";

/** The app says what number a cell has now; nothing here knows the notebook. */
let cellNamer: (ref: CellRef) => string | null = (ref) => ("index" in ref ? `cell ${ref.index + 1}` : null);
export function nameCells(namer: typeof cellNamer): void {
  cellNamer = namer;
}

/** Tundra's own tools, whichever way a CLI spells them. */
const NOTEBOOK: Record<string, ActionId> = {
  git_status: "nbGitRead", git_show: "nbGitRead", git_commit: "nbGit", git_branch: "nbGit", git_merge: "nbGit", git_set_aside: "nbGit", git_bring_back: "nbGit", read_notebook: "nbRead", read_python: "nbRead", python_to_cells: "nbRead", apply_python: "nbEdit", list_cells: "nbRead", get_notebook_info: "nbRead", read_cell: "nbCell", edit_cell: "nbEdit",
  insert_cell: "nbInsert", delete_cell: "nbDelete", run_cell: "nbRun", run_cells: "nbRun", wait: "nbWait", interrupt: "nbStop", read_output: "nbOutput", screenshot_cell: "nbPicture", screenshot_notebook: "nbPicture", screenshot_flow: "nbPicture", read_flow: "nbRead", edit_cells: "nbEdit", search: "nbSearch", rename: "nbRename", undo_change: "nbUndo", cell_history: "nbHistory", compare_versions: "nbCompare", restore_version: "nbRestore", set_cell_type: "nbType", move_cell: "nbMove", inspect_variables: "nbVars",
  install_packages: "nbInstall", create_notebook_env: "nbInstall", save_notebook: "nbSave",
};

export function phrase(call: Call): Phrase {
  const args = parseArgs(call.input);
  const own = /^.*tundra_([a-z_]+)$/.exec(arg(args, "toolname", "tool", "name") && !/tundra_/.test(call.name) ? arg(args, "toolname", "tool", "name")! : call.name);
  if (own) {
    const action = (Object.hasOwn(NOTEBOOK, own[1]) ? NOTEBOOK[own[1]] : "nbOther");
    const cell = cellRef(args);
    const name = cell === null ? null : cellNamer(cell);
    const many = stepRefs(args).map(cellNamer).filter((x): x is string => x !== null);
    if (many.length) {
      const names = [...new Set(many)];
      const object = names.length <= 6 ? cellList(names) : `${names.length} cells`;
      return { action, object, mono: false, prep: "", full: names.length === 1 ? names[0] : object, group: action };
    }
    if (action === "nbRename" && arg(args, "from")) {
      const object = `${arg(args, "from")} to ${arg(args, "to") ?? ""}`;
      return { action, object, mono: false, prep: "", full: object, group: action };
    }
    if (action === "nbSearch" && arg(args, "query")) {
      const object = `the notebook for “${oneLine(arg(args, "query")!, 60)}”`;
      return { action, object, mono: false, prep: "", full: object, group: action };
    }
    const bare = (ACTIONS[action] as Action).bare ?? "";
    const object = name ?? (action === "nbInstall" ? packagesOf(args) || bare : bare);
    return { action, object, mono: false, prep: "", full: name ?? "", group: action };
  }
  const mcp = mcpOf(call.name, args);
  if (mcp) {
    const server = serverName(mcp.server);
    const tool = words(mcp.tool).join(" ").toLowerCase();
    const object = tool ? `${server} · ${tool[0].toUpperCase()}${tool.slice(1)}` : server;
    return { action: "mcp", object, mono: false, prep: "", full: object, group: `mcp:${server}` };
  }

  let action = actionOf(call.name);
  let target = call.target?.trim() ?? "";
  const viaShell = action === "shell";
  const picked = EXPLICIT[action];
  if (picked) target = arg(args, ...picked) ?? target;
  if (action === "shell") {
    const command = arg(args, "command", "commandline", "cmd", "script") ?? target;
    const seen = shellAction(command);
    action = seen.action;
    target = seen.action === "shell" ? command : (seen.target ?? "");
  }
  // one editor tool that does several things, named by its `command` argument
  if (/^strreplace(basededit|editor)/.test(norm(call.name))) {
    const cmd = arg(args, "command");
    if (cmd === "view") action = "read";
    else if (cmd === "create") action = "create";
    else if (cmd === "undo_edit") action = "undo";
    target = arg(args, "path") ?? target;
  }
  if (action === "read" && IMAGE.test(target)) action = "viewImage";
  if (action === "other") {
    const label = words(call.name).join(" ").toLowerCase();
    return { action, object: label || "a tool", mono: false, prep: "", full: target || label, group: `other:${label}` };
  }

  const a: Action = ACTIONS[action];
  const show = target ? (a.show ?? "none") : "none";
  let object = "";
  switch (show) {
    case "file":
      object = oneLine(fileName(target), 70);
      break;
    case "host":
      object = oneLine(host(target), 60);
      break;
    case "quote":
      object = `“${oneLine(target, 70)}”`;
      break;
    case "code":
    case "text":
      object = oneLine(target);
      break;
    case "none":
      break;
  }
  if (action === "list" && (object === "." || object === "./")) object = "";
  const mono = show === "file" || show === "code";
  return { action, object: object || (a.bare ?? ""), mono: mono && !!object, prep: object ? (a.prep ?? "") : "", full: target, group: action, viaShell };
}

/** Whether a tool by this name changes files in the workspace. */
export function changesFiles(name: string): boolean {
  return ["edit", "patch", "write", "create", "remove", "move", "copy", "undo", "notebookEdit"].includes(actionOf(name));
}

/* ── sentences ─────────────────────────────────────────────── */

export interface RowText {
  /** "Read", "Running", "Couldn't edit" — or the agent's own description */
  lead: string;
  object: string;
  mono: boolean;
  full: string;
  /** word after the row when the outcome needs saying */
  outcome?: "Failed" | "Stopped" | "No matches";
}

/** `rg` and `grep` exit 1 when they find nothing: an answer, not a failure. */
const foundNothing = (item: ToolItem, p: Phrase) =>
  item.status === "error" && !!p.viaShell && p.action === "search" && !item.output?.trim();

const failedCall = (item: ToolItem) => item.status === "error" && !foundNothing(item, phrase(item));

export function rowText(item: ToolItem): RowText {
  const p = phrase(item);
  const a: Action = ACTIONS[p.action];
  const failed = item.status === "error";
  const ran = a.ran || p.viaShell;
  const outcome =
    item.status === "stopped" ? "Stopped" : foundNothing(item, p) ? "No matches" : failed && ran ? "Failed" : undefined;
  // a command's own description says why; the command itself is in the request
  const described = item.description?.trim();
  if (described && (ran || p.action === "other")) {
    return { lead: oneLine(described, 110), object: "", mono: false, full: p.full, outcome: outcome ?? (failed ? "Failed" : undefined) };
  }
  const verb = item.status === "running" ? a.ing : failed && !ran ? `Couldn't ${a.base}` : a.past;
  return { lead: p.prep ? `${verb} ${p.prep}` : verb, object: p.object, mono: p.mono, full: p.full, outcome };
}

const lower = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** A thought's headings, or the first sentence of each paragraph. */
export function thoughtTitles(text: string): string[] {
  const heads = [...text.matchAll(/^\s*(?:\*\*(.+?)\*\*:?|#{1,6}\s+(.+?))\s*$/gm)].map((m) => oneLine(m[1] ?? m[2]));
  if (heads.length) return heads;
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((p) => oneLine((/^.+?[.!?…](?=\s|$)/.exec(p)?.[0] ?? p).replace(/[*_`#]/g, "").replace(/[.:]$/, "")));
}

/** "6s", "1m 05s"; "" when too short to be worth a number. */
export function span(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 1) return "";
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export function thoughtText(t: ThoughtItem): string {
  if (t.endedAt === undefined) return "Thinking";
  const d = span(t.endedAt - t.startedAt);
  return d ? `Thought for ${d}` : "Thought for a moment";
}

/** What a live group is doing right now; null between steps. */
export function liveText(items: WorkItem[]): string | null {
  const open = items.filter((i) => (i.kind === "tool" && i.status === "running") || (i.kind === "thought" && i.endedAt === undefined));
  const now = open.at(-1);
  if (!now) return null;
  if (now.kind === "thought") {
    const title = thoughtTitles(now.text).at(-1);
    return title && /\*\*|^#/m.test(now.text) ? title : "Thinking";
  }
  const row = rowText(now as ToolItem);
  const text = row.object ? `${row.lead} ${row.object}` : row.lead;
  const others = open.filter((i) => i.kind === "tool").length - 1;
  return others > 0 ? `${text} and ${others} more` : text;
}

/** "cell 4", or "cells 4, 5 and 9" */
function cellList(names: string[]): string {
  const numbers = names.map((x) => x.replace(/^cell /, ""));
  return numbers.length === 1 ? names[0] : `cells ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

/** "Read 2 files, ran a command, searched the web" */
export function groupText(items: WorkItem[]): string {
  const tools = items.filter((i): i is ToolItem => i.kind === "tool");
  if (!tools.length) {
    const thoughts = items.filter((i): i is ThoughtItem => i.kind === "thought");
    if (thoughts.length) {
      const title = thoughts.flatMap((t) => thoughtTitles(t.text)).at(-1);
      if (title) return title;
      if (thoughts.some((t) => t.endedAt === undefined)) return "Thinking";
      const total = thoughts.reduce((sum, t) => sum + (t.endedAt! - t.startedAt), 0);
      const d = span(total);
      return d ? `Thought for ${d}` : "Thought for a moment";
    }
    const note = items.find((i) => i.kind === "note");
    return note?.kind === "note" ? oneLine(note.text) : "Worked";
  }

  const groups = new Map<string, { action: ActionId; label: string; count: number; seen: Set<string> }>();
  for (const t of tools) {
    const p = phrase(t);
    const g = groups.get(p.group) ?? { action: p.action, label: p.object, count: 0, seen: new Set<string>() };
    if (p.group.startsWith("nb") && p.full) g.seen.add(p.full);
    const distinct = (ACTIONS[p.action] as Action).distinct && p.full;
    if (!distinct || !g.seen.has(p.full)) g.count++;
    if (distinct) g.seen.add(p.full);
    groups.set(p.group, g);
  }
  const clauses = [...groups.entries()].map(([key, g]) => {
    if (key.startsWith("mcp:")) return g.count === 1 ? `Used ${g.label}` : times(`Used ${key.slice(4)}`)(g.count);
    if (key.startsWith("other:")) return g.count === 1 ? `Used ${g.label}` : times(`Used ${g.label}`)(g.count);
    const a: Action = ACTIONS[g.action];
    // Cells are few enough to name: "ran cells 11, 12 and 13"
    if (key.startsWith("nb") && g.seen.size > 0 && g.seen.size <= 4 && [...g.seen].every((x) => x.startsWith("cell "))) return `${a.past} ${cellList([...g.seen])}`;
    const what = g.count === 1 ? a.one : a.many(g.count);
    return what ? `${a.past} ${what}` : a.past;
  });
  const MAX = 6;
  const shown = clauses.length > MAX ? [...clauses.slice(0, MAX - 1), `${clauses.length - MAX + 1} more kinds of step`] : clauses;
  const text = shown.map((c, i) => (i ? lower(c) : c)).join(", ");
  const failed = tools.filter(failedCall).length;
  return failed ? `${text} · ${failed} failed` : text;
}
