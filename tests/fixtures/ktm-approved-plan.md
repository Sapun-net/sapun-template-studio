Прочитал память проекта, Template Lock и код worktree, посмотрел ваш скриншот.

Что видно на скриншоте (viewport ~1464 px, русская версия):
- логотип «KTM Electronics» сжат: файл `public/ktm/logo.png` — 600×333 (1.8:1), а в шапке принудительно 128×30 (4.27:1), отсюда «сплюснутый» вид;
- шапка: «Pages», плейсхолдер «Search for products», переключатель тёмной темы, RU/EN/KA;
- hero (слайд 5 из 5, товар `wm-4`): H1 «Стиральная машина 6 / кг, компактная» — разрыв между числом и единицей; кнопка «Shop Now»;
- автопрокрутки нет, видны только точки-пагинация;
- ниже по коду: «Collections», «Featured Products», «Explore Today's Featured Picks!», «+ See All Products», «N items» и т.д.

План

1. Цель и границы

Цель — устранить замечания владельца и привести весь локальный демо-сайт к трём языкам (RU/EN/KA) без изменения утверждённой композиции Commerceplate:
  1) логотип без искажения пропорций;
  2) корректные переносы в заголовке hero (не отрывать «6 кг»);
  3) автопереключение hero-слайдера каждые 3 секунды;
  4) убрать переключатель тёмной темы из шапки;
  5) убрать английские тексты из русской версии и локализовать все страницы на 3 языка.

Границы:
- только изолированный execution worktree проекта; без merge/push/deploy/публикации, без production KTM, без `ktm-group-demo`;
- без новых платных сервисов и зависимостей (Swiper 12 и модуль Autoplay уже в проекте);
- визуальная композиция, сетка, типографика, порядок секций и footer сохраняются (см. п. 3 и 5).

2. Файлы и изменения

2.1. Логотип (п. «сплюснутый»)
- `src/config/config.json`: убрать принудительные `logo_width: 128` / `logo_height: 30` как пару, задать высоту и автоматическую ширину по пропорции 1.8:1 (~54 px при 30 px высоты).
- `src/layouts/components/Logo.tsx`: считать ширину из фактического соотношения (или `width:auto; height:Npx`), не задавать обе стороны одновременно.
- Оригинальный файл логотипа: в разрешённом репозитории есть только текущий PNG. Замена на «правильный» оригинал — BLOCKED до получения файла от владельца (SVG/PNG горизонтальной версии). Сейчас устраняется только искажение.

2.2. Hero: переносы и автопрокрутка
- `src/lib/ktm-demo.ts` (mapProduct): точечная нормализация «число + единица» неразрывным пробелом (`6 кг`, `600 л`, `60 см`, `1400 об/мин`) — влияет на hero и карточки.
- `src/layouts/components/HeroSlider.tsx`: `Autoplay` (`delay: 3000`, `loop: true`, `disableOnInteraction: false`, `pauseOnMouseEnter: true`), пауза при фокусе, отключение при `prefers-reduced-motion`; H1 — `text-balance`, чтобы строки делились осмысленно, а не «…6 / кг, компактная»; кнопка «Shop Now» через словарь.
- Структура слайда, пропорции изображения и точки-пагинация не меняются.

2.3. Шапка и языковой переключатель
- `src/config/config.json`: `settings.theme_switcher: false`; убрать импорт/рендер `ThemeSwitcher` из `src/layouts/partials/Header.tsx` (компонент оставляем, он уже гейтится флагом). Тёмная тема остаётся выключенной по умолчанию, светлая — как в эталоне.
- `Header.tsx`: «Pages» → «Меню / Menu / მენიუ»; `src/layouts/components/SearchBar.tsx`: плейсхолдер из словаря; названия пунктов — из словаря, URL — из `src/config/menu.json` (структура файла сохраняется).
- `src/layouts/components/LanguageSwitcher.tsx`: cookie `ktm_lang` + `router.refresh()` вместо полной перезагрузки; активное состояние сохраняется.

2.4. Основа для локализации (новое)
- `src/lib/ktm-i18n.ts`: типизированный словарь RU/EN/KA (шапка, футер, каталог, товар, корзина, about/contact, auth, 404, aria-подписи), функция `t(lang, key)`, склонение «товар/товара/товаров».
- `src/ktm/content.json`: локализованный контент страниц About/Contact/CTA (сейчас в md — только один язык).
- `src/layouts/partials/KtmLangProvider.tsx`: клиентский контекст языка с начальным значением из cookie, отдаваемым серверным layout; хук `useKtmT()`.
- `src/app/layout.tsx`: `<html lang={lang}>` из cookie, провайдер, локализованный announcement.

