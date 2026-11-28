# AI Agent Control — acceptance evidence

Дата: 2026-11-28. Тестовый проект: **AI Test Site** (`prj_e5ac9a5e2ad6a845`). KTM, `ktm-group-demo`, `ktm-commerceplate-local` и production в этой проверке не изменялись.

## Реальный сценарий

1. Отдельный Git-репозиторий тестового сайта привязан во вкладке «Память»; создана память `docs/project-memory/` и `AGENTS.md`, коммит инициализации `7cdf3f5`.
2. Задача создана в UI: **«Проверка AI 12:49»**, исполнитель — реально установленный Hermes, модель — `deepseek-flash`, усилие — `high`.
3. Discovery показал реальные модели DeepSeek (`deepseek-flash`, `deepseek-v4-pro`) и уровни `low / high / max`, полученные из `/models`; Codex CLI и Claude Code показаны как «Не подключён / адаптер не реализован».
4. «Подготовить план» выполнил Hermes в режиме `PLAN ONLY`; план сохранён в задаче, run перешёл в `PLANNED`.
5. Владелец отдельно нажал «Утвердить план», затем «Запустить разработку». Изменения выполнены в Git worktree/ветке `studio/proverka-ai-12-49-tsk-cf0ecaf9b8e01dd1-0b551`; source `main` не менялся до принятия.
6. После выполнения: run `REVIEW`, журнал, changed files, commit `1fd32609f9b1b5639c31fdf3458a2733f9c5d3b3`, отчёт и preview ветки. Preview на `127.0.0.1:4900` отдал изменённый текст; source runtime не затрагивался.
7. Владелец нажал «Принять результат»: задача `COMPLETED`, memory-документы записаны в source отдельным docs-коммитом `64d165eaf9f4eb3a5f173cf3890c31cfae086d49`. Код в source не сливался, push/deploy не выполнялись.
8. После перезагрузки страницы и нового чтения `/agent` задача, run, changed files, commit, plan/result и память снова доступны. Задача видна в SQLite после перезапуска Studio.

Второй прогон (первый тест того же механизма) — **«Уточнить вводный текст»**, run `run_613ca402444cca5b`, worktree commit `0ffeff4e1cc98305746fd1db23aec5abedd7dbe7`, source memory commit `20ab06f`.

## Фактические предохранители

- План и выполнение — разные HTTP-вызовы; `execute` возвращает 409, пока задача не `APPROVED`.
- Discovery не вызывает LLM. Модели и effort берутся из установленного Hermes/DeepSeek; при отсутствии модели или уровня run не подменяется другим выбором.
- План проверяется на неизменность рабочей копии; выполнение идёт в отдельном worktree.
- `TEMPLATE-LOCK.md` при изменении агентом блокируется до решения владельца.
- Source memory коммитится только после явного «Принять результат»; push/merge/deploy отсутствуют.
- Preview AI-ветки — отдельный процесс на `127.0.0.1:4900–4999`, не Local Runtime и не production.

## Скриншоты

- `agent-01-tasks-before.png` — экран задач.
- `agent-02-task-created.png` — созданная задача.
- `agent-03-runner-model-effort.png` — реальные исполнители, модели, effort.
- `agent-04-plan-approval.png` — план ожидает утверждения.
- `agent-05-plan-approved.png` — план утверждён, доступно выполнение.
- `agent-06-execution-review.png` — отчёт, changed files, commit.
- `agent-06b-preview.png` — preview AI-ветки.
- `agent-06c-preview-site.png` — реальный изменённый сайт в preview.
- `agent-07-completed.png` — результат принят.
- `agent-08-memory-after-restart.png` — память проекта после принятия.
- `agent-09-after-reload.png` — история после перезагрузки.

## Ограничения

- Hermes — единственный адаптер с реальным запуском в этой версии. Codex/Claude обнаружены, но не выдаются за рабочие.
- DeepSeek не подтверждает применённый `effort` в ответе: в истории явно указано «передано, не подтверждено». `effective model` показывается только при наличии model event.
- AI-worktree не является системной песочницей macOS.
- Публикация, merge и deploy клиентского сайта не реализованы как автоматические действия; для них нужен отдельный владельческий процесс.
