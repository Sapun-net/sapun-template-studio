# SAPUN Site Studio

Локальная студия для поиска, визуальной проверки, утверждения и передачи в разработку **бесплатных** шаблонов клиентских сайтов SAPUN.

Это не каталог ссылок и не генератор макетов. Студия выполняет реальный поиск в открытых источниках, снимает настоящие браузерные экраны 1440/390 px, фиксирует выбранный шаблон и конкретную версию исходника, создаёт `TEMPLATE-LOCK.md`, рабочую папку проекта, handoff интегратору, базовую визуальную сверку, **запускает локальный сайт одной кнопкой** и даёт владельцу управляемый AI-процесс разработки с постоянной памятью в Git проекта.

![Проекты](docs/screenshots/01-projects.png)

## Что уже работает

- **Project Brief** — свободный текст на русском/английском превращается в структурированные требования: тип сайта, бизнес, аудитория, страницы, функции, языки, стиль, ограничения.
- **Template Discovery Engine** — параллельный поиск через независимые адаптеры:
  - GitHub API (открытый код, лицензии, commit, дерево файлов, страницы, demo);
  - TemplateMo (бесплатные HTML/CSS-шаблоны с живыми демо);
  - HTML5 UP (CC BY 3.0; для лендингов/портфолио, не e-commerce);
  - курируемый список проверенных free storefront-стартеров (метаданные, лицензия, commit и demo всё равно проверяются через GitHub API).
- **Реальные скриншоты** — Chrome через `playwright-core`, desktop 1440 и mobile 390, автоматическое обнаружение внутренних страниц (каталог/товар). Для React/Vite/Next можно указать проверенный local preview (`http://127.0.0.1:<port>`) и карту страниц; студия снимает их тем же браузером. Недоступная страница показывается как ошибка, а не подменяется AI-макетом.
- **Витрина по готовности** — «Смотреть дизайны» содержит только кандидатов с реальными снимками главной 1440 и 390; «Остальные найденные» хранит технические варианты с честным статусом «нужна локальная сборка» или «демо недоступно». Ничего не удаляется из базы.
- **Проверка демо** — адрес проверяется до сохранения как работающий: GitHub/соцсети, парковочные домены, пустые страницы и preview-обёртки не считаются демо. Действия разделены: «Смотреть дизайн», «Открыть сайт», «Исходный код», «Подготовить просмотр».
- **Галерея и сравнение** — компактные обзорные карточки, синхронные страницы/ширина, полноэкранный просмотрщик с режимами «по ширине» и «100%», вертикальной прокруткой и переходом к следующему шаблону без закрытия. Сравнение 2–3 вариантов на реальных страницах.
- **Утверждение** — на каждой карточке витрины и в полноэкранном просмотрщике есть ручная кнопка «Выбрать этот шаблон». Она открывает подтверждение с названием, реальным снимком, ссылкой на оригинал и кнопками «Подтвердить выбор» / «Отмена». Только после подтверждения вызывается существующий approve: фиксируются шаблон, лицензия, commit GitHub или `sha256` архива, эталонные снимки и создаётся `TEMPLATE-LOCK.md`. Автоматического утверждения нет; без реальных desktop+mobile снимков кнопка недоступна.
- **Template Lock** — контракт защищённой композиции: шапка, hero, секции, типографика, сетки, карточки, футер, mobile, запреты и журнал отклонений.
- **Project Builder / Handoff** — скачивает закреплённую версию, проверяет `sha256`, безопасно распаковывает архив, сохраняет лицензии, создаёт `site/`, `TEMPLATE-LOCK.md`, `HANDOFF.md`, `client-data.example.json`, `PROJECT.json`, эталоны и скрипт запуска.
- **Локальный запуск одной кнопкой** — вкладка «Проект» определяет стек (`Next.js`, `Vite`, статический HTML) и показывает кнопку **«Запустить проект»**. Студия сама устанавливает зависимости в изолированную папку проекта, поднимает сервер на свободном локальном порту и ждёт реальный HTTP 200. При первом запуске владелец однократно подтверждает установку сторонних зависимостей; после запуска доступны «Открыть сайт», «Остановить», «Перезапустить», статус и журнал с понятной ошибкой. Запись runtime и порт сохраняются в SQLite; после перезапуска студии состояние сверяется с реальным процессом, а остановленный сайт можно снова поднять той же кнопкой.
- **Visual Fidelity Review** — реальные браузерные снимки reference vs implemented на 1440/390, структурные метрики + пиксельный tile diff, статусы `MATCH / DEVIATION / BLOCKED`.
- **AI Agent Control + память проекта** — вкладки «Задачи», «Память» и «AI-разработчик»: реальные локальные исполнители (Hermes + DeepSeek приоритетно; Codex/Claude показываются честно как не подключённые), реальный каталог моделей и поддерживаемые уровни усилия, plan-first, ручное утверждение, отдельный Git worktree, журнал, changed files, preview ветки и запись памяти в `docs/project-memory/` Git-репозитория проекта.
- **Локальное хранение** — SQLite, проекты и решения переживают перезапуск приложения.

