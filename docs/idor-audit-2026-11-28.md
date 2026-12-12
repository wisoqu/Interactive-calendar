# IDOR-аудит: маршруты с параметрами и проверка владения

Дата: 28 ноября 2026. Область: все Express-маршруты с `req.params`, которые читают или меняют
объекты по идентификатору. Цель — исключить доступ к чужим группам, событиям, файлам, сообщениям,
подпискам и личным записям при валидной сессии другого пользователя.

## 1. Метод

1. Собраны все маршруты `router.<method>` с параметрами в пути.
2. Для каждого проверено, что до обработчика выполняется аутентификация и загрузка членства/роли
   (`authenticateUser`, `loadClassroomMember`, `requireClassroomRole`).
3. Для каждого SQL-запроса по `id` проверено, что в `WHERE` есть `user_id`, `classroom_id` или
   membership-подзапрос, а не только идентификатор из URL.
4. Для публичных маршрутов отдельно проверено, что они не раскрывают существование объекта
   (одинаковый `404`) и имеют собственный секрет/лимит.
5. Добавлены проверки чужого `source_id` и чужого `external` item в `tests/verify.ts`.

## 2. Результат по группам маршрутов

| Область | Маршруты | Защита | Вывод |
| :--- | :--- | :--- | :--- |
| Аватары | `GET /api/auth/avatar/:user_id/:version` | `canViewAvatar` + общая группа; иначе `404` | Чужой аватар не выдаётся |
| Ключевые даты | `PATCH/DELETE /api/auth/me/key-dates/:id` | `WHERE id = ? AND user_id = ?` | Чужой id → `404` |
| Группы | `/:classroom_id`, `members`, `bans`, `schedule`, `events`, `chat`, `board`, `files` | `loadClassroomMember` на каждом маршруте + роль там, где нужно | Не-участник получает `403/404`, объект не читается |
| Участники | `/:classroom_id/members/:member_id` | `members.id` + `classroom_id`; роли проверяются | Чужой участник другой группы → `404` |
| События | `/:classroom_id/events/:event_id`, `rsvp` | `events.id` + `classroom_id`; `canViewerSeeEvent` | Подгрупповое событие скрыто от не адресованных |
| Файлы | `/:classroom_id/files/:file_id` | `loadFile(db, classroom.id, file_id)` | Файл другой группы → `404` |
| Расписание-фото | `/:classroom_id/schedule/:schedule_id/image` | `id` + `classroom_id` | Фото другой группы → `404` |
| Доска | `/:classroom_id/board/:item_id`, `links/:link_id` | `loadBoardItem(classroomId, itemId)`; автор/роль для изменений | Чужая карточка не читается и не меняется |
| Личные сообщения | `/:peer_id/messages`, `preferences`, `read` | `canReadConversation` (общая группа); id сообщения в паре | Нет доступа вне общей группы |
| Личный календарь | `/api/my/items/:type/:id`, `/state/:type/:id`, `/events/:id` | `canUserTouchItem` / `WHERE user_id = ?` | Чужой item → `404 ITEM_NOT_FOUND` |
| Подписки ICS | `/api/my/sources/:source_id`, `/sync` | `WHERE id = ? AND user_id = ?` | Чужой source → `404 SOURCE_NOT_FOUND` |
| Публичный ICS | `GET /ics/:token.ics` | 24 случайных байта, `no-store`, лимит 120/мин | Это осознанный bearer-секрет, не IDOR |
| Telegram | `/api/telegram/link` | `WHERE chat_id/user_id`; webhook — секрет | Чужой чат не привязать |

## 3. Что добавлено в тесты

В тесте «ICS subscriptions sync read-only occurrences and never leak the URL»:

* второй аккаунт не видит чужую подписку в `GET /api/my/sources`;
* `PATCH /api/my/sources/:id` чужого источника → `404 SOURCE_NOT_FOUND`;
* `POST /api/my/sources/:id/sync` → `404`;
* `DELETE /api/my/sources/:id` → `404`;
* `PATCH /api/my/state/external/:id` чужого импортированного события → `404 ITEM_NOT_FOUND`.

Существующие тесты уже покрывали чужие группы, события, файлы, расписание, доску, ЛС, аватары и
ключевые даты.

## 4. Остаточный риск

IDOR-проверки — это не «шифрование»: они не защищают от утечки всей базы или бэкапа. Отдельно
остаётся открытым вопрос хранения ICS-токенов и URL подписок в открытом виде (см. `security.md`,
п. 8 остаточных рисков). Это не IDOR, а риск компрометации носителя.
