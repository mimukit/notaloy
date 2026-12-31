// Puts the parts together: what each address shows, and what each button does.
import type { NoteSummary } from "../shared/api.ts";
import { byId, make, moveFocus } from "./dom.ts";
import { loadMarkdown } from "./editor.ts";
import { count, readFile } from "./files.ts";
import { HistoryScreen } from "./history.ts";
import { NoteList } from "./list.ts";
import { Live } from "./live.ts";
import { LoginsScreen } from "./logins.ts";
import { NoteScreen } from "./note.ts";
import { type Draft, type Failure, isNew, Outbox, within } from "./outbox.ts";
import { api, failed, SIGN_IN, SIGN_OUT, unclear, whenGood } from "./server.ts";
import { became, openStore, tabLocks } from "./store.ts";

type Screen = "note" | "history" | "list" | "deleted";
type Message = [text: string, action?: { label: string; run: () => void } | { label: string; href: string }];

const phone = matchMedia("(width < 480px)");
const panel = byId<HTMLDialogElement>("panel");
const menu = byId("menu");
const markdown = await loadMarkdown();

// Safari on iOS zooms into a field with letters below 16 px. There, this stops only that zoom, and two fingers still work.
// In every other browser it would stop them too. An iPad says that it is a Mac.
if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1))
  document.querySelector<HTMLMetaElement>("meta[name=viewport]")!.content += ", maximum-scale=1";

let screen: Screen | null = null;
let notes: NoteSummary[] | null = null;
let deleted: NoteSummary[] | null = null;
/** What the list shows, in the panel or as a screen */
let listed: "notes" | "deleted" = "notes";
let listScroll = 0;
/** Grows with each change of the screen, so that a slow answer cannot replace a later screen. */
let turn = 0;

const otherTabs = new BroadcastChannel("notaloy");
const outbox: Outbox = new Outbox({
  store: openStore(),
  locks: tabLocks,
  server: api,
  onChange(draft) {
    if (draft === note.draft) {
      showNote();
      showGone();
    }
    if (listShown()) drawList();
    showDanger();
  },
  onWritten(draft, { id, outcome }, before) {
    if (before === null) became.set(draft.key, id);
    else if (outcome !== "conflict" && before !== id) became.set(before, id);
    // A new note has its ID now, a conflict made a copy, or the server had lost the note. While another note opens, the address is that of the other.
    const { screen, name } = place();
    if (draft === note.draft && id !== before && (name === draft.key || name === before)) {
      history.replaceState(history.state, "", `#${id}${screen === "history" ? "/history" : ""}`);
    }
    refreshList();
  },
  onReplaced(draft) {
    if (draft !== note.draft) return;
    note.reload();
    if (screen === "history") say(["This note changed on another device. Open its history again to see the newer text."]);
  },
  tell: (id, { version, text }) => otherTabs.postMessage({ id, version, text }),
});
otherTabs.addEventListener("message", ({ data }) => outbox.heard(data.id, data));
/** The loaded list can be old. It can only say that the first note of a conflict is gone when it has the copy, which is newer. */
const hasFirst = (first: string, copy: string) => !notes?.some(({ id }) => id === copy) || notes.some(({ id }) => id === first);
const note = new NoteScreen(markdown, hasFirst, (id) => void restore(id));
const list = new NoteList(markdown, {
  open: openRow,
  restore: (id) => void restore(id),
  end: () => showList(listed === "notes" ? "deleted" : "notes"),
  escape(event) {
    if (!panel.open) return;
    event.preventDefault();
    panel.close();
  },
});
const live = new Live({
  connect: () => new WebSocket(`${location.origin.replace("http", "ws")}/api/live`),
  changes: api.changes,
  onNews(id, version) {
    void outbox.news(id, version);
    refreshList();
  },
  onCaughtUp() {
    const { id, base } = note.draft ?? {};
    if (id && live.versions.get(id) !== base) void outbox.follow(id);
    refreshList();
  },
  async onLoginEnded() {
    const login = await api.me();
    if (failed(login)) explain(login, "The login cannot be checked.");
    // Another tab signed in again.
    else live.wake();
  },
});
const logins = new LoginsScreen({ everywhere: () => void signOut(true), fail: explain });
const old = new HistoryScreen(markdown, { restore: ({ version }, text) => void restoreVersion(version, text), fail: (failure) => explain(failure, "This version cannot be shown.") });

