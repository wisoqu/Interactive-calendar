# Почему сборка Docker идёт долго и где именно она стоит

Документ про один конкретный симптом:

```
=> [builder 3/7] RUN apk add --no-cache python3 make gcc g++
=> => # ( 5/28) Installing libgcc-static (15.2.0-r9)
=> => # ( 8/28) Installing binutils (2.45.1-r1)
```

Сборка не «висит», а очень медленно скачивает пакеты. Ниже — почему это не
ваш код, что происходит на каждом шаге и три способа ускорить.

## 1. Где именно останавливается сборка

Шаг `builder 3/7` находится в `Dockerfile`:

| Строка | Что делает | Что качает |
| :--- | :--- | :--- |
| `Dockerfile:42` | `apk add --no-cache python3 make` | мелкие пакеты, секунды |
| `Dockerfile:43` | `apk add --no-cache gcc` | `gcc`, `binutils`, `musl-dev`, `libgcc-static` и зависимости |
| `Dockerfile:44` | `apk add --no-cache g++` | `libstdc++-dev`, `g++`, `zstd-libs` |
| `Dockerfile:49-54` | `npm ci` | компиляция `better-sqlite3` под musl |
| `Dockerfile:57-58` | `COPY . .` и `npm run build && npm prune --omit=dev` | сборка фронтенда и сервера |

Важные следствия:

* На шагах 42–44 **не выполняется ни одна строка кода приложения** и даже не
  копируется исходный код (`COPY . .` идёт позже, строка 57). Ошибка в коде
  проекта на этот шаг влиять не может.
* Пакеты качаются с `dl-cdn.alpinelinux.org` — это сеть CDN, а не ваш сервер и
  не репозиторий проекта.
* Полный набор — около 28 пакетов, ~40–60 МБ по сети и ~190 МБ после
  распаковки. При скорости 5–10 КБ/с это десятки минут, при 2 МБ/с — секунды.
* `( 8/28) Installing ...` — это счётчик уже **установленных** пакетов. Он
  растёт медленно, если канал узкий: `apk` качает по одному соединению.

## 2. Главное правило: не прерывайте сборку

BuildKit сохраняет в кэш **только полностью завершённый** слой `RUN`. Если
нажать `Ctrl+C` на шаге `apk add`, весь скачанный прогресс теряется, и
следующий запуск начнёт этот слой с нуля.

Поэтому:

* дождитесь конца текущей сборки, даже если это 20–30 минут; после успеха
  слой попадёт в кэш и больше никогда не будет качаться;
* **не запускайте** `docker builder prune`, `docker system prune -a`,
  `docker image prune -a` — они уничтожат кэш и вернут вас к нулю;
* не запускайте второй `update.sh` параллельно с первым.

## 3. Способ A (основной): зеркало Alpine через `.env`

Зеркало меняет только хост загрузки пакетов. Ветка (`v3.22`, `v3.23`, ...)
остаётся той, что использует базовый образ `node:24-alpine`, поэтому подписи
пакетов проверяются как обычно.

В репозитории это уже поддержано:

* `Dockerfile:16`, `Dockerfile:21` — аргумент сборки `ALPINE_MIRROR`;
* `Dockerfile:26-34` — замена префикса `scheme://host/alpine` в `/etc/apk/repositories`;
* `docker-compose.yml:6-12` — аргумент передаётся из `.env`.

### Шаг 1. Узнать, какое зеркало быстрее именно с вашего сервера

Быстрая проверка без установки чего-либо (30 секунд):

```bash
cd /opt/interactive-calendar
for m in https://dl-cdn.alpinelinux.org/alpine https://mirror.yandex.ru/mirrors/alpine https://mirror.leaseweb.com/alpine; do
  echo -n "$m -> "
  curl -s -o /dev/null -m 20 -w 'HTTP %{http_code}, %{time_total}s, %{speed_download} B/s\n' \
    "$m/latest-stable/main/x86_64/APKINDEX.tar.gz"
done
```

Читать так: `HTTP 200` — зеркало работает; `speed_download` — байт в секунду.
Чем больше, тем лучше. Официальный CDN (~5–20 КБ/с) и Яндекс (обычно
сотни КБ/с–МБ/с) различаются на порядки.

После `git pull` доступен и подробный вариант с рекомендацией:

```bash
bash scripts/alpine-mirror-speed.sh
```

Скрипт сам определит ветку Alpine из образа `node:24-alpine`, замерит 5 зеркал
и напечатает готовую строку для `.env`.

### Шаг 2. Прописать зеркало в `.env`

```bash
sudo nano /opt/interactive-calendar/.env
```

Добавьте одну строку (без кавычек и пробелов вокруг `=`):

```
ALPINE_MIRROR=https://mirror.yandex.ru/mirrors/alpine
```

