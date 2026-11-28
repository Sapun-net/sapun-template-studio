# AI Agent Control — acceptance evidence

Дата проверки: 2026-11-28. Тестовый проект: **AI Test Site** (`prj_e5ac9a5e2ad6a845`), отдельный репозиторий `/Users/oleg/.hermes/cache/scratch/ai-test-site`. KTM, `ktm-group-demo`, `ktm-commerceplate-local`, основной Studio на `4123` и production в этой проверке не изменялись.

## Что исправлено в PR #4

1. **Одобрение, интеграция и публикация разделены.**
   - «Одобрить работу» переводит run и задачу в `ACCEPTED`, но не меняет source и не пишет source-память. Код остаётся в reviewed worktree.
   - «Применить в исходный проект» — отдельный owner-вызов `POST /tasks/:id/apply`. Он проверяет чистоту source, переносит только файлы кода/конфигурации из reviewed commit, создаёт integration-коммит и только затем обновляет source-память.
   - Прямой `PATCH status=COMPLETED` возвращает `409`; публикация не выполняется ни accept, ни apply. `RELEASED` фиксируется только отдельным релизом с подтверждёнными SHA и URL.
2. **Разрешения принадлежат привязанному проекту.**
   - В `project_permissions` хранятся `allow_production`, `allow_deploy`, `allow_other_repos` (по умолчанию `false`) и заметки владельца.
   - Контекст агента содержит имя проекта, путь его привязанного репозитория, scope «только execution worktree» и эти флаги. Глобального запрета KTM в общем контексте больше нет.
3. **PLAN ONLY изолирован.**
   - План выполняется в отдельном detached Git worktree, созданном от HEAD source.
   - После вызова source проверяется до/после по HEAD, dirty-флагу и porcelain; если source изменился или sandbox изменён, план отклоняется и не сохраняется. Sandbox удаляется в `finally`.
4. **Применение отклоняется, если source ушёл вперёд.**
   - При создании execution worktree в run сохраняется `base_sha` исходного HEAD.
   - Перед apply студия сравнивает текущий source HEAD с `base_sha`. Если они различаются, возвращается `409`, файлы не изменяются, коммит не создаётся; старый результат агента не может перезаписать более свежий код.
   - Для старых accepted-run без `base_sha` безопасное применение также отклоняется с просьбой перезапустить задачу на актуальном HEAD.

## Полный сценарий (реальный Hermes + DeepSeek)

1. Во вкладке «Память» привязан отдельный Git-репозиторий; память `docs/project-memory/` и `AGENTS.md` инициализирована ранее коммитом `7cdf3f5`.
2. В UI создана задача **«Проверка AI 14:00»** — `tsk_3c139eda651b05d1`; исполнитель — установленный Hermes, модель `deepseek-flash`, effort `high`.
3. Discovery показал реальные модели DeepSeek (`deepseek-flash`, `deepseek-v4-pro`) и уровни `low / high / max`; Codex CLI и Claude Code отображаются как «Не подключён / адаптер не реализован».
4. «Подготовить план» выполнил Hermes в detached snapshot. Source HEAD и рабочая копия не изменились; временный plan-worktree удалён, каталог `plan-worktrees` пуст.
5. Владелец отдельно нажал «Утвердить план», затем «Запустить разработку». Изменения выполнены в worktree/ветке `studio/proverka-ai-14-00-tsk-3c139eda651b05d1-fec82`, worktree commit `36256d9f56f72c814ba16c52f77aea900224b453`; source `main` не менялся.
6. После выполнения run — `REVIEW`; показаны журнал, changed files, commit и отчёт. Preview AI-ветки на `127.0.0.1:4900` отдал изменённый сайт; source runtime не затрагивался. Preview остановлен отдельной кнопкой.
7. Владелец нажал **«Одобрить работу»**: run и задача — `ACCEPTED`, `accepted_at` записан. Проверка source HEAD до/после accept подтвердила, что он не изменился; память source до apply не содержит заголовок задачи.
8. Владелец нажал **«Применить в исходный проект»**. Созданы:
   - integration commit `3ac3b3fdd31d5d18db1ad7b27bed701705696ba3` — код из reviewed commit;
   - memory commit `57e68fb5ae656b91684272486c43a723dcab1c6f` — changelog/handoff с applied SHA.
   Задача стала `COMPLETED`; в ней сохранены `applied_sha=3ac3b3f...` и `source_head=57e68fb...`, changed files: `index.html`. Push/merge/deploy не выполнялись.
