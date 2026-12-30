const DAY = 24 * 60 * 60_000;
const format = (options: Intl.DateTimeFormatOptions) => {
  const made = new Intl.DateTimeFormat("en-GB", options);
  return (time: number) => made.format(time);
};
const clock = format({ hour: "2-digit", minute: "2-digit" });
const weekday = format({ weekday: "short" });
const date = format({ day: "numeric", month: "short" });
const dateAndYear = format({ day: "numeric", month: "short", year: "numeric" });

/** Midnights between two times, in the user's time zone. Half a day more, because a day can have 23 hours. */
function daysAgo(time: number, now: number): number {
  const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
  return Math.floor((midnight(now) - midnight(time) + DAY / 2) / DAY);
}

function day(time: number, now: number): string {
  const days = daysAgo(time, now);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return weekday(time);
  return new Date(time).getFullYear() === new Date(now).getFullYear() ? date(time) : dateAndYear(time);
}

/** For the list: `Today 14:20`, `Yesterday`, `Mon`, `24 Dec` */
export const shortTime = (time: number, now = Date.now()) => (daysAgo(time, now) === 0 ? `Today ${clock(time)}` : day(time, now));

/** For the history: `Yesterday 18:30` */
export const fullTime = (time: number, now = Date.now()) => `${day(time, now)} ${clock(time)}`;
