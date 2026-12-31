import { type APIRequestContext, expect, type Page } from "@playwright/test";
import type { Note, NoteList, NoteSummary, Written } from "../src/shared/api.ts";

/** The server, as another device sees it. */
export class Device {
  constructor(
    readonly request: APIRequestContext,
    readonly origin: string,
  ) {}

  async #send<T>(method: string, path: string, body: object): Promise<T> {
    const answer = await this.request.fetch(`/api/${path}`, { method, headers: { Origin: this.origin }, data: { save: crypto.randomUUID(), ...body } });
    expect(answer.status()).toBe(200);
    return answer.json();
  }
  async #get<T>(path: string): Promise<T> {
    return (await this.request.get(`/api/${path}`)).json();
  }
  create = (text: string) => this.#send<Written>("POST", "notes", { text });
  save = ({ id, version }: Pick<Written, "id" | "version">, text: string) => this.#send<Written>("PUT", `notes/${id}`, { base: version, text });
  remove = ({ id, version }: Pick<Written, "id" | "version">) => this.#send<Written>("POST", `notes/${id}/delete`, { base: version });
  restoreVersion = ({ id, version }: Written, old: number) => this.#send<Written>("POST", `notes/${id}/versions/${old}/restore`, { base: version });
  read = (id: string) => this.#get<Note>(`notes/${id}`);
  text = async (id: string) => (await this.read(id)).text;
  /** The notes whose title has these words. Each test uses its own. */
  find = async (words: string): Promise<NoteSummary[]> => (await this.#get<NoteList>("notes")).notes.filter(({ title }) => title.includes(words));
}

/** A title that no other test has. */
export const newTitle = (name = "Note") => `${name} ${crypto.randomUUID().slice(0, 8)}`;

export const editor = (page: Page) => page.getByRole("textbox", { name: "Note" });
export const state = (page: Page) => page.locator("#state");

/** Opens a note and puts the cursor at its end. */
export async function openAt(page: Page, id: string) {
  await page.goto(`/#${id}`);
  await editor(page).focus();
  await page.keyboard.press("ControlOrMeta+End");
}

export async function choose(page: Page, item: string) {
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** From a note to the list. On a phone this is a screen, and on a desktop a panel. */
export async function openList(page: Page) {
  // A page that still opens its first note would close the panel again.
  await editor(page).waitFor();
  await page.getByRole("button", { name: "All notes" }).click();
  await expect(page.getByPlaceholder("Search notes")).toBeVisible();
}

/** The page hears nothing of a change, as in a network that blocks WebSockets. */
export const deafen = (page: Page) => page.routeWebSocket("**/api/live", () => {});