Годится и короткая форма без `/alpine` — `ALPINE_MIRROR=https://mirror.yandex.ru`;
`/alpine` допишется автоматически. Trailing slash тоже не мешает.

Сохранить: `Ctrl+O`, `Enter`, `Ctrl+X`. Затем:

```bash
sudo chmod 600 /opt/interactive-calendar/.env
```

### Шаг 3. Пересобрать

```bash
cd /opt/interactive-calendar
sudo bash update.sh
```

`update.sh` сам делает `docker compose up -d --build`; `docker compose` читает
`.env` из каталога проекта, поэтому аргумент `ALPINE_MIRROR` попадёт в сборку
без дополнительных флагов.

Проверить, что подставилось, можно так:

```bash
cd /opt/interactive-calendar
sudo docker compose config | grep -A3 'args:'
```

В логе сборки появится строка `Alpine repositories in use:` и адрес зеркала —
это значит, что замена сработала.

Строка `#ALPINE_MIRROR=...` в `.env.example` — тот же ключ, описанный для новых
установок. Пустое значение = официальный CDN, поведение по умолчанию не меняется.

### Шаг 0. Сначала проверьте, а нужно ли зеркало вообще

Зеркало помогает не всегда: если CDN отдаёт файл за доли секунды, менять нечего.
Сравните два замера одного и того же файла:

```bash
curl -4 -o /dev/null -sS -m 20 -w 'yandex:   %{http_code} %{time_total}s %{speed_download} B/s\n' \
  https://mirror.yandex.ru/mirrors/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz
curl -4 -o /dev/null -sS -m 20 -w 'official: %{http_code} %{time_total}s %{speed_download} B/s\n' \
  https://dl-cdn.alpinelinux.org/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz
```

Про путь: у Яндекса alpine лежит в **`/mirrors/alpine`**, запрос на `/alpine`
вернёт `404` — это не «зеркало не работает», это неверный адрес.

Как читать результат:

| Замер | Вывод | Что делать |
| :--- | :--- | :--- |
| оба `200`, скорости близки | сеть и CDN в порядке | **ничего не менять**, дождаться сборки |
| зеркало в разы быстрее CDN | CDN медленный на этом канале | включить `ALPINE_MIRROR` |
| оба по 5–20 КБ/с | узкий канал | зеркало + терпение |
| с хоста быстро, в контейнере медленно | сеть Docker | раздел 4 (MTU) |

Реальный замер на боевом сервере (2026-11-28, RU VPS):

```
yandex:   200 0.630560s 854600 B/s
official: 200 0.615564s 875419 B/s
```

Разницы нет — зеркало на этом сервере ничего не ускоряет. Тот же сервер:
`eth0`, `docker0`, `br-*` и `veth*` имеют MTU `1500`, а контейнер в bridge-сети
скачивает тот же файл за `0.71 s` против `0.61 s` на хосте — сеть Docker
исправна, MTU-гипотеза закрыта.

### Почему тогда «сборка ползёт» и счётчик трафика показывает ~100 КБ/с

Пока `apk` распаковывает пакет на диск (`Installing gcc` — это ~190 МБ файлов),
сеть не используется вообще. Средняя скорость по `/proc/net/dev` за 30 секунд
получается ~100 КБ/с, хотя в моменты скачивания канал отдаёт 800+ КБ/с.

Проверить, что сборка именно качает, а не стоит:

```bash
RX1=$(grep -E '^\s*(eth0|ens[0-9]+|enp[0-9]+s[0-9]+)' /proc/net/dev | awk '{print $2}' | head -1)
sleep 30
RX2=$(grep -E '^\s*(eth0|ens[0-9]+|enp[0-9]+s[0-9]+)' /proc/net/dev | awk '{print $2}' | head -1)
echo "принято за 30 с: $(( (RX2-RX1)/1024 )) КБ"
```

Мегабайты — качает (просто пакеты крупные). Ноль–десятки килобайт дольше
5 минут — тогда раздел 3 (зеркало) или раздел 5 (`--network=host`).

## 4. Способ B: проверить MTU сети Docker

Классический симптом: на хосте `curl` отдаёт файл за доли секунды, а в
контейнере тот же файл качается минутами и «зависает» на крупных пакетах.
Причина — несовпадение MTU у docker-бриджа и провайдера: пакеты дробятся,
часть теряется, TCP уходит в бесконечные повторы.

Проверка (сравните два числа):

```bash
# на хосте
time curl -s -o /dev/null https://dl-cdn.alpinelinux.org/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz

# в контейнере, та же сеть, тот же файл
sudo docker run --rm node:24-alpine sh -c \
  'time wget -q -O /dev/null https://dl-cdn.alpinelinux.org/alpine/latest-stable/main/x86_64/APKINDEX.tar.gz'
```

Сначала посмотрите MTU интерфейсов — `eth0` (хост) и `docker0` должны совпадать:

