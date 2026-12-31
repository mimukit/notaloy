import { type LoginEntry, MAX_TOKEN_NAME } from "../shared/api.ts";
import { byId, make } from "./dom.ts";
import type { Failure } from "./outbox.ts";
import { api, failed } from "./server.ts";
import { shortTime } from "./time.ts";

/** The browsers that are signed in, and the tokens of programs. Only with the built-in login. */
export class LoginsScreen {
  readonly #dialog = byId<HTMLDialogElement>("logins");
  readonly #name = byId<HTMLInputElement>("token-name");
  readonly #token = byId<HTMLInputElement>("token");
  readonly #status = byId("logins-status");
  /** The ID of this browser. */
  #here = "";

  constructor(readonly actions: { everywhere: () => void; fail: (failure: Failure, what: string) => void }) {
    this.#name.maxLength = MAX_TOKEN_NAME;
    byId("everywhere").addEventListener("click", () => {
      this.close();
      actions.everywhere();
    });
    byId("new-token").addEventListener("submit", (event) => {
      event.preventDefault();
      void this.#make();
    });
    byId("copy").addEventListener("click", () => void this.#copy());
    byId("logins-close").addEventListener("click", () => this.close());
    // The token must not stay on a page that is open for days.
    this.#dialog.addEventListener("close", () => this.#showToken(""));
  }

  async open(here: string): Promise<void> {
    this.#here = here;
    this.#status.textContent = "";
    if (await this.#load()) this.#dialog.showModal();
  }

  close(): void {
    if (this.#dialog.open) this.#dialog.close();
  }

  #fail(failure: Failure, what: string): false {
    this.close();
    this.actions.fail(failure, what);
    return false;
  }

  async #load(): Promise<boolean> {
    const answer = await api.logins();
    if (failed(answer)) return this.#fail(answer, "The list cannot be loaded.");
    const rows = (kind: LoginEntry["kind"]) => answer.logins.filter((one) => one.kind === kind).map((one) => this.#row(one));
    byId("sessions").replaceChildren(...rows("person"));
    const tokens = rows("device");
    byId("tokens").replaceChildren(...(tokens.length ? tokens : [make("li", {}, "No tokens yet.")]));
    return true;
  }

  #row({ id, kind, name, createdAt, usedAt }: LoginEntry): HTMLElement {
    const small = (time: number) => shortTime(time).replace(/^[TY]/, (letter) => letter.toLowerCase());
    const [made, end, ended] = kind === "person" ? ["Signed in", "End", "The session was ended."] : ["Made", "Revoke", "The token was revoked."];
    const button = make("button", { className: "link", ariaLabel: `${end} ${name}` }, end!);
    button.addEventListener("click", async () => {
      const answer = await api.endLogin(id);
      if (failed(answer)) return this.#fail(answer, "Nothing was ended.");
      if (await this.#load()) this.#say(ended!);
    });
    const used = usedAt === createdAt ? "not used since" : `used ${small(usedAt)}`;
    return make("li", { className: "row" }, make("strong", {}, name), id === this.#here ? make("time", {}, "This browser") : button, make("span", {}, `${made} ${small(createdAt)}, ${used}`));
  }

  async #make(): Promise<void> {
    const name = this.#name.value.trim();
    if (!name) return this.#name.focus();
    const answer = await api.newToken(name);
    if (failed(answer)) return void this.#fail(answer, "The token was not made.");
    this.#name.value = "";
    if (!(await this.#load())) return;
    this.#showToken(answer.token);
    this.#token.select();
    this.#say("Copy the token now. It is not shown again.");
    this.#token.scrollIntoView({ block: "center" });
  }

  async #copy(): Promise<void> {
    this.#token.select();
    const copied = await navigator.clipboard.writeText(this.#token.value).then(() => true, () => false);
    this.#say(copied ? "Copied. The token is not shown again." : "The browser did not copy it. Copy the marked text yourself.");
  }

  #showToken(token: string): void {
    this.#token.value = token;
    byId("made").hidden = !token;
  }

  #say(text: string): void {
    this.#status.textContent = text;
  }
}
