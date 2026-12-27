/**
 * Генерирует `docs/database-schema.md` из настоящей схемы SQLite.
 *
 * Скрипт поднимает приложение на временном файле базы, прогоняет все миграции и
 * описывает то, что получилось: таблицы, колонки, ключи, индексы и связи.
 * Документация поэтому не расходится с кодом — её не пишут руками.
 *
 *   npm run schema:dump
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServerApp } from "../server.ts";

interface ColumnRow {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface ForeignKeyRow {
  table: string;
  from: string;
  to: string;
  on_delete: string;
}

interface IndexRow {
  name: string;
  unique: number;
  origin: string;
}

interface TableInfo {
  name: string;
  columns: ColumnRow[];
  foreignKeys: ForeignKeyRow[];
  indexes: Array<IndexRow & { columns: string[]; expression: string | null }>;
  rows: number;
}

const GROUPS: Array<{ title: string; note: string; tables: string[] }> = [
  {
    title: "Люди и вход",
    note: "Учётные записи, сессии, восстановление пароля, подтверждение почты и важные даты профиля.",
    tables: ["users", "sessions", "reset_codes", "email_verifications", "user_key_dates"],
  },
  {
    title: "Классы и роли",
    note: "Группа, её состав, чёрный список, приватные заметки о людях и то, что определяет права на каждом запросе.",
    tables: ["classrooms", "members", "classroom_bans", "member_notes"],
  },
  {
    title: "События и расписание",
    note: "Само событие, его адресаты, ответы, отменённые вхождения серий и журнал напоминаний.",
    tables: [
      "events",
      "event_recipients",
      "event_rsvps",
      "event_cancellations",
      "event_reminder_deliveries",
    ],
  },
  {
    title: "Личный календарь",
    note: "Приватные события, скрытые пометки, подписки на внешние `.ics` и токены публичного фида.",
    tables: [
      "personal_events",
      "personal_reminder_deliveries",
      "calendar_item_state",
      "calendar_sources",
      "external_events",
      "calendar_feed_tokens",
    ],
  },
  {
    title: "Общение",
    note: "Классный чат, личные сообщения, реакции, отметки о прочтении и режим тишины.",
    tables: [
      "messages",
      "chat_read_state",
      "class_message_reactions",
      "class_chat_mutes",
      "direct_messages",
      "direct_message_reactions",
      "direct_message_read_state",
      "direct_message_preferences",
    ],
  },
  {
    title: "Файлы и доска",
    note: "Вложения на диске, скриншоты расписания и карточки доски класса.",
    tables: ["class_files", "class_schedule_images", "class_board_items", "class_board_links"],
  },
  {
    title: "Уведомления",
    note: "Куда доставлять: push-подписки браузеров, привязанные Telegram-чаты и журнал поздравлений.",
    tables: ["push_subscriptions", "telegram_links", "telegram_link_codes", "birthday_notifications"],
  },
  {
    title: "Служебные",
    note: "Применённые миграции и настройки уровня приложения.",
    tables: ["schema_migrations", "app_settings"],
  },
];

/** Короткое объяснение «зачем таблица» — единственная часть документа, написанная руками. */
const NOTES: Record<string, string> = {
  users: "Учётная запись: логин, хеш пароля, профиль, приватность дня рождения",
  sessions: "Активные сессии; в базе только SHA-256 от токена из cookie",
  reset_codes: "Одноразовые коды восстановления пароля (хеш, срок, попытки)",
  email_verifications: "Подтверждение адреса почты и смена почты",
  user_key_dates: "Важные даты профиля: экзамены, дни рождения близких",
  classrooms: "Группа/класс: владелец, инвайт-код, лимиты, статус",
  members: "Членство и роль (owner/admin/member) — источник прав на каждом запросе",
  classroom_bans: "Чёрный список класса: кто, кем и когда заблокирован",
  member_notes: "Личная заметка автора об участнике; другой человек её не увидит",
  events: "Событие: время, тип, аудитория, автор, правила повтора",
  event_recipients: "Точечные адресаты события вместо «весь класс»",
  event_rsvps: "Ответы участников «буду / не буду»",
  event_cancellations: "Отменённые вхождения серии, не задевая остальные",
  event_reminder_deliveries: "Журнал: кому и когда уже отправлено напоминание",
  personal_events: "Приватные события личного календаря",
  personal_reminder_deliveries: "Журнал напоминаний по личным событиям",
  calendar_item_state: "«Скрыть у себя» и локальные пометки поверх чужих событий",
  calendar_sources: "Подписки на внешние `.ics`; URL не покидает сервер",
  external_events: "Развёрнутые вхождения из подписок — только чтение",
  calendar_feed_tokens: "Токены публичного `.ics`-фида: токен работает как пароль",
  messages: "Сообщения классного чата",
  chat_read_state: "До какого сообщения дочитал каждый участник",
  class_message_reactions: "Реакции на сообщения чата",
  class_chat_mutes: "«Скрыть этого человека» внутри класса",
  direct_messages: "Личные сообщения между участниками общих классов",
  direct_message_reactions: "Реакции в личной переписке",
  direct_message_read_state: "Отметки о прочтении личных переписок",
  direct_message_preferences: "Блокировки и режим тишины в личных сообщениях",
  class_files: "Файлы и ссылки хранилища класса (живут 30 дней)",
  class_schedule_images: "Фотография расписания на конкретный день",
  class_board_items: "Карточки доски класса",
  class_board_links: "Связи между карточками доски",
  push_subscriptions: "Web Push подписки браузеров",
  telegram_links: "Привязанные Telegram-чаты",
  telegram_link_codes: "Одноразовые коды привязки Telegram",
  birthday_notifications: "Журнал поздравлений: кто, кому, за какой год, канал",
  schema_migrations: "Применённые миграции схемы",
  app_settings: "Настройки уровня приложения (ключ-значение)",
};

