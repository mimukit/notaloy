import type { OldVersion } from "../shared/api.ts";
import type { Markdown } from "../shared/markdown.ts";
import { byId, make, moveFocus } from "./dom.ts";
import { createEditor, type Editor } from "./editor.ts";
import type { Failure } from "./outbox.ts";
import { type Answer, api, failed } from "./server.ts";
import { fullTime } from "./time.ts";

/** A row of versions, and the chosen one below it. */
export class HistoryScreen {
  readonly #times = byId("times");
  readonly #restore = byId<HTMLButtonElement>("restore");
  #old: Editor | null = null;
  #id = "";
  /** The version that the user saw when this screen opened. A restore starts from it, so it never replaces an unseen text. */
  base = 0;
  #now = "";
  #chosen: OldVersion | null = null;
  /** The text of the chosen version, as soon as it is here */
  #text = "";
  /** A slow answer must not replace a later one. */
  #turn = 0;

  constructor(
    readonly markdown: Markdown,
    readonly actions: { restore: (version: OldVersion, text: string) => void; fail: (failure: Failure) => void },
  ) {
    this.#restore.addEventListener("click", () => this.#chosen && actions.restore(this.#chosen, this.#text));
    this.#times.addEventListener("keydown", (event) => {
      if (moveFocus(event, [...this.#times.children] as HTMLElement[], ["ArrowLeft", "ArrowRight"])) (document.activeElement as HTMLElement).click();
    });
  }

  async show(id: string, base: number, now: string): Promise<void> {
    this.close();
    this.#id = id;
    this.base = base;
    this.#now = now;
    this.#old = createEditor({ parent: byId("old"), markdown: this.markdown, text: now, readOnly: true });
    this.#draw([]);
    const turn = this.#turn;
    const answer = await api.versions(id);
    if (turn !== this.#turn) return;
    if (failed(answer)) return this.actions.fail(answer);
    this.#draw(answer.versions);
  }

  close(): void {
    this.#turn++;
    this.#old?.view.destroy();
    this.#old = null;
  }

  focus(): void {
    this.#times.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
  }

  #draw(versions: OldVersion[]): void {
    const hadFocus = this.#times.contains(document.activeElement);
    const tabs = [null, ...versions].map((version, i) => {
      const tab = make("button", { id: `version-${i}`, role: "tab", textContent: version ? fullTime(version.savedAt) : "Now" });
      tab.setAttribute("aria-controls", "old");
      tab.addEventListener("click", () => void this.#choose(tab, version));
      return tab;
    });
    this.#times.replaceChildren(...tabs);
    this.#mark(tabs[0]!, null);
    if (hadFocus) this.focus();
  }

  #mark(chosen: HTMLElement, version: OldVersion | null): void {
    for (const tab of this.#times.children) {
      tab.setAttribute("aria-selected", String(tab === chosen));
      (tab as HTMLElement).tabIndex = tab === chosen ? 0 : -1;
    }
    byId("old").setAttribute("aria-labelledby", chosen.id);
    chosen.scrollIntoView({ block: "nearest", inline: "nearest" });
    this.#chosen = version;
    this.#restore.classList.toggle("away", !version);
    // Never offer a text that the user does not see yet.
    this.#restore.disabled = true;
  }

  async #choose(tab: HTMLElement, version: OldVersion | null): Promise<void> {
    this.#mark(tab, version);
    const turn = ++this.#turn;
    const answer: Answer<{ text: string }> = version ? await api.version(this.#id, version.version) : { text: this.#now };
    if (turn !== this.#turn) return;
    if (failed(answer)) return this.actions.fail(answer);
    this.#text = answer.text;
    this.#old?.load(answer.text);
    this.#restore.disabled = !version;
  }
}