![Галерея шаблонов](docs/screenshots/02-templates.png)
![Витрина просматриваемых дизайнов KTM](docs/pilot/catalog-01-main.png)
![Источники реального поиска](docs/screenshots/09-search-sources.png)
![Карточка шаблона](docs/screenshots/03-detail.png)
![Сравнение](docs/screenshots/04-compare.png)
![Подтверждение выбора](docs/pilot/selection-01-confirm.png)
![Выбран и утверждён](docs/pilot/selection-02-approved.png)
![Утверждение дизайна](docs/screenshots/10-approve.png)
![Template Lock](docs/screenshots/05-lock.png)
![Проект и handoff](docs/screenshots/06-build.png)
![Локальный сайт запущен](docs/pilot/runtime-03-studio-running.png)
![Главная KTM на локальном runtime](docs/pilot/runtime-04-home-1440.png)
![Каталог KTM на локальном runtime](docs/pilot/runtime-05-catalogue-1440.png)
![Корзина KTM на локальном runtime](docs/pilot/runtime-07-cart.png)
![Мобильная версия KTM 390](docs/pilot/runtime-08-home-390.png)
![Fidelity Review](docs/screenshots/07-review.png)
![Mobile 390](docs/screenshots/08-mobile-templates.png)
![AI-разработчик: реальный исполнитель, модели и усилие](docs/pilot/agent/agent-03-runner-model-effort.png)
![AI-разработчик: план ожидает утверждения](docs/pilot/agent/agent-04-plan-approval.png)
![AI-разработчик: отчёт и changed files](docs/pilot/agent/agent-06-execution-review.png)
![Память проекта в Git после отдельного применения](docs/pilot/agent/agent-09-memory-after-apply.png)

## Запуск

Требования: macOS, Node.js >= 22.5 (проверено на Node 26), установленный Google Chrome для снимков. Платные сервисы не нужны.

```bash
npm install
npm start
# http://127.0.0.1:4123
```

Порт можно изменить: `PORT=4200 npm start`.

```bash
npm test                 # unit: brief, license, DB, lock, preview, archive, runtime adapters/static, memory/worktree
npm run test:agent       # только память проекта, capability validation и worktree/preview
npm run test:integration # реальный поиск TemplateMo + живое демо
npm run viewer:acceptance # браузерная приёмка сравнения и полноэкранного просмотра
npm run catalog:acceptance # витрина, действия карточек и кандидат без демо
npm run approval:acceptance # изолированная копия БД: подтверждение, approve и Template Lock
npm run runtime:acceptance # запуск кнопкой, сайт, каталог, корзина, mobile, stop/restart (нужен запущенный сервер)
npm run agent:acceptance  # реальный Hermes+DeepSeek: задача → план → утверждение → worktree → review → память (нужен сервер и тестовый проект)
npm run e2e              # полный браузерный сценарий (нужен запущенный сервер)
```