// Messages

/** When the message about the ended login came, while it is on the screen. */
let endedAt: number | null = null;

function say(message: Message | null): void {
  endedAt = null;
  const [text = "", action] = message ?? [];
  const children: (Node | string)[] = [text];
  if (action) {
    const { label } = action;
    const link = "href" in action ? make("a", { href: action.href }, label) : make("button", {}, label);
    if ("run" in action) link.addEventListener("click", action.run);
    children.push(" ", link);
  }
  byId("notice").replaceChildren(...children);
}

const REASONS: Partial<Record<Failure["error"], string>> = {
  offline: "There is no connection.",
  changed: "It changed on another device.",
  "not-found": "It does not exist any more.",
  gone: "It was deleted for good.",
};

function explain({ error }: Failure, what: string): void {
  if (error === "signed-out") {
    say(["Your login has ended.", { label: "Sign in again", href: SIGN_IN }]);
    endedAt = performance.now();
  } else say([`${what} ${REASONS[error] ?? "The server had a problem. Try again."}`]);
}

// Somebody signed in again, for example in another tab. A question from before the message says nothing about that.
whenGood((asked) => {
  if (endedAt === null || asked < endedAt) return;
  say(null);
  if (document.visibilityState !== "hidden") live.wake();
});

/** Like `explain`, for something that the server may have done although no answer came. */
function explainAction(failure: Failure, what: string, done: string): void {
  if (unclear(failure)) say([`No answer came, so ${what} may be ${done} or not. Try it again.`]);
  else explain(failure, `${what[0]!.toUpperCase()}${what.slice(1)} was not ${done}.`);
}

/** Whether the note was already deleted when its history opened, or a message said so. */
let knownGone = false;
/** Says in the history that another device deleted the note. The note itself has a line for it. */
function showGone(): void {
  const gone = !!note.draft?.deleted;
  if (screen === "history" && gone && !knownGone) say(["This note was deleted on another device. Restoring a version brings it back."]);
  knownGone = gone;
}

/** Says when a text that is not on the screen would be lost with the page. */
function showDanger(): void {
  const lost = outbox.unsent().filter((draft) => draft.broken && draft !== note.draft);
  const [first] = lost;
  const what = lost.length === 1 ? `“${markdown.title(first!.text)}” is` : `${count(lost.length)} are`;
  const text = first ? `${what} not sent, and not kept in this browser. Leave the page open.` : "";
  // The same words again would make a screen reader say them again.
  if (byId("danger").textContent !== text) byId("danger").textContent = text;
}

// Addresses. The part after `#` never leaves the browser.

function place(): { screen: Screen | "home" | "new"; name: string } {
  const [name = "", more] = location.hash.slice(1).split("/");
  if (!name) return { screen: "home", name };
  if (name === "new" || name === "deleted") return { screen: name, name };
  return { screen: more === "history" ? "history" : "note", name };
}

function go(hash: string, { replace = false, message = null as Message | null } = {}): void {
  // Which screen the Back button of the browser goes to, when it is one of ours.
  const state = { before: replace ? history.state?.before : screen };
  if (replace) history.replaceState(state, "", hash || "/");
  else history.pushState(state, "", hash || "/");
  void show(message);
}

function back(): void {
  if (history.state?.before) return history.back();
  const { screen, name } = place();
  go(screen === "history" ? `#${name}` : "", { replace: true });
}

function openRow(name: string): void {
  if (panel.open && (name === note.draft?.id || name === note.draft?.key)) panel.close();
  else go(`#${name}`);
}

