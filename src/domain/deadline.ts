export const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function moscowCalendarDate(date: Date, offsetDays = 0): string {
  const moscow = new Date(date.getTime() + MOSCOW_OFFSET_MS);
  return new Date(Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth(), moscow.getUTCDate() + offsetDays))
    .toISOString()
    .slice(0, 10);
}

export function deadlineCalendarDate(deadline: string): string | undefined {
  if (DATE_ONLY.test(deadline)) {
    const date = new Date(`${deadline}T00:00:00.000Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== deadline ? undefined : deadline;
  }
  const date = new Date(deadline);
  return Number.isNaN(date.getTime()) ? undefined : moscowCalendarDate(date);
}

export function formatDeadline(deadline: string): string {
  if (DATE_ONLY.test(deadline)) {
    return new Date(`${deadline}T00:00:00.000Z`).toLocaleDateString('ru-RU', {
      timeZone: 'UTC',
      day: '2-digit',
      month: '2-digit',
    });
  }
  return new Date(deadline).toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