## Как устроено

```text
public/                 Vanilla JS UI, без сборки
src/server.js           HTTP API + job runner + media/site routes
src/brief.js            разбор брифа и score кандидатов
src/search/             оркестратор + адаптеры источников
src/screenshots.js      реальные снимки и discovery страниц
src/preview.js          проверка демо, readiness и понятные статусы
src/static-preview.js   безопасная статическая раздача
src/runtime.js          локальный runtime: стек, consent, install, порт, процесс, health, stop/restart
src/worktree-preview.js отдельный preview AI-ветки без записи в source/runtime
src/project-memory.js   память проекта в Git: чтение, инициализация, контекст, changelog/handoff
src/agent-runner.js     discovery Hermes/Codex/Claude, реальные модели/effort, plan и execution
src/worktree.js         Git worktree для задачи, status, diff и commit
src/builder.js          закреплённый источник → рабочая папка
src/lock.js             TEMPLATE-LOCK
src/fidelity.js         структурная и пиксельная сверка
src/db.js               SQLite (node:sqlite), WAL
data/                   БД, снимки, архивы, workspace (gitignored)
```

Каждый адаптер реализует:

```js
{ id, label, description, search(brief, { log }) -> { candidates, errors, meta } }
```

Новый источник не требует переписывания ядра.

## Ключевые правила

- Покупать шаблоны, подписки, API, шрифты и изображения **запрещено**.
- Наличие Pro-версии не дисквалифицирует бесплатный шаблон; недостающие функции реализуем сами.
- Разделяются «нет функции» и «нет дизайна»: отсутствие корзины — инженерная задача, а не дефект визуальной основы.
- Нельзя выдавать сгенерированное изображение за оригинальный шаблон.
- Интегратор не меняет утверждённую композицию без нового визуального утверждения.
- Данные и снимки хранятся локально; сторонний код не получает доступ к секретам SAPUN.

## Запуск проекта одной кнопкой

1. Откройте проект KTM → вкладка **«Проект»**.
2. Нажмите **«Запустить проект»**. При первом запуске появится однократное подтверждение установки зависимостей и запуска dev-сервера; после подтверждения студия всё делает сама.
3. Дождитесь статуса **«Работает»** и нажмите **«Открыть сайт»**. URL вида `http://127.0.0.1:4400/` открывается в новой вкладке; рядом доступны **«Остановить»** и **«Перезапустить»**.
4. Если запуск не удался, панель показывает человекочитаемую ошибку, журнал установки/сервера и кнопку повторного запуска. Неподдерживаемый стек честно помечается «Нужна интеграция», а не выдаётся за работающий сайт.

Runtime не использует shell-строки из UI: команда и аргументы фиксированы адаптером, рабочая папка ограничена workspace проекта, порт выбирается из локального диапазона `4400–4899`, а готовность проверяется реальным HTTP-запросом. Сторонний шаблон не получает токены SAPUN; после запуска его код работает в обычном пользовательском процессе macOS — это не системная песочница. Авторизация на установку и запуск хранится в SQLite для конкретной сборки; повторный запуск и перезапуск выполняются без терминала.

Поддерживаемые адаптеры:

| Стек | Определение | Запуск |
| --- | --- | --- |
| Next.js | `next` в `dependencies`/`devDependencies` | `node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p <port>` |
| Vite / React | `vite` в зависимостях или `dev`-скрипте | `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port <port>` |
| Static HTML | `index.html` без поддерживаемого `package.json` | `python3 -m http.server` |
| Другое | нет поддерживаемого адаптера | статус `UNSUPPORTED`, без запуска |

API runtime (все ответы JSON):