async function show(message: Message | null = null): Promise<void> {
  const mine = ++turn;
  if (screen === "list") listScroll = scrollY;
  if (panel.open) panel.close();
  logins.close();
  say(message);
  let { screen: wanted, name } = place();
  const id = became.get(name);
  if (id) history.replaceState(history.state, "", `#${(name = id)}`);

  if (wanted === "home" || wanted === "deleted") {
    if (phone.matches) {
      closeNote();
      setScreen(wanted === "home" ? "list" : "deleted");
      showList(wanted === "home" ? "notes" : "deleted");
      return scrollTo(0, wanted === "home" ? listScroll : 0);
    }
    // Another device may have deleted the first note of the list from before.
    listed = "notes";
    await loadList();
    if (mine !== turn) return;
    const waiting = outbox.unsent()[0];
    const first = waiting ? (waiting.id ?? waiting.key) : notes?.[0]?.id;
    if (first || notes) go(first ? `#${first}` : "#new", { replace: true, message });
    if (wanted === "deleted") openPanel("deleted");
    return;
  }

  // Nobody wrote in a new note that is not known any more.
  if (wanted === "new" || (isNew(name) && note.draft?.key !== name && !outbox.find(name))) {
    // One empty note is enough.
    if (!note.draft || note.draft.id || note.draft.unsent) openNote(outbox.open(null));
    history.replaceState(history.state, "", `#${note.draft!.key}`);
    setScreen("note");
    scrollTo(0, 0);
    return note.focus();
  }

  if (!note.draft || (note.draft.key !== name && note.draft.id !== name)) {
    let draft = outbox.find(name);
    if (!draft) {
      const found = await outbox.read(name);
      if (mine !== turn) return;
      // This tab may have started a draft of it in the meantime.
      draft = outbox.find(name);
      if (!draft) {
        if (failed(found)) {
          if (found.error === "not-found" || found.error === "gone") return go("", { replace: true, message: ["This note does not exist any more."] });
          return explain(found, "This note cannot be opened.");
        }
        draft = outbox.open(found);
        draft.conflictOf = found.conflictOf;
      }
    }
    // An unsent copy does not know its first note after a new start.
    const copy = draft.id;
    draft.conflictOf ??= notes?.find((other) => other.id === copy)?.conflictOf ?? null;
    openNote(draft);
    scrollTo(0, 0);
  }
  if (wanted === "note") {
    setScreen("note");
    // On a phone this would open the keyboard.
    if (!phone.matches) note.focus();
    return;
  }

  const draft = note.draft!;
  if (!(await draft.settle()) || !draft.id) {
    if (mine === turn) go(`#${draft.id ?? draft.key}`, { replace: true, message: ["The history opens when the text is sent."] });
    return;
  }
  if (mine !== turn) return;
  knownGone = !!draft.deleted;
  setScreen("history");
  scrollTo(0, 0);
  const shown = old.show(draft.id, draft.base, draft.text);
  old.focus();
  await shown;
}

function openNote(draft: Draft): void {
  note.open(draft);
  showDanger();
}

function closeNote(): void {
  note.close();
  showDanger();
}

function setScreen(next: Screen): void {
  if (screen === "history" && next !== "history") old.close();
  screen = next;
  byId("note").hidden = next !== "note";
  byId("history").hidden = next !== "history";
  byId("list").hidden = next !== "list" && next !== "deleted";
  const inside = next === "history" || next === "deleted";
  byId("back").hidden = !inside;
  byId("menu-button").hidden = inside;
  byId("new").hidden = inside || (next === "note" && phone.matches);
  byId("all").hidden = next !== "note";
  const right = [byId("new"), byId("all")].filter((icon) => !icon.hidden).length;
  document.querySelector("header")!.dataset.right = String(right);
  showTitle();
  if (next === "note") showNote();
}

function showTitle(): void {
  // Not in the title of the page, because the browser keeps that in its history.
  byId("title").textContent = { note: note.title(), history: "History of this note", list: "Notes", deleted: "Recently deleted" }[screen!];
}

function showNote(): void {
  note.showState();
  if (screen === "note") showTitle();
}

// The list

const listShown = () => panel.open || screen === "list" || screen === "deleted";

function drawList(): void {
  if (listed === "deleted") list.showDeleted(deleted);
  else list.showNotes(notes, outbox.unsent(), panel.open ? (note.draft?.id ?? note.draft?.key ?? null) : null);
}

let refreshing: ReturnType<typeof setTimeout> | undefined;
/** Files that are on their way to the server. Each one is a change. */
let uploading = 0;
/** Loads the visible list again, once for many changes that come together. */
function refreshList(): void {
  clearTimeout(refreshing);
  refreshing = setTimeout(() => {
    if (!listShown()) return;
    void loadList();
    if (listed === "notes") list.searchAgain();
  }, uploading ? 1000 : 100);
}

