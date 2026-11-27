# SAPUN Site Studio

Локальная студия для поиска, визуальной проверки, утверждения и передачи в разработку **бесплатных** шаблонов клиентских сайтов SAPUN.

Это не каталог ссылок и не генератор макетов. Студия выполняет реальный поиск в открытых источниках, снимает настоящие браузерные экраны 1440/390 px, фиксирует выбранный шаблон и конкретную версию исходника, создаёт `TEMPLATE-LOCK.md`, рабочую папку проекта, handoff интегратору и базовую визуальную сверку.

![Проекты](docs/screenshots/01-projects.png)

## Что уже работает

- **Project Brief** — свободный текст на русском/английском превращается в структурированные требования: тип сайта, бизнес, аудитория, страницы, функции, языки, стиль, ограничения.
- **Template Discovery Engine** — параллельный поиск через независимые адаптеры:
  - GitHub API (открытый код, лицензии, commit, дерево файлов, страницы, demo);
  - TemplateMo (бесплатные HTML/CSS-шаблоны с живыми демо);
  - HTML5 UP (CC BY 3.0; для лендингов/портфолио, не e-commerce);
  - курируемый список проверенных free storefront-стартеров (метаданные, лицензия, commit и demo всё равно проверяются через GitHub API).
- **Реальные скриншоты** — Chrome через `playwright-core`, desktop 1440 и mobile 390, автоматическое обнаружение внутренних страниц (каталог/товар). Для React/Vite/Next можно указать проверенный local preview (`http://127.0.0.1:<port>`) и карту страниц; студия снимает их тем же браузером. Недоступная страница показывается как ошибка, а не подменяется AI-макетом.
- **Галерея и сравнение** — компактные обзорные карточки, синхронные страницы/ширина, полноэкранный просмотрщик с режимами «по ширине» и «100%», вертикальной прокруткой и переходом к следующему шаблону без закрытия. Сравнение 2–3 вариантов на реальных страницах.
- **Утверждение** — фиксирует шаблон, лицензию, commit GitHub или `sha256` скачанного архива, эталонные снимки и разрешённые адаптации. Без реальных desktop+mobile снимков утверждение заблокировано.
- **Template Lock** — контракт защищённой композиции: шапка, hero, секции, типографика, сетки, карточки, футер, mobile, запреты и журнал отклонений.
- **Project Builder / Handoff** — скачивает закреплённую версию, проверяет `sha256`, безопасно распаковывает архив, сохраняет лицензии, создаёт `site/`, `TEMPLATE-LOCK.md`, `HANDOFF.md`, `client-data.example.json`, `PROJECT.json`, эталоны и скрипт запуска.
- **Visual Fidelity Review** — реальные браузерные снимки reference vs implemented на 1440/390, структурные метрики + пиксельный tile diff, статусы `MATCH / DEVIATION / BLOCKED`.
- **Локальное хранение** — SQLite, проекты и решения переживают перезапуск приложения.

![Галерея шаблонов](docs/screenshots/02-templates.png)
![Источники реального поиска](docs/screenshots/09-search-sources.png)
![Карточка шаблона](docs/screenshots/03-detail.png)
![Сравнение](docs/screenshots/04-compare.png)
![Утверждение дизайна](docs/screenshots/10-approve.png)
![Template Lock](docs/screenshots/05-lock.png)
![Проект и handoff](docs/screenshots/06-build.png)
![Fidelity Review](docs/screenshots/07-review.png)
![Mobile 390](docs/screenshots/08-mobile-templates.png)

## Запуск

Требования: macOS, Node.js >= 22.5 (проверено на Node 26), установленный Google Chrome для снимков. Платные сервисы не нужны.

```bash
npm install
npm start
# http://127.0.0.1:4123
```

Порт можно изменить: `PORT=4200 npm start`.

```bash
npm test                 # unit: brief, license, DB, lock, archive safety
npm run test:integration # реальный поиск TemplateMo + живое демо
npm run viewer:acceptance # браузерная приёмка сравнения и полноэкранного просмотра
npm run e2e              # полный браузерный сценарий (нужен запущенный сервер)
```

## Как устроено

```text
public/                 Vanilla JS UI, без сборки
src/server.js           HTTP API + job runner + media/site routes
src/brief.js            разбор брифа и score кандидатов
src/search/             оркестратор + адаптеры источников
src/screenshots.js      реальные снимки и discovery страниц
src/static-preview.js   безопасная статическая раздача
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

## Проверено на реальном прогоне

Тестовый проект: **Batumi Home — приёмка** (не KTM, production не затрагивался).

| Проверка | Результат |
| --- | --- |
| Реальный поиск | 16 уникальных кандидатов; GitHub + TemplateMo + HTML5 UP (skipped для e-commerce) |
| Снимки | Hexashop: home/catalogue/product × 1440/390; Zay Shop: home/catalogue × 1440/390 |
| Утверждение | Hexashop, TemplateMo Free License, `sha256:17b7d176…59c66` |
| Build | `data/workspaces/batumi-home-…/` с `site/`, `HANDOFF.md`, `TEMPLATE-LOCK.md`, лицензиями и 6 эталонами |
| Fidelity | `MATCH`: desktop pixel diff 4.2%, mobile 16.7% (клиентский текст отличается) |
| Перезапуск | проект, выбор, lock, build и review сохраняются в SQLite |

Точные локальные пути и логи зависят от запуска; `data/` не коммитится.

Сгенерированные примеры (из тестового проекта, не KTM):

- [`docs/examples/TEMPLATE-LOCK.md`](docs/examples/TEMPLATE-LOCK.md)
- [`docs/examples/HANDOFF.md`](docs/examples/HANDOFF.md)
- [`docs/examples/LICENSE-NOTICE.md`](docs/examples/LICENSE-NOTICE.md)

## Пилот KTM Group

Первый практический подбор выполнен в проекте `prj_fef7eec2676abc7a`: 21 кандидат, три финалиста — Ember, Acme, GoCart. Реальные снимки, ссылки, лицензии, ограничения и сравнение с текущими KTM/IronAge/Wool: [`docs/pilot/KTM-SHORTLIST.md`](docs/pilot/KTM-SHORTLIST.md).

Статус пилота: **SELECT / ожидает выбора владельца**. Утверждение, TEMPLATE LOCK, интеграция и deploy не выполнялись.

## Ограничения v1

- Fidelity Review сравнивает **главную** страницу на двух ширинах. Каталог/товар доступны в галерее, но автоматическая сверка всех страниц — следующий шаг.
- GitHub-поиск зависит от сети и rate limit; используется токен `gh` только в памяти, если CLI авторизован. Иначе — анонимный лимит.
- Локальная сборка статических HTML-шаблонов выполняется автоматически. React/Vite/Next.js можно снять через явно указанный local preview после ручного `npm install`/`npm run dev`; студия не запускает установку зависимостей и не даёт стороннему коду доступ к секретам.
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