2.5. Удаление английского по всему сайту (существующие файлы)
- Главная: `src/app/page.tsx` («Collections», «Featured Products», подзаголовок), `src/layouts/components/CollectionsSlider.tsx` («N items»), `src/layouts/partials/FeaturedProducts.tsx` («+ See All Products»), `src/layouts/partials/CallToAction.tsx`.
- Каталог: `src/lib/constants.ts` (названия сортировок → ключи), `src/layouts/components/filter/DropdownMenu.tsx`, `ProductFilters.tsx` («Select Price Range», «Product Categories», «Brands», «Tags»), `src/layouts/components/product/ProductLayouts.tsx` («Views», «Sort By», «Filter»), `src/layouts/partials/ProductCardView.tsx` и `ProductListView.tsx` («Showing N results…», «No Product Found!», пустые состояния).
- Товар: `src/app/products/[slug]/page.tsx` («Payment:», «Share:», «Tags:», «Related Products»), `src/layouts/components/product/Tabs.tsx` («Description», «More Info»), `VariantDropDown.tsx` («Select One»), `DemoReserve.tsx` (сейчас только RU), `AddToCart.tsx` («Add To Cart», «Out Of Stock», «Select Variant»).
- Корзина: `src/layouts/components/cart/CartModal.tsx` («Your Cart», «Taxes», «Shipping», «Calculated at checkout», «Total», пустая корзина), `EditItemQuantityButton.tsx`, `DeleteItemButton.tsx` (aria).
- Страницы: `src/app/about/page.tsx`, `src/app/contact/page.tsx`, `src/app/not-found.tsx`, `src/app/(auth)/login/page.tsx`, `src/app/(auth)/sign-up/page.tsx`, `src/layouts/components/Breadcrumbs.tsx` (сегменты URL → локализованные названия), `src/layouts/partials/PageHeader.tsx`, `src/layouts/helpers/Announcement.tsx`, `src/layouts/partials/Footer.tsx`.
- `src/lib/ktm-demo.ts`: локализованный `demoMenu`, сообщение демо-авторизации.
- Отдельно: страницы About/Contact сейчас содержат чужой контент шаблона (лампы, Saastro, «Marvin McKinney», Lorem ipsum, адрес «123 Main Street, USA»). Он заменяется честным демонстрационным текстом KTM на 3 языках; вымышленные сотрудники и отзывы — предлагается скрыть (`staff_section_enable: false`, `testimonials_section_enable: false`), это требует вашего «да» (см. п. 3).

2.6. Документация (в конце, после проверки)
- `docs/project-memory/CURRENT_STATE.md`, `CHANGELOG.md` — запись «pending review»;
- `docs/template-reference/TEMPLATE-LOCK.md` — строка в журнале отклонений: удаление переключателя темы и исправление пропорций логотипа по решению владельца (2026-11-28).

3. Риски и Template Lock

- Снятие переключателя темы — видимое изменение шапки. Разрешено вашим замечанием, но фиксируется в журнале отклонений Template Lock; высота и структура шапки не меняются (флаг в конфиге, без переверстки).
- Логотип: правка пропорций — в рамках разрешённой адаптации «замена логотипа в пределах согласованных размеров». Подбор точного размера может чуть изменить ширину блока; если шапка изменит высоту — возврат к 30 px. Правильный оригинал файла отсутствует → BLOCKED-подпункт, не имитируем бренд-ассет.
- Hero: автопрокрутка добавляет движение (motion baseline защищён). Реализуется штатным Swiper без новых эффектов, с паузой при наведении/фокусе и уважением `prefers-reduced-motion`; скорость 3 с — по вашему указанию.
- Скрытие секций About (отзывы, сотрудники) — изменение композиции. Без вашего явного согласия секции остаются, но с переведённым нейтральным демо-текстом.
- Локализация: грузинский и английский тексты — черновик, требует вычитки; никаких выдуманных фактов о KTM (адрес, телефон, годы, отзывы) не добавляем, контакты помечаются как демонстрационные.
- Cookie-язык и Server Components: возможен рассинхрон клиент/сервер. Снимается серверным `initialLang` + синхронизацией контекста после `router.refresh()`; кэш товаров уже ключуется по языку.
- Перенос контента из `.md` в JSON: markdown-разметка сохраняется через существующий `markdownify`.
- Замена пробела на неразрывный применяется только к шаблону «число + единица», чтобы не ломать остальные тексты.

4. Проверка и acceptance

Проверка (реальные прогоны, не описание):
- `npm run lint`, `npm run build` в worktree — без ошибок;
- dev-сервер на свободном порту (не 4400), обход всех страниц в RU/EN/KA: главная, /products, карточка товара, /about, /contact, 404, drawer корзины, вход/регистрация;
- автоматический скан DOM на латиницу в русской версии; белый список: KTM, GEL, QLED, 4K, «Side-by-Side», названия брендов техники, переключатель RU/EN/KA;
- замер автопереключения hero (3 с, цикл, пауза при наведении), проверка отсутствия сдвигов layout;
- вычисленные размеры логотипа: соотношение сторон = 1.8:1, без искажения;
- в шапке нет переключателя темы; страница остаётся светлой; нет ошибок/предупреждений hydration в консоли;
- визуальная сверка 1440 и 390 px с `docs/template-reference/screenshots/` — статус MATCH/DEVIATION.

Acceptance по вашим замечаниям:
1) логотип не сжат и выглядит как исходный знак (при получении оригинала — точная замена);
2) заголовок hero не разрывает «6 кг» и переносится осмысленно на 1440/390 и во всех 3 языках;
3) слайдер сам переключается каждые 3 с, точки и свайп работают, при наведении пауза;
4) переключателя тёмной темы в шапке нет, тёмная тема не включается;
5) в русской версии нет английских интерфейсных текстов на всех страницах; EN и KA версии полностью переведены, включая About/Contact, корзину, формы, сортировки, 404 и aria-подписи.

5. Что НЕ будет изменено

- Композиция Commerceplate: структура шапки (кроме удаления переключателя темы), hero-композиция, порядок секций, сетка, типографическая шкала, пропорции карточек, footer, мобильная компоновка.
- Каталог: 32 товара, 11 категорий, цены, наличие, фотографии, логика корзины и демо-резерва.
- Никаких новых зависимостей, платных сервисов, Shopify, платежей, реальной отправки заявок, AI-изображений.
- Никаких выдуманных фактов, адресов, телефонов, отзывов и релизов.
- Никакого merge/push/deploy/публикации; source-репозиторий и production не затрагиваются; LICENSE и авторские уведомления сохраняются.

PLAN_ONLY
