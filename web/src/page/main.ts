const status = document.querySelector<HTMLElement>("#visitor")!;

const answer = await fetch("/api/me");
if (answer.ok) {
  const visitor: { name: string } = await answer.json();
  status.textContent = `Signed in as ${visitor.name}`;
} else {
  status.textContent = "You are not signed in.";
}
