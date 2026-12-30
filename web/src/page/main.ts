// Puts the parts together: what each address shows, and what each button does.
import type { NoteSummary } from "../shared/api.ts";
import { byId, make, moveFocus } from "./dom.ts";
import { loadMarkdown } from "./editor.ts";
import { count, readFile } from "./files.ts";
import { HistoryScreen } from "./history.ts";
import { entries, NoteList } from "./list.ts";
import { NoteScreen } from "./note.ts";
import { type Failure, Outbox } from "./outbox.ts";
import { api, failed, SIGN_IN, SIGN_OUT } from "./server.ts";
import { openStore, tabLocks } from "./store.ts";

type Screen = "note" | "history" | "list" | "deleted";
type Message = [text: string, action?: { label: string; run: () => void } | { label: string; href: string }];

const phone = matchMedia("(width < 480px)");
const panel = byId<HTMLDialogElement>("panel");
const menu = byId("menu");
const markdown = await loadMarkdown();

let screen: Screen | null = null;
let notes: NoteSummary[] | null = null;
let deleted: NoteSummary[] | null = null;
/** What the list shows, in the panel or as a screen */
let listed: "notes" | "deleted" = "notes";
let listScroll = 0;
/** Grows with each change of the screen, so that a slow answer cannot replace a later screen. */
let turn = 0;

const outbox = new Outbox({
  store: openStore(),
  locks: tabLocks,
  server: api,
  onChange(draft) {
    if (draft === note.draft) showNote();
    if (listShown()) drawList();
  },
  onWritten(draft) {
    if (draft === note.draft && place().name !== draft.id) {
      // A new note has its ID now, or a conflict made a copy.
      history.replaceState(history.state, "", `#${draft.id}${place().screen === "history" ? "/history" : ""}`);
    }
    if (listShown()) void loadList();
  },
});
const note = new NoteScreen(markdown, (id) => !notes || notes.some((other) => other.id === id));
const list = new NoteList({
  open: openRow,
  restore: (id) => void restore(id),
  end: () => showList(listed === "notes" ? "deleted" : "notes"),
  escape(event) {
    if (!panel.open) return;
    event.preventDefault();
    panel.close();
  },
});
const old = new HistoryScreen(markdown, { restore: ({ version }) => void restoreVersion(version), fail: (failure) => explain(failure, "This version cannot be shown.") });

// Messages

function say(message: Message | null): void {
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
};

