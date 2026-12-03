/**
 * Tiny CSV/TSV timetable parser. Deliberately dependency-free and strict:
 * the teacher sees exactly which line failed before anything is written, and
 * the importer never guesses a year or a time zone.
 */

export interface ScheduleCsvRow {
  title: string;
  date: string;
  start: string;
  end: string;
  starts_at: string;
  ends_at: string;
}

export interface ScheduleCsvResult {
  rows: ScheduleCsvRow[];
  errors: string[];
  total: number;
}

export const MAX_CSV_ROWS = 300;

const ALIASES: Record<"date" | "start" | "end" | "title", string[]> = {
  date: ["date", "дата", "день"],
  start: ["start", "начало", "начало_время", "с"],
  end: ["end", "конец", "конец_время", "по"],
  title: ["title", "название", "предмет", "событие", "event"],
};

function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[\s-]+/g, "_");
}

/** RFC-4180 enough for a timetable: quotes, doubled quotes, commas inside. */
export function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(line: string): string {
  const candidates = [",", ";", "\t"];
  return candidates.reduce((best, candidate) =>
    line.split(candidate).length > line.split(best).length ? candidate : best
  );
}

function parseDate(value: string): { year: number; month: number; day: number } | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const dotted = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(value.trim());
  if (dotted) return { year: Number(dotted[3]), month: Number(dotted[2]), day: Number(dotted[1]) };
  return null;
}

function parseTime(value: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function validDate(parts: { year: number; month: number; day: number }): boolean {
  const date = new Date(parts.year, parts.month - 1, parts.day);
  return (
    date.getFullYear() === parts.year &&
    date.getMonth() === parts.month - 1 &&
    date.getDate() === parts.day
  );
}

export function parseScheduleCsv(text: string): ScheduleCsvResult {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const errors: string[] = [];
  if (lines.length === 0) {
    return { rows: [], errors: ["Файл пуст."], total: 0 };
  }

  const delimiter = detectDelimiter(lines[0]);
  const first = splitDelimitedLine(lines[0], delimiter).map(normalize);
  const hasHeader = ALIASES.date.some((alias) => first.includes(alias));
  const columnIndex = { date: 0, start: 1, end: 2, title: 3 };
  if (hasHeader) {
    for (const key of Object.keys(ALIASES) as Array<keyof typeof ALIASES>) {
      const index = first.findIndex((cell) => ALIASES[key].includes(cell));
      if (index >= 0) columnIndex[key] = index;
    }
  }

  const body = hasHeader ? lines.slice(1) : lines;
  if (body.length > MAX_CSV_ROWS) {
    return {
      rows: [],
      errors: [`Слишком много строк: ${body.length}. За один раз можно импортировать до ${MAX_CSV_ROWS}.`],
      total: body.length,
    };
  }

  const rows: ScheduleCsvRow[] = [];
  body.forEach((line, offset) => {
    const lineNumber = offset + (hasHeader ? 2 : 1);
    const cells = splitDelimitedLine(line, delimiter);
    const dateParts = parseDate(cells[columnIndex.date] || "");
    const start = parseTime(cells[columnIndex.start] || "");
    const end = parseTime(cells[columnIndex.end] || "");
    const title = (cells[columnIndex.title] || "").trim();
    if (!dateParts || !validDate(dateParts)) {
      errors.push(`Строка ${lineNumber}: неверная дата.`);
      return;
    }
    if (!start || !end) {
      errors.push(`Строка ${lineNumber}: время должно быть в формате ЧЧ:ММ.`);
      return;
    }
    if (title.length < 2 || title.length > 150) {
      errors.push(`Строка ${lineNumber}: название должно быть от 2 до 150 символов.`);
      return;
    }
    const startDate = new Date(
      dateParts.year,
      dateParts.month - 1,
      dateParts.day,
      start.hour,
      start.minute
    );
    const endDate = new Date(
      dateParts.year,
      dateParts.month - 1,
      dateParts.day,
      end.hour,
      end.minute
    );
    if (endDate <= startDate) {
      errors.push(`Строка ${lineNumber}: окончание должно быть позже начала.`);
      return;
    }
    rows.push({
      title,
      date: `${dateParts.year}-${String(dateParts.month).padStart(2, "0")}-${String(dateParts.day).padStart(2, "0")}`,
      start: `${String(start.hour).padStart(2, "0")}:${String(start.minute).padStart(2, "0")}`,
      end: `${String(end.hour).padStart(2, "0")}:${String(end.minute).padStart(2, "0")}`,
      starts_at: startDate.toISOString(),
      ends_at: endDate.toISOString(),
    });
  });

  return { rows, errors, total: body.length };
}

export function sampleScheduleCsv(): string {
  return [
    "date,start,end,title",
    "2026-12-14,09:00,09:45,Алгебра",
    "2026-12-14,10:00,10:45,Геометрия",
    "2026-12-15,09:00,09:45,Русский язык",
  ].join("\n");
}
