/** Removes the braces BibTeX uses to protect capitalization, for display and search. */
export function plainBibText(value: string): string {
  return value.replace(/[{}]/g, '')
}