let loads = 0;
async function loadList(): Promise<void> {
  const mine = ++loads;
  const what = listed;
  const answer = await (what === "deleted" ? api.deleted() : api.list());
  if (mine !== loads) return;
  if (failed(answer)) {
    // What the user reads there now is more important.
    if (!byId("notice").textContent) explain(answer, "The list cannot be loaded.");
    return;
  }
  if (what === "deleted") deleted = answer.notes;
  else notes = answer.notes;
  if (listShown()) drawList();
  if (note.draft) note.showState();
}

function showList(what: typeof listed): void {
  if (phone.matches && what !== (screen === "deleted" ? "deleted" : "notes")) return go(what === "deleted" ? "#deleted" : "");
  listed = what;
  if (phone.matches) byId("list").append(list.root);
  drawList();
  if (panel.open) list.focus();
  void loadList();
  if (what === "notes") list.searchAgain();
}

function openPanel(what: typeof listed): void {
  panel.append(list.root);
  list.clearSearch();
  panel.showModal();
  showList(what);
}

async function restore(id: string): Promise<void> {
  const answer = await api.restore(id);
  if (failed(answer)) return explainAction(answer, "the note", "restored");
  listed = "notes";
  notes = null;
  void loadList();
  // The open note may be this one, with the version from before.
  if (note.draft?.id === id) await outbox.follow(id);
  go(`#${id}`, { message: ["Restored."] });
}

// The menu

const actions: Record<string, () => void | Promise<void>> = {
  history: () => go(`#${note.draft!.id ?? note.draft!.key}/history`),

  async delete() {
    const { draft } = note;
    if (!draft) return;
    if (!(await draft.settle())) return say(["Not deleted, because its text is not sent yet."]);
    const { id } = draft;
    if (!id) return go("", { replace: true });
    const answer = await api.remove(id, draft.base);
    if (failed(answer)) {
      explainAction(answer, "the note", "deleted");
      return outbox.follow(id);
    }
    if (draft.unsent || draft.base > answer.version) return say(["Not deleted, because you changed it."]);
    const undo = { label: "Undo", run: () => void restore(id) };
    if (note.draft !== draft) return say(["Deleted. It can be restored for 30 days.", undo]);
    closeNote();
    notes = notes?.filter((other) => other.id !== id) ?? null;
    go("", { replace: true, message: ["Deleted. It can be restored for 30 days.", undo] });
  },

  upload: () => byId("files").click(),

  async download() {
    const sent = await outbox.settle();
    // A download after an ended login would be the login page.
    const login = await api.me();
    if (failed(login)) return explain(login, "The notes cannot be downloaded.");
    make("a", { href: "/api/download", download: "" }).click();
    if (!sent) say(["Text that is not sent yet is not in the download."]);
  },

  async logins() {
    const login = await api.me();
    if (failed(login)) explain(login, "The list cannot be loaded.");
    else void logins.open(login.session ?? "");
  },

  "sign-out": () => signOut(false),
};

async function signOut(everywhere: boolean): Promise<void> {
  // Another tab may have unsent text too.
  if (!(await outbox.settle()) || (await within(1000, outbox.store.keys()).catch(() => [])).length) return say(["You are still signed in, because some text is not sent yet."]);
  const login = await api.me();
  if (!failed(login) && !login.session) return location.assign(SIGN_OUT);
  const answer = failed(login) ? login : await (everywhere ? api.endSessions() : api.signOut());
  if (failed(answer) && answer.error !== "signed-out") return explain(answer, "You are still signed in.");
  location.assign(SIGN_IN);
}