```bash
for i in /sys/class/net/*; do printf '%-12s mtu=%s\n' "$(basename "$i")" "$(cat "$i"/mtu)"; done
```

Если `eth0 mtu=1500` и `docker0 mtu=1500` — расхождения нет, MTU-версия закрыта,
дальше не читайте. Если в контейнере в 5–10 раз медленнее при одинаковом MTU —
тоже не MTU: смотрите раздел 3 (зеркало) и раздел 5.

Если MTU различается (`eth0 mtu=1450`, `docker0 mtu=1500`) — лечение:

```bash
sudo cat /etc/docker/daemon.json 2>/dev/null   # посмотреть, что уже там есть
sudo nano /etc/docker/daemon.json
```

Приведите файл к виду (если внутри уже есть другие ключи — **добавьте** `mtu`,
не удаляйте их; запятые обязательны):

```json
{
  "mtu": 1400
}
```

```bash
sudo systemctl restart docker
cd /opt/interactive-calendar
sudo docker compose up -d --no-build     # сайт поднимается на старом образе
sudo bash update.sh                      # теперь пересборка
```

`1400` — безопасное значение для PPPoE/VPN/туннелей. Если после этого ничего
не изменилось, верните файл как был и используйте способ A.

## 5. Способ C: разовая сборка через сеть хоста

Не меняет систему, но и не лечит причину — помогает, когда мешает именно
docker-бридж:

```bash
cd /opt/interactive-calendar
sudo docker build --network=host -t interactive-calendar-app .
sudo docker compose up -d --no-build
```

Учтите: `--network=host` не помогает, если узкое место — сам CDN
(`dl-cdn.alpinelinux.org`). В этом случае работает только зеркало (способ A).

## 6. Сколько должна занимать нормальная сборка

| Шаг | Холодная сборка (нормальная сеть) | Что качается |
| :--- | :--- | :--- |
| `apk add` toolchain | 20–60 с | ~40–60 МБ |
| `npm ci` (better-sqlite3) | 60–180 с | ~50 МБ npm + компиляция C++ |
| `npm run build` | 20–40 с | ничего |
| runner-слой | 5–10 с | `su-exec` |

Повторная сборка после первого успеха идёт 10–30 секунд: все слои в кэше.

### Реальный замер медленной сети (боевой сервер, 2026-11-28)

Полная cold-сборка заняла **1610 с ≈ 27 минут**, и распределение такое:

| Шаг | Время | Доля |
| :--- | :--- | :--- |
| `[builder 3/7] apk add --no-cache python3 make g++` | **1463.3 s** | 91% |
| `[builder 5/7] npm ci` | 52.8 s | 3% |
| `[builder 7/7] npm run build` | 68.3 s | 4% |
| COPY, runner-слои, экспорт образа | ~25 s | 2% |

Вывод, который стоит запомнить: **сборка приложения занимает ~2 минуты, остальное —
скачивание компилятора**. Никакой код проекта на эти 24 минуты не влияет.

### Любая правка `Dockerfile` сбрасывает этот кэш

BuildKit кэширует `RUN` по паре «команда + состояние родительского слоя». Поэтому
когда в `Dockerfile` появляется новый `RUN` перед `apk add` (например, включение
`ALPINE_MIRROR`), закэшированный слой с компилятором **становится недействительным**,
и следующая сборка снова качает тулчейн. Это нормальное поведение, а не регрессия.

Практический вывод: планируйте первую сборку после обновления `Dockerfile`
осознанно — запускайте её в `tmux`/`screen` с логом, чтобы обрыв SSH не убил
клиент сборки:

```bash
tmux new -s build          # или: screen -S build
cd /opt/interactive-calendar
sudo bash update.sh 2>&1 | tee /tmp/calendar-build.log
# выйти из tmux, не убивая сборку: Ctrl+B, затем D
```

После успешной сборки новые `update.sh` без изменений в `Dockerfile` идут 20–40 с.

## 7. Пока разбираетесь — сайт должен работать

Сборка не трогает базу и `.env`, а старый образ остаётся на месте. Поднять
работающую версию без пересборки:

```bash
cd /opt/interactive-calendar
sudo docker compose up -d --no-build
curl -s http://127.0.0.1/api/health/db
```

Ожидаемый ответ: `"status":"healthy"` и `"schema_version":18`.

## 8. Как убедиться, что дело не в коде проекта

```bash
cd /opt/interactive-calendar
git log --oneline -5
git diff --stat 270ef5d..HEAD -- Dockerfile docker-compose.yml package.json package-lock.json
```

Если `Dockerfile`, `docker-compose.yml` и `package*.json` в диффе отсутствуют,
то состав зависимостей и шаги сборки не менялись — значит, изменилась только
сеть. Дополнительно код проверяется локально без Docker:

```bash
npm ci --ignore-scripts
npm run check     # lint + 79 API + 32 DOM + 135 installer + build
```
