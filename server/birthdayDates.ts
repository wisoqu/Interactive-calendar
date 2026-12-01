/** Shared calendar rules for annual birthdays. */

export function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** Birthdays are annual: Feb 29 falls back to Feb 28 in non-leap years. */
export function birthdayDateForYear(monthDay: string, year: number): string {
  if (monthDay === "02-29" && !isLeapYear(year)) {
    return `${year}-02-28`;
  }
  return `${year}-${monthDay}`;
}

/** Exclusive DTEND for an all-day ICS event. */
export function nextCalendarDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return parsed.toISOString().slice(0, 10);
}