function explain({ error }: Failure, what: string): void {
  if (error === "signed-out") say(["Your login has ended.", { label: "Sign in again", href: SIGN_IN }]);
  else say([`${what} ${REASONS[error] ?? "The server had a problem. Try again."}`]);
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
  say(message);
  const { screen: wanted, name } = place();

  if (wanted === "home" || wanted === "deleted") {
    if (phone.matches) {
      note.close();
      setScreen(wanted === "home" ? "list" : "deleted");
      showList(wanted === "home" ? "notes" : "deleted");
      return scrollTo(0, wanted === "home" ? listScroll : 0);
    }
    if (!notes) await loadList();
    if (mine !== turn) return;
    const waiting = outbox.unsent()[0];
    const first = waiting ? (waiting.id ?? waiting.key) : notes?.[0]?.id;
    if (first || notes) go(first ? `#${first}` : "#new", { replace: true, message });
    if (wanted === "deleted") openPanel("deleted");
    return;
  }

  if (wanted === "new") {
    // One empty note is enough.
    if (!note.draft || note.draft.id || note.draft.unsent) note.open(outbox.open(null));
    history.replaceState(history.state, "", `#${note.draft!.key}`);
    setScreen("note");
    scrollTo(0, 0);
    return note.focus();
  }

  if (!note.draft || (note.draft.key !== name && note.draft.id !== name)) {
    let draft = outbox.find(name);
    if (!draft) {
      const found = await tabLocks.during(`note:${name}`, () => api.read(name));
      if (mine !== turn) return;
      // This tab may have started a draft of it in the meantime.
      draft = outbox.find(name);
      if (!draft) {
        if (failed(found)) {
          if (found.error === "not-found") return go("", { replace: true, message: ["This note does not exist any more."] });
          return explain(found, "This note cannot be opened.");
        }
        draft = outbox.open(found);
        draft.conflictOf = found.conflictOf;
        if (found.deletedAt !== null) say(["This note is deleted. A change brings it back.", { label: "Restore", run: () => void restore(found.id) }]);
      }
    }
    // An unsent copy does not know its first note after a new start.
    const { id } = draft;
    draft.conflictOf ??= notes?.find((other) => other.id === id)?.conflictOf ?? null;
    note.open(draft);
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
  setScreen("history");
  scrollTo(0, 0);
  const shown = old.show(draft.id, draft.text);
  old.focus();
  await shown;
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
  else list.showNotes(notes && entries(notes, outbox.unsent(), markdown), panel.open ? (note.draft?.id ?? note.draft?.key ?? null) : null);
}

let loads = 0;
async function loadList(): Promise<void> {
  const mine = ++loads;
  const what = listed;
  const answer = await (what === "deleted" ? api.deleted() : api.list());
  if (mine !== loads) return;
  if (failed(answer)) return explain(answer, "The list cannot be loaded.");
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
}

function openPanel(what: typeof listed): void {
  panel.append(list.root);
  list.clearSearch();
  panel.showModal();
  showList(what);
}

async function restore(id: string): Promise<void> {
  const answer = await api.restore(id);
  if (failed(answer)) return explain(answer, "The note was not restored.");
  listed = "notes";
  notes = null;
  void loadList();
  // The open note may be this one, with the version from before.
  if (note.draft?.id === id) await follow();
  go(`#${id}`, { message: ["Restored."] });
}

// The menu

const actions: Record<string, () => void | Promise<void>> = {
  history: () => go(`#${place().name}/history`),

  async delete() {
    const { draft } = note;
    if (!draft) return;
    if (!(await draft.settle())) return say(["Not deleted, because its text is not sent yet."]);
    const { id } = draft;
    if (!id) return go("", { replace: true });
    const answer = await api.remove(id, draft.base);
    if (failed(answer)) {
      explain(answer, "The note was not deleted.");
      return follow();
    }
    note.close();
    notes = notes?.filter((other) => other.id !== id) ?? null;
    go("", { replace: true, message: ["Deleted. It can be restored for 30 days.", { label: "Undo", run: () => void restore(id) }] });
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

  async "sign-out"() {
    // Another tab may have unsent text too.
    if (!(await outbox.settle()) || (await outbox.store.keys().catch(() => [])).length) return say(["You are still signed in, because some text is not sent yet."]);
    location.assign(SIGN_OUT);
  },
};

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
  const sent = (await Promise.all(drafts.map((draft) => draft.settle()))).filter(Boolean).length;
  const texts = [];
  if (sent) texts.push(`${count(sent)} uploaded.`);
  if (sent < drafts.length) texts.push(`${count(drafts.length - sent)} not sent yet, and kept in this browser.`);
  say([[...texts, ...problems].join(" "), sent === 1 && files.length === 1 ? { label: "Open it", href: `#${drafts[0]!.id}` } : undefined]);
  void loadList();
}

/** Shows a newer text of the open note, for example from another device. */
async function follow(): Promise<void> {
  const { draft } = note;
  if (!draft?.id || draft.unsent) return;
  const { id } = draft;
  // Waits while another tab sends this note.
  const found = await tabLocks.during(`note:${id}`, () => api.read(id));
  if (!failed(found) && note.draft === draft && draft.id === id && found.version !== draft.base) note.follow(found);
}

async function restoreVersion(version: number): Promise<void> {
  const { draft } = note;
  if (!draft?.id) return;
  const answer = await api.restoreVersion(draft.id, version, draft.base);
  if (failed(answer)) {
    explain(answer, "The version was not restored.");
    return follow();
  }
  await follow();
  // To the note, which is usually the page before this one.
  if (history.state?.before) {
    addEventListener("popstate", () => say(["Restored. The text from before is in the history."]), { once: true });
    history.back();
  } else go(`#${draft.id}`, { replace: true, message: ["Restored. The text from before is in the history."] });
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
  outbox.wake();
  clearTimeout(waking);
  waking = setTimeout(() => {
    void outbox.adopt();
    void follow();
    if (listShown()) void loadList();
  }, 50);
}

addEventListener("popstate", () => void show());
addEventListener("online", wake);
addEventListener("focus", wake);
document.addEventListener("visibilitychange", () => (document.visibilityState === "hidden" ? outbox.hide() : wake()));
addEventListener("pagehide", () => outbox.hide());
addEventListener("beforeunload", (event) => outbox.unsafe && event.preventDefault());
phone.addEventListener("change", () => void show());

const adopted = outbox.adopt();
void api.me().then((login) => {
  if (!failed(login)) byId("visitor").textContent = login.name;
});
// First the unsent texts of the last visit, so that a note opens with its newest text.
await adopted;
await show();
