/** Finds an element of index.html. */
export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Makes an element. Text goes in as text and never as HTML. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

/** Moves the focus with the arrow keys, Home and End. True when it did. */
export function moveFocus(event: KeyboardEvent, items: HTMLElement[], [back, forward] = ["ArrowUp", "ArrowDown"]): boolean {
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = { [back!]: Math.max(0, at - 1), [forward!]: Math.min(items.length - 1, at + 1), Home: 0, End: items.length - 1 }[event.key];
  if (next === undefined || !items.length) return false;
  event.preventDefault();
  items[next]!.focus();
  return true;
}
