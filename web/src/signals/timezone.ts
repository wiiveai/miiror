export function readTimeZone(intl: Pick<typeof Intl, 'DateTimeFormat'> = Intl): string {
  try { return intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/** "America/Los_Angeles" names its largest city, which is as close as a clock gets. */
export const tzCity = (tz: string): string => (tz.split('/').pop() ?? tz).replace(/_/g, ' ');
