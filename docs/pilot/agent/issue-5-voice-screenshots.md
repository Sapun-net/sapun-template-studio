# Issue #5 — voice input and screenshots acceptance evidence

Дата: 2026-11-28. Ветка: `feat/voice-screenshots-task-input`.

Проверка выполнялась на отдельном экземпляре Studio (`http://127.0.0.1:4130/`) с копией SQLite-базы в `~/.hermes/cache/scratch/sapun-studio-voice-test/`. Основная Studio на `4123`, runtime KTM на `4400`, KTM-репозиторий, PR #1 и production не изменялись.

## Voice input

- Chrome на macOS сообщает `SpeechRecognition` / `webkitSpeechRecognition` как доступный API.
- Реальный запуск с разрешением микрофона перешёл в состояние `Слушаю… · Остановить`; браузер вернул interim-результат, а после остановки показал `Запись остановлена. Текст не изменён.` Это подтверждает реальную работу микрофона, а не декоративную кнопку.
- Синтетический browser test с final-result проверил:
  - existing textarea text сохраняется;
  - final transcript добавляется редактируемым текстом;
  - повторное нажатие останавливает запись;
  - status `Диктовка добавлена в текст. Проверьте и сохраните черновик.`;
  - ошибки `not-allowed` показываются как сообщение, а не теряются.
- `Сохранить черновик` обновил описание через `PATCH /tasks/:taskId`; число agent runs до и после не изменилось, AI не запускался.

## Screenshots

- Через file picker загружен реальный PNG; UI сразу показал миниатюру, имя, размер, MIME и карточку комментария.
- Комментарий сохранён и после reload страницы снова отображён.
- Реальный macOS clipboard с PNG + `Meta+V` в headed Chrome добавил третий снимок; это проверен настоящий Cmd+V, а не только synthetic ClipboardEvent.
- Drag-and-drop и synthetic ClipboardEvent также добавили снимки; после reload все вложения остались в задаче.
- API/unit tests проверили реальные magic bytes, отклонение не-изображений, несовпадение MIME, HEIC, лимит 10 файлов, удаление и missing-file handling.

## Vision at plan time

Задача: `tsk_44352583fd752e89`. Модель: `deepseek-flash` (vision), effort `low`.

Журнал реального запуска:

```text
vision: 2 изображения; проверка через vision_analyze для каждого файла
runner: deepseek-flash
vision_analyze: loading att_b9a6663ee65541b1b3c86dae1788289b.png
vision_analyze: loading att_b31475cd8edb4e82aab7425f6f14e942.png
vision_analyze: result received · att_b9a6663ee65541b1b3c86dae1788289b.png
vision_analyze: result received · att_b31475cd8edb4e82aab7425f6f14e942.png
```

План содержал точные визуальные факты из обоих файлов: красную полосу с надписью `KTM TEST SCREENSHOT 42`, рамку и англоязычные элементы главной KTM (`Shop Now`, `Collections`, `Search for products`), а также корректно отметил, что часть страницы обрезана и недоступна как `BLOCKED`. Запуск завершился `PLANNED` и строкой `PLAN_ONLY`; исходный репозиторий не изменялся.

Hermes gateway CLI отклоняет TUI-only `--image` с ошибкой `Unsupported gateway CLI options: --image`. Поэтому Studio не передаёт этот флаг: изображения загружаются через поддерживаемый tool `vision_analyze` (native vision fast path Hermes; при недоступности — auxiliary vision backend). Если модель не объявляет `supports_vision`, сервер возвращает `409`; если хотя бы один файл не получил успешный `vision_analyze`, план отклоняется с `VISION_NOT_ANALYZED`. Studio не подменяет изображение текстом и не имитирует анализ.

## Automated tests

`npm test`: 23/23 PASS, including three attachment tests and two vision capability/evidence tests.

## Boundaries preserved

- KTM source code and design: unchanged.
- KTM runtime on 4400: unchanged.
- KTM PR #1 and production: untouched.
- Main Studio DB/task: untouched; issue #5 verification used a copy.