async function upload(files: File[]): Promise<void> {
  const problems: string[] = [];
  const drafts = [];
  for (const file of files) {
    const read = await readFile(file);
    if ("problem" in read) {
      problems.push(read.problem);
      continue;
    }
    // From here on it is like typed text: the browser keeps it until the server has it.
    const draft = outbox.open(null);
    draft.edit(read.text);
    draft.close();
    drafts.push(draft);
  }
  uploading += drafts.length;
  const sent = (await Promise.all(drafts.map((draft) => draft.settle()))).filter(Boolean).length;
  uploading -= drafts.length;
  const texts = [];
  if (sent) texts.push(`${count(sent)} uploaded.`);
  const kept = drafts.filter((draft) => draft.kept).length;
  if (kept) texts.push(`${count(kept)} not sent yet, and kept in this browser.`);
  const lost = drafts.filter((draft) => draft.unsent).length - kept;
  if (lost) texts.push(`${count(lost)} not sent, and not kept in this browser. Leave the page open.`);
  say([[...texts, ...problems].join(" "), sent === 1 && files.length === 1 ? { label: "Open it", href: `#${drafts[0]!.id}` } : undefined]);
  void loadList();
}

/** Looks for a newer text of the open note, for example from another device. */
function follow(): void {
  if (note.draft?.id) void outbox.follow(note.draft.id);
}

async function restoreVersion(version: number, text: string): Promise<void> {
  const { draft } = note;
  if (!draft?.id) return;
  const { id } = draft;
  const answer = await api.restoreVersion(id, version, old.base);
  if (failed(answer)) {
    explainAction(answer, "the version", "restored");
    return outbox.follow(id);
  }
  outbox.wrote(id, { version: answer.version, text });
  // To the note, which is usually the page before this one.
  if (history.state?.before) {
    addEventListener("popstate", () => say(["Restored. The text from before is in the history."]), { once: true });
    history.back();
  } else go(`#${id}`, { replace: true, message: ["Restored. The text from before is in the history."] });
}

// Buttons and events

byId("new").addEventListener("click", () => go("#new"));
byId("back").addEventListener("click", back);
byId("all").addEventListener("click", () => {
  if (!phone.matches) openPanel("notes");
  else if (history.state?.before === "list") history.back();
  else go("");
});

panel.addEventListener("click", (event) => event.target === panel && panel.close());
panel.addEventListener("close", () => {
  listed = "notes";
  if (screen === "note") note.focus();
});

menu.addEventListener("click", (event) => {
  const name = (event.target as HTMLElement).dataset.do;
  if (!name) return;
  menu.hidePopover();
  void actions[name]!();
});
const items = () => [...menu.querySelectorAll<HTMLElement>("button:not([hidden])")];
menu.addEventListener("beforetoggle", () => {
  const known = screen === "note" && !!(note.draft?.id || note.draft?.unsent);
  for (const name of ["history", "delete"]) menu.querySelector<HTMLElement>(`[data-do=${name}]`)!.hidden = !known;
});
menu.addEventListener("toggle", (event) => (event as ToggleEvent).newState === "open" && items()[0]!.focus());
menu.addEventListener("keydown", (event) => moveFocus(event, items()));

const files = byId<HTMLInputElement>("files");
files.addEventListener("change", () => {
  void upload([...files.files!]);
  files.value = "";
});

let waking: ReturnType<typeof setTimeout> | undefined;
/** The user comes back to this page, or the connection does. The browser often says both at the same time. */
function wake(): void {
  if (document.visibilityState === "hidden") return;
  live.wake();
  outbox.wake();
  clearTimeout(waking);
  waking = setTimeout(() => {
    void outbox.adopt();
    follow();
    refreshList();
  }, 50);
}

addEventListener("popstate", () => void show());
addEventListener("online", wake);
// The browser would find out much later that the connection is gone.
addEventListener("offline", () => live.stop());
addEventListener("focus", wake);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden") return wake();
  outbox.hide();
  live.hide();
});
addEventListener("pagehide", () => outbox.hide());
addEventListener("beforeunload", (event) => outbox.unsafe && event.preventDefault());
phone.addEventListener("change", () => void show());
document.querySelector("header")!.inert = false;

const adopted = outbox.adopt();
void api.me().then((login) => {
  if (failed(login)) return;
  byId("visitor").textContent = login.name;
  // Cloudflare Access has its own list.
  menu.querySelector<HTMLElement>("[data-do=logins]")!.hidden = !login.session;
});
// First the unsent texts of the last visit, so that a note opens with its newest text.
await show((await adopted) ? null : ["This browser cannot keep unsent text. Leave the page open until a note says Saved."]);
if (document.visibilityState !== "hidden") live.wake();
