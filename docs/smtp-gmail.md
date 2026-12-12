# Gmail SMTP: готовый шаблон для `.env`

Gmail принимает SMTP только с **паролем приложения** (App Password), обычный пароль
аккаунта не подходит. Пароль приложения создаётся после включения двухэтапной
аутентификации: <https://myaccount.google.com/apppasswords>.

## Шаблон

Вставьте в `/opt/interactive-calendar/.env` и замените `ВАШ_АДРЕС@gmail.com` и
`16_СИМВОЛОВ_ПАРОЛЯ`:

```env
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=ВАШ_АДРЕС@gmail.com
SMTP_PASS=16_СИМВОЛОВ_ПАРОЛЯ
SMTP_FROM="Школьный календарь <ВАШ_АДРЕС@gmail.com>"
```

Правила:

* `SMTP_USER` — **полный** адрес Gmail, не логин без `@gmail.com`.
* `SMTP_PASS` — 16 символов пароля приложения. Если Google показывает их
  группами (`abcd efgh ijkl mnop`), пробелы можно убрать.
* `SMTP_FROM` — тот же адрес, что `SMTP_USER`. Gmail не даст отправить письмо
  от чужого адреса без заранее настроенного и подтверждённого alias
  «Send mail as». Если нужен `no-reply@gym42.ru`, сначала добавьте его в Gmail
  как alias и подтвердите.
* Кавычки вокруг `SMTP_FROM` нужны: в значении есть пробел.
* Не присылайте пароль приложения в чат и не коммитьте `.env` в Git.

## Какой порт

| Порт | Шифрование | Настройки |
| :--- | :--- | :--- |
| **465** | Неявный TLS (SSL) с первого байта | `SMTP_PORT=465`, `SMTP_SECURE=true` |
| **587** | STARTTLS: соединение начинается открытым и повышается | `SMTP_PORT=587`, `SMTP_SECURE=false` |

Оба варианта официально поддерживаются Gmail. Для этого приложения проще **465**:
меньше шансов, что провайдер VPS или промежуточный firewall блокирует STARTTLS.
Если 465 не открывается (`ETIMEDOUT`), переключитесь на 587 с `SMTP_SECURE=false`.

Порт `25` не используйте: он почти всегда закрыт у VPS-провайдеров.

## Пересборка образа для SMTP не нужна

Настройки читаются из переменных окружения при старте процесса
(`server/mailer.ts:26-47`), а не вшиваются в образ. Поэтому достаточно пересоздать
контейнер — это 2–3 секунды:

```bash
cd /opt/interactive-calendar
sudo nano .env
sudo chmod 600 .env
sudo docker compose up -d --force-recreate     # без --build
```

Три правила, чтобы не наступить на грабли:

* **Не добавляйте вторые строки `SMTP_*`.** `install.sh` уже записал в `.env` пустые
  `SMTP_HOST=`, `SMTP_PORT=587`, `SMTP_USER=`, `SMTP_PASS=`, `SMTP_FROM=…`,
  `SMTP_SECURE=false` — правьте их на месте. Дубли ключей читаются в порядке строк,
  и легко получить «настроил, а не работает».
* **`--force-recreate` обязателен.** `docker compose up -d` без него может не заметить
  изменения в `.env` и оставить контейнер со старым окружением.
* **Пароль приложения — 16 символов без пробелов.** Google показывает его группами
  (`abcd efgh ijkl mnop`); пробелы нужно убрать, кавычки вокруг пароля не ставить.

Проверить, что контейнер реально получил значения (пароль при этом не печатается):

```bash
sudo docker compose exec -T app printenv | grep -E '^SMTP_(HOST|PORT|USER|FROM|SECURE)='
```

Что `SMTP_PASS` верный, этими командами не проверить — для этого нужен `verify()`
из раздела ниже.

Порядок на сервере: SMTP настраивается **отдельно от обновлений** и не требует ни
`update.sh`, ни `docker compose up --build`. Если впереди обновление кода, сначала
можно спокойно сделать SMTP (3 минуты), а долгую пересборку планировать отдельно.

## Применить и проверить

```bash
cd /opt/interactive-calendar
sudo nano .env
sudo chmod 600 .env
sudo docker compose up -d --force-recreate

# 1. Приложение увидело все три обязательные переменные
curl -s http://127.0.0.1/api/auth/config
# ожидаем "smtp_configured":true

# 2. Проверка реального TLS-соединения и входа в Gmail
sudo docker compose exec -T app node -e 'const n=require("nodemailer");const t=n.createTransport({host:process.env.SMTP_HOST,port:+process.env.SMTP_PORT,secure:process.env.SMTP_SECURE==="true"||+process.env.SMTP_PORT===465,auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}});t.verify().then(()=>{console.log("SMTP OK");process.exit(0)}).catch(e=>{console.error("SMTP FAIL",e.code,e.message);process.exit(1)})'
# ожидаем "SMTP OK"
```

Затем запросите сброс пароля на email, **привязанный к аккаунту**. Если письма нет,
смотрите:

```bash
sudo docker compose logs --tail=300 app | grep -iE 'smtp|otp|error'
```

## Частые ошибки Gmail

| Ошибка | Причина | Что делать |
| :--- | :--- | :--- |
| `EAUTH` / `535-5.7.8` | Неверный или отозванный пароль приложения | Создать новый App Password |
| `534-5.7.9` | Использован обычный пароль вместо пароля приложения | Включить 2FA и создать App Password |
| `ETIMEDOUT` | Порт 465/587 закрыт у VPS | Проверить firewall, попробовать другой порт |
| `EENVELOPE` / `550` | `SMTP_FROM` не совпадает с `SMTP_USER` или нет alias | Поставить адрес Gmail в оба поля |
| `530-5.7.0` | Порт 587 без STARTTLS | Оставить `SMTP_SECURE=false` или перейти на 465 |
| Письмо в спаме | Gmail/получатель фильтрует | Проверить «Спам», SPF/DKIM домена при отправке от своего домена |

## Ограничения

* Обычный Gmail: около 500 писем в сутки, Google Workspace — около 2 000.
* Пароль приложения перестаёт работать после смены пароля Google или отзыва
  пароля в настройках безопасности.
* Для школьного домена `gym42.ru` отправка от `no-reply@gym42.ru` через Gmail
  потребует alias и настройки SPF/DKIM домена; проще начать с адреса Gmail.
