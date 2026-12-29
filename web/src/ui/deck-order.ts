/** Oldest first; anything put off with "Later" goes behind the rest, in the order it was put off. */
export function inDeckOrder<T extends { id: string; at: number }>(cards: T[], later: string[]): T[] {
  return [...cards].sort((x, y) => later.indexOf(x.id) - later.indexOf(y.id) || x.at - y.at || x.id.localeCompare(y.id));
}
/** Small numbers as words, for the sentences under page names. */
export const word = (n: number) => ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'][n] ?? String(n);
/** The sentence under "Inbox": what waits, then what runs. The page's name itself never changes. */
export function inboxLine(needs: number, working: number): string {
  if (!needs) return 'You’re all caught up.';
  return `${word(needs)} thing${needs === 1 ? ' needs' : 's need'} you.${working ? ` ${word(working)} agent${working === 1 ? ' is' : 's are'} working.` : ''}`;
}