```text
GET  /api/projects/:projectId/runtime?buildId=:buildId
POST /api/projects/:projectId/runtime/authorize  {buildId}
POST /api/projects/:projectId/runtime/start      {buildId, authorized}
POST /api/projects/:projectId/runtime/stop       {buildId}
POST /api/projects/:projectId/runtime/restart    {buildId}
GET  /api/jobs/:jobId
```

`start`/`restart` возвращают `jobId`; прогресс установки и сервера идёт через job log, а актуальное состояние — через `GET /runtime`. `authorize` не запускает процесс, только фиксирует однократное согласие; UI передаёт `authorized:true` после подтверждения в модалке.

## AI-разработчик и память проекта

Откройте проект → **«Память»** → привяжите корень Git-репозитория клиентского сайта (абсолютный путь). Затем нажмите **«Создать память проекта»**: студия создаст `AGENTS.md` и `docs/project-memory/{PROJECT,CURRENT_STATE,DECISIONS,CHANGELOG,RELEASES,KNOWN_ISSUES,HANDOFF}.md` и зафиксирует их в Git. Существующие документы не перезаписываются.

Во вкладке **«Задачи»** создаётся задача обычным языком. Во вкладке **«AI-разработчик»**:

1. Discovery читает установленный Hermes (`hermes --version`), его конфигурацию, наличие ключа DeepSeek и реальный `/models`. Codex CLI и Claude Code определяются как установленные, но без реализованного адаптера показываются **«Не подключён / адаптер не реализован»**.
2. Модели и `effort` приходят из ответа DeepSeek, а не из захардкоженного списка. Если у модели нет `supported_levels`, UI показывает **«Не поддерживается»**.
3. **«Подготовить план»** — единственный AI-вызов до утверждения. План сохраняется в задаче. Открытие страницы не вызывает модель.
4. Владелец отдельно нажимает **«Утвердить план»**, затем **«Запустить разработку»**. Изменения выполняются в новом Git worktree/ветке; исходная рабочая копия и её runtime не меняются.
5. После выполнения студия показывает журнал, commit, changed files и **«Запустить проект с AI-изменениями»** на вкладке «Проект» или в run (отдельный preview на `127.0.0.1:4900–4999`). Это тот же проект, но отдельная ветка, поэтому source runtime не затрагивается.
6. **«Одобрить работу»** переводит задачу в `ACCEPTED`: код остаётся в отдельном worktree, source и его память не меняются, никаких заявлений о внедрении нет.
7. **«Применить в исходный проект»** — отдельное действие владельца: выбранные изменённые файлы переносятся из reviewed commit в source, создаётся integration-коммит, затем память source фиксирует `COMPLETED` и applied SHA. Push, merge, deploy и публикация не выполняются.
8. Релиз фиксируется отдельно при подтверждённых SHA и URL во вкладке **«Релизы»**; только это действие переводит связанную задачу в `RELEASED`. Например, preview URL или кнопка публикации сами по себе не считаются релизом.

Во вкладке **«Память»** для каждого привязанного проекта задаются его собственные разрешения: `allow_other_repos`, `allow_production`, `allow_deploy` по умолчанию выключены. Контекст агента получает имя проекта, путь привязанного репозитория и эти флаги; глобального запрета конкретного клиента (KTM) в общем контексте нет. Интеграция в source всегда остаётся отдельным owner-действием и не выдаётся агенту как разрешение.

API:

```text
GET  /api/projects/:id/repo              POST /api/projects/:id/repo {repoPath}
GET  /api/projects/:id/memory            POST /api/projects/:id/memory/init
GET  /api/projects/:id/permissions       PATCH /api/projects/:id/permissions
GET  /api/projects/:id/tasks             POST /api/projects/:id/tasks
PATCH /api/projects/:id/tasks/:taskId    POST /api/projects/:id/tasks/:taskId/apply
GET  /api/projects/:id/agent             POST /api/projects/:id/agent/discover
POST /api/projects/:id/agent/plan        POST /api/projects/:id/agent/execute
POST /api/projects/:id/agent/stop        POST /api/projects/:id/agent/preview
POST /api/projects/:id/agent/preview/stop
GET  /api/projects/:id/releases          POST /api/projects/:id/releases
```