9. После перезагрузки вкладки «AI-разработчик» задача, run, changed files, plan/result, applied SHA и память снова доступны из SQLite и source Git. Скриншоты: `agent-07-accepted-pending-source.png` (source ещё не изменён), `agent-08-integrated.png`, `agent-09-memory-after-apply.png`, `agent-10-after-reload.png`.

Предыдущие прогоны того же механизма: «Проверка AI 13:57» (integration `99eca0a`, memory `fb5f52f`), «Проверка AI 13:53» (integration `622936d`, memory `5a7f229`), «Проверка AI 13:47» (integration `9e20150`, memory `f0d74a3`), «Проверка AI 13:44» (integration `e2dfd39`, memory `352ec4f`) и «Уточнить вводный текст» (worktree `0ffeff4`, memory `20ab06f`).

## Проверки

- `npm test` — **18/18 PASS**, включая:
  - PLAN ONLY snapshot не меняет source;
  - owner integration переносит код в source отдельным коммитом;
  - integration отклоняет устаревший AI-результат, если source HEAD сдвинулся после создания worktree, и не меняет файлы;
  - контекст получает разрешения конкретного привязанного проекта, без KTM;
  - accept/память/worktree и preview.
- Полный UI-сценарий `task → plan → approve → execute → review → preview → accept → apply → memory → reload` — PASS (см. ниже); новый HEAD-guard проверен отдельным регрессионным тестом без повторного полного AI-прогона.
- `GET/PATCH /api/projects/:id/permissions` — проверен round-trip `false → true → false`; значения сохраняются в SQLite.
- Source после интеграции чистый (`git status --porcelain` пуст); source log содержит integration и memory commits.

## Фактические предохранители

- План и выполнение — разные HTTP-вызовы; `execute` возвращает `409`, пока задача не `APPROVED`.
- Discovery не вызывает LLM. Модели и effort берутся из установленного Hermes/DeepSeek; при отсутствии модели или уровня run не подменяется другим выбором.
- PLAN ONLY: detached worktree + проверка source до/после; любое изменение source или sandbox отклоняет план.
- Выполнение — в отдельном worktree; source не меняется до явного owner-apply.
- Accept не пишет source-память и не заявляет внедрение; apply проверяет чистый source и создаёт отдельный коммит.
- Apply дополнительно требует, чтобы source HEAD совпадал с `base_sha` AI-worktree. Если source обновился, возвращается `409` до любых файловых операций; более свежий код не перезаписывается.
- Интеграция переносит только файлы кода/конфигурации; `docs/project-memory/` и `AGENTS.md` из worktree не копируются, память source обновляется отдельно после integration commit.
- `TEMPLATE-LOCK.md` при изменении агентом блокируется до решения владельца.
- Preview AI-ветки — отдельный процесс на `127.0.0.1:4900–4999`, не Local Runtime и не production.
- Публикация и deploy не автоматизированы; `RELEASED` возможен только через отдельную запись с SHA и URL.

## Скриншоты

- `agent-01-tasks-before.png` — экран задач.
- `agent-02-task-created.png` — созданная задача.
- `agent-03-runner-model-effort.png` — реальные исполнители, модели, effort.
- `agent-04-plan-approval.png` — план ожидает утверждения.
- `agent-05-plan-approved.png` — план утверждён, доступно выполнение.
- `agent-06-execution-review.png` — отчёт, changed files, commit.
- `agent-06b-preview.png` — preview AI-ветки.
- `agent-06c-preview-site.png` — реальный изменённый сайт в preview.
- `agent-07-accepted-pending-source.png` — работа одобрена, source ещё не изменён.
- `agent-08-integrated.png` — отдельный apply создал source commit.
- `agent-09-memory-after-apply.png` — память source после интеграции.
- `agent-10-after-reload.png` — история после перезагрузки.

## Ограничения

- Hermes — единственный адаптер с реальным запуском в этой версии. Codex/Claude обнаружены, но не выдаются за рабочие.
- DeepSeek не подтверждает применённый `effort` в ответе: в истории явно указано «передано, не подтверждено». `effective model` показывается только при наличии model event.
- AI-worktree не является системной песочницей macOS: процесс получает права пользователя. Секреты не передаются через env; запускать следует только доверенный локальный агент.
- Apply выполняет файловый перенос из reviewed commit, а не произвольный merge/PR; source должен быть чистым. Push, merge, deploy и публикация остаются отдельными действиями владельца и в этой версии не автоматизированы.
- Preview AI-ветки — локальный, без публикации.