function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return String(value).replace(/\|/g, "\\|");
}

const lines: string[] = [];

function push(...values: string[]) {
  lines.push(...values);
}

async function main() {
  const dbPath = path.join(os.tmpdir(), `schema-dump-${process.pid}.sqlite`);
  const { sqliteDb: db, close } = await createServerApp({
    dbPath,
    attachFrontend: false,
    enableRateLimit: false,
    enableReminderScheduler: false,
  });

  const tableNames = (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);

  const tables: TableInfo[] = tableNames.map((name) => {
    const columns = db.prepare(`PRAGMA table_info(${name})`).all() as ColumnRow[];
    const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${name})`).all() as ForeignKeyRow[];
    const indexes = (db.prepare(`PRAGMA index_list(${name})`).all() as IndexRow[]).map((index) => ({
      ...index,
      columns: (db.prepare(`PRAGMA index_info(${index.name})`).all() as Array<{ name: string }>)
        .map((column) => column.name)
        .filter((column): column is string => Boolean(column)),
      // Индекс по выражению (lower(email)) не отдаёт колонок через PRAGMA — берём тело из DDL.
      expression:
        (
          db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(
            index.name
          ) as { sql: string | null } | undefined
        )?.sql?.replace(/^CREATE\s+(UNIQUE\s+)?INDEX\s+\S+\s+ON\s+\S*?\s*(?=\()/i, "") ?? null,
    }));
    const rows = (db.prepare(`SELECT COUNT(*) AS c FROM ${name}`).get() as { c: number }).c;
    return { name, columns, foreignKeys, indexes, rows };
  });

  const migrations = db
    .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
    .all() as Array<{ version: number; name: string }>;
  const schemaVersion = migrations.length ? migrations[migrations.length - 1].version : 0;
  const journalMode = (db.prepare("PRAGMA journal_mode").get() as { journal_mode: string })
    .journal_mode;
  const foreignKeysOn = (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number })
    .foreign_keys;

  const relationCount = tables.reduce((sum, table) => sum + table.foreignKeys.length, 0);
  const indexCount = tables.reduce(
    (sum, table) => sum + table.indexes.filter((index) => index.origin === "c").length,
    0
  );

  const known = new Set(GROUPS.flatMap((group) => group.tables));
  const ungrouped = tables.map((table) => table.name).filter((name) => !known.has(name));
  if (ungrouped.length) {
    GROUPS.push({
      title: "Без группы",
      note: "Таблицы, появившиеся после последнего обновления этого скрипта.",
      tables: ungrouped,
    });
  }

  const byName = new Map(tables.map((table) => [table.name, table]));

  push("# Схема базы данных", "");
  push("> Файл сгенерирован командой `npm run schema:dump` по **настоящей** схеме:");
  push("> скрипт поднимает временную базу, прогоняет все миграции и читает `sqlite_master`.");
  push("> Правки вручную будут потеряны при следующем запуске — меняйте миграции, не этот файл.", "");

  push("## Состояние", "");
  push("| Параметр | Значение |");
  push("| :--- | :--- |");
  push(`| Версия схемы | **${schemaVersion}** |`);
  push(`| Таблиц | **${tables.length}** |`);
  push(`| Внешних ключей | **${relationCount}** |`);
  push(`| Индексов, созданных явно | **${indexCount}** |`);
  push(`| Журнал SQLite | \`${journalMode}\` |`);
  push(`| Внешние ключи включены | ${foreignKeysOn ? "да" : "нет"} |`, "");

  push("## Как читать схему", "");
  push("- Первичные ключи — `TEXT` с префиксом: `usr_…`, `cr_…`, `ev_…`, `msg_…`.");
  push(
    "- Время — ISO 8601 в `TEXT` (`2026-11-28T09:00:00.000Z`), поэтому сравнение строк равно сравнению дат."
  );
  push(
    "- Календарные даты без времени (`birth_date`, `date_at`) — `ГГГГ-ММ-ДД`, длина проверяется в SQL."
  );
  push(
    "- Почти все внешние ключи объявлены с `ON DELETE CASCADE`: удаление класса или человека уносит связанные строки."
  );
  push(
    "- Схема меняется только миграциями из `server/migrations.ts`, применённые версии — в `schema_migrations`."
  );
  push("", "## Связи", "", "```mermaid", "erDiagram");

  for (const table of tables) {
    for (const fk of table.foreignKeys) {
      push(`  ${fk.table} ||--o{ ${table.name} : "${fk.from}"`);
    }
  }

  push("```", "", "## Таблицы по доменам", "");

  for (const group of GROUPS) {
    const groupTables = group.tables.filter((name) => byName.has(name));
    if (!groupTables.length) continue;
    push(`### ${group.title}`, "", group.note, "");
    push("| Таблица | Что это | Колонок | Связей |");
    push("| :--- | :--- | ---: | ---: |");
    for (const name of groupTables) {
      const table = byName.get(name)!;
      push(
        `| [\`${name}\`](#${name}) | ${NOTES[name] || "—"} | ${table.columns.length} | ${table.foreignKeys.length} |`
      );
    }
    push("");
  }

  push("## Колонки", "");
  for (const table of tables) {
    push(`### ${table.name}`, "");
    push("| Колонка | Тип | Обязательна | По умолчанию | Ключ |");
    push("| :--- | :--- | :--- | :--- | :--- |");
    for (const column of table.columns) {
      push(
        `| \`${column.name}\` | ${cell(column.type || "—")} | ${column.notnull ? "да" : "—"} | ${cell(
          column.dflt_value
        )} | ${column.pk ? "PK" : "—"} |`
      );
    }
    push("");
    if (table.foreignKeys.length) {
      push(
        "Связи: " +
          table.foreignKeys
            .map((fk) => `\`${fk.from}\` → \`${fk.table}.${fk.to}\` (${fk.on_delete})`)
            .join(", "),
        ""
      );
    }
    const ownIndexes = table.indexes.filter((index) => index.origin === "c");
    if (ownIndexes.length) {
      push(
        "Индексы: " +
          ownIndexes
            .map(
              (index) =>
                `\`${index.name}\` ${index.columns.length ? `(${index.columns.join(", ")})` : (index.expression ?? "")}${index.unique ? " — уникальный" : ""}`
            )
            .join(", "),
        ""
      );
    }
  }

  push("## Применённые миграции", "");
  push("| Версия | Название |");
  push("| ---: | :--- |");
  for (const migration of migrations) {
    push(`| ${migration.version} | ${migration.name} |`);
  }
  push("");
  push(
    "Новая миграция — это новый элемент массива `MIGRATIONS` в `server/migrations.ts`; при старте сервер применяет недостающие версии по порядку и записывает их сюда."
  );
  push("");

  fs.writeFileSync(path.join("docs", "database-schema.md"), lines.join("\n"), "utf8");
  close();
  fs.rmSync(dbPath, { force: true });
  fs.rmSync(`${dbPath}-wal`, { force: true });
  fs.rmSync(`${dbPath}-shm`, { force: true });
  console.log(
    `docs/database-schema.md: ${tables.length} таблиц, ${relationCount} связей, схема v${schemaVersion}`
  );
  // The server app keeps background timers alive; without this the process
  // would sit in the event loop after the file is already written.
  process.exit(0);
}

void main();