Ограничения этого этапа честно видны в интерфейсе:

- Hermes — единственный исполнитель с реализованным запуском. Codex CLI и Claude Code установлены, но их адаптеры не выдаются за рабочие.
- Для DeepSeek фактическое применение `effort` не подтверждается провайдером в ответе; в истории показывается **«передано, не подтверждено»**, а `effective model` — только если Hermes вернул model event.
- **PLAN ONLY** выполняется в отдельном detached worktree; исходный репозиторий проверяется до и после, а при любом изменении план отклоняется. Выполнение идёт в другом worktree; source не меняется до отдельного apply.
- AI-worktree не является системной песочницей macOS: процесс получает права пользователя. Секреты в него не передаются через env, но запускать следует только доверенный локальный агент.
- Агент может изменить `TEMPLATE-LOCK.md`; такая попытка блокируется до отдельного решения владельца. Автоматического дизайнерского «улучшения» нет.
- Preview AI-ветки — локальный, без публикации. Merge/deploy выполняются только отдельным действием владельца (в этой версии интерфейса их нет).
- KTM в рамках этой задачи не изменялся: тестовая приёмка выполнена на отдельном репозитории. Для KTM нужно отдельно связать его Git-репозиторий и утвердить первый план.

## Проверено на реальном прогоне

Тестовый проект: **Batumi Home — приёмка** (не KTM, production не затрагивался).

| Проверка | Результат |
| --- | --- |
| Реальный поиск | 16 уникальных кандидатов; GitHub + TemplateMo + HTML5 UP (skipped для e-commerce) |
| Снимки | Hexashop: home/catalogue/product × 1440/390; Zay Shop: home/catalogue × 1440/390 |
| Утверждение | Hexashop, TemplateMo Free License, `sha256:17b7d176…59c66` |
| Build | `data/workspaces/batumi-home-…/` с `site/`, `HANDOFF.md`, `TEMPLATE-LOCK.md`, лицензиями и 6 эталонами |
| Runtime | KTM/Commerceplate: запуск кнопкой, HTTP 200, каталог/товар/корзина, 390 px, stop/restart — PASS |
| AI memory / worktree | отдельный тестовый репозиторий: init памяти, Hermes `deepseek-flash` / `high`, plan-only snapshot → ручное утверждение → worktree → review → accept без source → отдельный apply в source → memory; повторное открытие сохраняет историю — PASS |
| AI preview | статический worktree отвечает на `127.0.0.1:4900`, новый текст найден в HTML; source/runtime не изменялись — PASS |
| Fidelity | `MATCH`: desktop pixel diff 4.2%, mobile 16.7% (клиентский текст отличается) |
| Перезапуск | проект, выбор, lock, build и review сохраняются в SQLite |

Подробный отчёт и точные SHA: [`docs/pilot/agent/README.md`](docs/pilot/agent/README.md).

Точные локальные пути и логи зависят от запуска; `data/` не коммитится.

Сгенерированные примеры (из тестового проекта, не KTM):

- [`docs/examples/TEMPLATE-LOCK.md`](docs/examples/TEMPLATE-LOCK.md)
- [`docs/examples/HANDOFF.md`](docs/examples/HANDOFF.md)
- [`docs/examples/LICENSE-NOTICE.md`](docs/examples/LICENSE-NOTICE.md)

## Пилот KTM Group

Первый практический подбор выполнен в проекте `prj_fef7eec2676abc7a`: 21 кандидат, три финалиста — Ember, Acme, GoCart. Основная витрина теперь показывает пять вариантов с реальными снимками главной 1440/390 (три финалиста и два дополнительных — frontapp и Commerceplate), остальные 16 сохранены в «Остальные найденные» с честными статусами и кнопкой «Подготовить просмотр». Реальные снимки, ссылки, лицензии, ограничения и сравнение с текущими KTM/IronAge/Wool: [`docs/pilot/KTM-SHORTLIST.md`](docs/pilot/KTM-SHORTLIST.md).

Для Commerceplate был заменён адрес Zeon-обёртки на прямой сайт `commerceplate.netlify.app` и пересняты только его экраны: старые кадры показывали preview-панель, а не магазин. Остальные рабочие снимки не переснимались.

Ручной выбор доступен на каждой карточке витрины и в полноэкранном просмотрщике: кнопка «Выбрать этот шаблон» открывает подтверждение с реальным снимком, названием и ссылкой на оригинал. Автоматического выбора нет. В KTM владелец утвердил **Commerceplate** (`cnd_de5b725c8baf3224`, commit `7bb3b9ab3b2060eaf74299d4af3bdaa12f6e1e06`); selection, `TEMPLATE-LOCK.md` и рабочая папка сохранены.

KTM-сборка работает на локальных демо-данных (`32` товара, `11` категорий, `66` фотографий) без Shopify и платных сервисов. В `site-reference/` лежит чистая версия Commerceplate для сверки. Локальная адаптация сохранена отдельно в приватном репозитории [`Sapun-net/ktm-commerceplate-local`](https://github.com/Sapun-net/ktm-commerceplate-local) (ветка `main`); исходный `Sapun-net/ktm-group-demo` не изменялся. Проверка runtime выполнена на `127.0.0.1`; production KTM и серверное окружение не изменялись. Статус: **BUILT / локальный сайт запускается кнопкой**.

![KTM запущен](docs/pilot/runtime-10-restarted.png)

## Ограничения v1

- Fidelity Review сравнивает **главную** страницу на двух ширинах. Каталог/товар доступны в галерее, но автоматическая сверка всех страниц — следующий шаг.
- GitHub-поиск зависит от сети и rate limit; используется токен `gh` только в памяти, если CLI авторизован. Иначе — анонимный лимит.
- Локальный runtime поддерживает Next.js, Vite и статические HTML-проекты. Неизвестный стек честно остаётся `UNSUPPORTED`; универсального запуска произвольных языков (PHP, Python-фреймворки, Rails и т. п.) в v1 нет.
- Установка зависимостей и запуск стороннего dev-сервера требуют однократного разрешения владельца. Runtime не является системной песочницей: процесс имеет права пользователя macOS. Секреты SAPUN ему не передаются, но запускать следует только утверждённый исходник.
- Лицензии проверяются по метаданным GitHub и явному тексту на странице источника. Это не юридическое заключение: перед публикацией клиентского сайта нужна финальная проверка человеком.
- TemplateMo/HTML5 UP версии фиксируются `sha256` архива, GitHub — commit SHA.
- Приложение локальное, без аутентификации; не публиковать порт в интернет.

## Связь с общей памятью SAPUN

Реализация следует решениям:

- [`DEC-2026-11-27-001`](https://github.com/Sapun-net/ai-knowledge/blob/master/wiki/decisions/DEC-2026-11-27-001-free-template-first-client-sites.md) — free-template-first клиентские сайты;
- [`DEC-2026-11-18-001`](https://github.com/Sapun-net/ai-knowledge/blob/master/wiki/decisions/DEC-2026-11-18-001-cross-project-design-distinctiveness.md) — разные проекты не должны быть визуальными клонами;
- [`DEC-2026-10-06-001`](https://github.com/Sapun-net/ai-knowledge/blob/master/wiki/decisions/DEC-2026-10-06-001-mandatory-design-reference-workflow.md) — реальные дизайн-референсы;
- [`wiki/design/free-template-registry`](https://github.com/Sapun-net/ai-knowledge/tree/master/wiki/design/free-template-registry) — карточки, кандидаты, TEMPLATE-LOCK.

`ai-knowledge` остаётся канонической памятью; этот репозиторий — рабочий инструмент.
