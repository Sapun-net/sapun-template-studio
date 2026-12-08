import json, pathlib

BASE = pathlib.Path('/Users/oleg/Developer/sapun-studio-de/library/professional')
BS = 'https://github.com/twbs/bootstrap/blob/v5.3.3/site/content/docs/5.3/examples'
LIC = 'MIT'

def save(name, title, variants):
    (BASE / f'{name}.json').write_text(json.dumps({'category': name, 'title': title, 'variants': variants}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(name, len(variants))

pricing = [
  {
    "id": "pricing-three",
    "title": "Три тарифа с выделенным средним",
    "source": {"label": "Bootstrap · Pricing", "url": f"{BS}/pricing/", "file": "pricing/index.html", "license": LIC},
    "notes": "Три карточки тарифов, средний выделен границей и тенью. Список возможностей одинаковой высоты, цена и действие внизу.",
    "html": """<div class="container py-5">
  <div class="text-center mb-5">
    <h2 class="display-6 fw-semibold mb-2">Форматы работы</h2>
    <p class="lead text-secondary mb-0">Фиксированная стоимость этапа, без подписки на инструменты.</p>
  </div>
  <div class="row row-cols-1 row-cols-md-3 g-4 text-center">
    __C1__ __C2__ __C3__
  </div>
</div>"""
      .replace('__C1__', """<div class="col"><div class="card h-100 shadow-sm">
      <div class="card-header py-3"><h3 class="h5 my-1">Разбор</h3></div>
      <div class="card-body d-flex flex-column"><h4 class="display-6 fw-semibold">0 ₾</h4>
        <p class="text-secondary">Первая встреча и описание процесса.</p>
        <ul class="list-unstyled small text-secondary mb-4"><li class="mb-2">Карта процесса</li><li class="mb-2">Три точки автоматизации</li><li>Оценка эффекта</li></ul>
        <a href="#" class="btn btn-outline-dark mt-auto">Начать</a></div></div></div>""")
      .replace('__C2__', """<div class="col"><div class="card h-100 shadow border-dark">
      <div class="card-header py-3 bg-dark text-white"><h3 class="h5 my-1">Одна цепочка</h3></div>
      <div class="card-body d-flex flex-column"><h4 class="display-6 fw-semibold">от 1 200 ₾</h4>
        <p class="text-secondary">Один процесс от заявки до результата.</p>
        <ul class="list-unstyled small text-secondary mb-4"><li class="mb-2">Схема и прототип</li><li class="mb-2">Рабочая автоматизация</li><li>Обучение команды</li></ul>
        <a href="#" class="btn btn-dark mt-auto">Обсудить</a></div></div></div>""")
      .replace('__C3__', """<div class="col"><div class="card h-100 shadow-sm">
      <div class="card-header py-3"><h3 class="h5 my-1">Несколько цепочек</h3></div>
      <div class="card-body d-flex flex-column"><h4 class="display-6 fw-semibold">индивидуально</h4>
        <p class="text-secondary">Заявки, документы и сайт в одном контуре.</p>
        <ul class="list-unstyled small text-secondary mb-4"><li class="mb-2">Архитектура</li><li class="mb-2">Интеграции</li><li>Сопровождение</li></ul>
        <a href="#" class="btn btn-outline-dark mt-auto">Расчёт</a></div></div></div>"""),
  },
  {
    "id": "pricing-compare",
    "title": "Два тарифа с таблицей возможностей",
    "source": {"label": "Bootstrap · Pricing", "url": f"{BS}/pricing/", "file": "pricing/index.html", "license": LIC},
    "notes": "Две колонки с построчной таблицей: цена сверху, возможности строками. Удобно сравнивать построчно.",
    "html": """<div class="container py-5">
  <div class="row g-4 align-items-stretch">
    <div class="col-md-6">
      <div class="card h-100 shadow-sm">
        <div class="card-body p-4">
          <h3 class="h5">Старт</h3>
          <div class="display-6 fw-semibold my-3">1 200 ₾</div>
          <ul class="list-group list-group-flush small">
            <li class="list-group-item d-flex justify-content-between px-0"><span>Разбор процесса</span><span class="text-secondary">да</span></li>
            <li class="list-group-item d-flex justify-content-between px-0"><span>Одна цепочка</span><span class="text-secondary">да</span></li>
            <li class="list-group-item d-flex justify-content-between px-0"><span>Интеграции</span><span class="text-secondary">2</span></li>
            <li class="list-group-item d-flex justify-content-between px-0"><span>Сопровождение</span><span class="text-secondary">30 дней</span></li>
          </ul>
          <a href="#" class="btn btn-outline-dark w-100 mt-4">Выбрать</a>
        </div>
      </div>
    </div>
    <div class="col-md-6">
      <div class="card h-100 shadow border-dark">
        <div class="card-body p-4">
          <h3 class="h5">Рост</h3>
          <div class="display-6 fw-semibold my-3">3 600 ₾</div>
          <ul class="list-group list-group-flush small">
            <li class="list-group-item d-flex justify-content-between px-0"><span>Разбор процесса</span><span class="text-secondary">да</span></li>
            <li class="list-group-item d-flex justify-content-between px-0"><span>Одна цепочка</span><span class="text-secondary">3</span></li>
            <li class="list-group-item d-flex justify-content-between px-0"><span>Интеграции</span><span class="text-secondary">без ограничений</span></li>
            <li class="list-group-item d-flex justify-content-between px-0"><span>Сопровождение</span><span class="text-secondary">6 месяцев</span></li>
          </ul>
          <a href="#" class="btn btn-dark w-100 mt-4">Обсудить</a>
        </div>
      </div>
    </div>
  </div>
</div>""",
  },
]
save('pricing', 'Тарифные блоки', pricing)

steps = [
  {
    "id": "steps-timeline",
    "title": "Вертикальные этапы с номерами",
    "source": {"label": "Bootstrap · Progress/List", "url": "https://getbootstrap.com/docs/5.3/components/progress/", "file": "docs/components/list-group", "license": LIC},
    "notes": "Нумерованные этапы в столбик с заголовком, описанием и сроком. Читается сверху вниз, подходит для процесса из 3–5 шагов.",
    "html": """<div class="container py-5">
  <div class="row g-5">
    <div class="col-lg-4">
      <h2 class="display-6 fw-semibold mb-2">Три этапа</h2>
      <p class="text-secondary mb-0">Как проходит работа от первого сообщения до запуска.</p>
    </div>
    <div class="col-lg-7 offset-lg-1">
      __S1__ __S2__ __S3__
    </div>
  </div>
</div>"""
      .replace('__S1__', """<div class="d-flex gap-3 pb-4 border-bottom mb-4">
        <div class="badge text-bg-dark rounded-circle d-flex align-items-center justify-content-center flex-shrink-0" style="width:2.25rem;height:2.25rem">1</div>
        <div><h3 class="h5 mb-1">Разбор процесса</h3><p class="text-secondary mb-1">Смотрим, как заявка проходит сейчас, и находим повторяющиеся шаги.</p><small class="text-secondary">1–2 встречи</small></div>
      </div>""")
      .replace('__S2__', """<div class="d-flex gap-3 pb-4 border-bottom mb-4">
        <div class="badge text-bg-dark rounded-circle d-flex align-items-center justify-content-center flex-shrink-0" style="width:2.25rem;height:2.25rem">2</div>
        <div><h3 class="h5 mb-1">Прототип цепочки</h3><p class="text-secondary mb-1">Собираем рабочую схему на реальных данных и проверяем на одном сценарии.</p><small class="text-secondary">3–5 дней</small></div>
      </div>""")
      .replace('__S3__', """<div class="d-flex gap-3">
        <div class="badge text-bg-dark rounded-circle d-flex align-items-center justify-content-center flex-shrink-0" style="width:2.25rem;height:2.25rem">3</div>
        <div><h3 class="h5 mb-1">Запуск и передача</h3><p class="text-secondary mb-1">Команда работает в новой цепочке, мы остаёмся на связи.</p><small class="text-secondary">1 неделя</small></div>
      </div>"""),
  },
  {
    "id": "steps-cards",
    "title": "Этапы карточками в ряд",
    "source": {"label": "Bootstrap · Features", "url": f"{BS}/features/", "file": "features/index.html", "license": LIC},
    "notes": "Три равные карточки с номером, заголовком и описанием. Горизонтальный ритм, хорошо для коротких шагов.",
    "html": """<div class="container py-5">
  <h2 class="display-6 fw-semibold mb-4">Как проходит работа</h2>
  <div class="row row-cols-1 row-cols-md-3 g-4">
    <div class="col"><div class="card h-100 border-0 bg-body-tertiary"><div class="card-body p-4">
      <div class="text-secondary small fw-semibold mb-3">01</div>
      <h3 class="h5">Разбор</h3><p class="text-secondary mb-0">Описываем процесс и находим, где теряется время.</p>
    </div></div></div>
    <div class="col"><div class="card h-100 border-0 bg-body-tertiary"><div class="card-body p-4">
      <div class="text-secondary small fw-semibold mb-3">02</div>
      <h3 class="h5">Прототип</h3><p class="text-secondary mb-0">Проверяем цепочку на одном реальном сценарии.</p>
    </div></div></div>
    <div class="col"><div class="card h-100 border-0 bg-body-tertiary"><div class="card-body p-4">
      <div class="text-secondary small fw-semibold mb-3">03</div>
      <h3 class="h5">Запуск</h3><p class="text-secondary mb-0">Передаём команде и сопровождаем первый месяц.</p>
    </div></div></div>
  </div>
</div>""",
  },
]
save('steps', 'Рабочие сценарии и этапы', steps)

faq = [
  {
    "id": "faq-accordion",
    "title": "Аккордеон вопросов",
    "source": {"label": "Bootstrap · Accordion", "url": "https://getbootstrap.com/docs/5.3/components/accordion/", "file": "docs/components/accordion", "license": LIC},
    "notes": "Один открытый вопрос, остальные свёрнуты. Экономит высоту, но скрывает содержание — уместно для 6+ вопросов.",
    "html": """<div class="container py-5">
  <div class="row g-5">
    <div class="col-lg-4">
      <h2 class="display-6 fw-semibold mb-2">Частые вопросы</h2>
      <p class="text-secondary mb-0">Если ответа нет — напишите, ответим в тот же день.</p>
    </div>
    <div class="col-lg-7 offset-lg-1">
      <div class="accordion accordion-flush" id="faqAcc">
        __A1__ __A2__ __A3__
      </div>
    </div>
  </div>
</div>"""
      .replace('__A1__', """<div class="accordion-item"><h3 class="accordion-header"><button class="accordion-button" type="button" data-bs-toggle="collapse" data-bs-target="#faq1">Нужно ли менять CRM?</button></h3>
        <div id="faq1" class="accordion-collapse collapse show" data-bs-parent="#faqAcc"><div class="accordion-body text-secondary">Нет. В большинстве случаев достаточно связать существующие инструменты между собой.</div></div></div>""")
      .replace('__A2__', """<div class="accordion-item"><h3 class="accordion-header"><button class="accordion-button collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#faq2">Сколько времени занимает запуск?</button></h3>
        <div id="faq2" class="accordion-collapse collapse" data-bs-parent="#faqAcc"><div class="accordion-body text-secondary">Одна цепочка — от недели до двух, включая проверку на реальных заявках.</div></div></div>""")
      .replace('__A3__', """<div class="accordion-item"><h3 class="accordion-header"><button class="accordion-button collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#faq3">Что остаётся за человеком?</button></h3>
        <div id="faq3" class="accordion-collapse collapse" data-bs-parent="#faqAcc"><div class="accordion-body text-secondary">Цена, условия и финальное решение. Система готовит черновик и напоминает о шаге.</div></div></div>"""),
  },
  {
    "id": "faq-columns",
    "title": "Вопросы в две колонки",
    "source": {"label": "Bootstrap · Grid", "url": "https://getbootstrap.com/docs/5.3/layout/grid/", "file": "docs/layout/grid", "license": LIC},
    "notes": "Все ответы видны сразу, два потока. Хорошо, когда вопросов немного и ответы короткие.",
    "html": """<div class="container py-5">
  <h2 class="display-6 fw-semibold mb-4">Частые вопросы</h2>
  <div class="row g-4">
    <div class="col-md-6"><h3 class="h6 text-uppercase text-secondary" style="letter-spacing:.06em">Стоимость</h3>
      <p class="text-secondary mb-3">Фиксированная цена этапа. Оплата после согласования решения.</p>
      <h3 class="h6 text-uppercase text-secondary" style="letter-spacing:.06em">Сроки</h3>
      <p class="text-secondary mb-0">От недели на одну цепочку до месяца на несколько связанных процессов.</p>
    </div>
    <div class="col-md-6"><h3 class="h6 text-uppercase text-secondary" style="letter-spacing:.06em">Данные</h3>
      <p class="text-secondary mb-3">Данные хранятся в ваших системах; доступы выдаются на время работ.</p>
      <h3 class="h6 text-uppercase text-secondary" style="letter-spacing:.06em">Поддержка</h3>
      <p class="text-secondary mb-0">Первый месяц — в стоимости, дальше по договору сопровождения.</p>
    </div>
  </div>
</div>""",
  },
]
save('faq', 'FAQ', faq)

cta = [
  {
    "id": "cta-band",
    "title": "Тёмная полоса призыва",
    "source": {"label": "Bootstrap · Headers", "url": f"{BS}/headers/", "file": "headers/index.html", "license": LIC},
    "notes": "Контрастная полоса с заголовком, коротким пояснением и одним действием. Закрывает страницу.",
    "html": """<div class="bg-dark text-white">
  <div class="container py-5">
    <div class="row align-items-center g-4">
      <div class="col-lg-8">
        <p class="text-uppercase small fw-semibold mb-2" style="letter-spacing:.08em;opacity:.6">Следующий шаг</p>
        <h2 class="display-6 fw-semibold mb-2">Расскажите о задаче — вернёмся с планом.</h2>
        <p class="mb-0" style="opacity:.7">Достаточно одного сообщения: что происходит сейчас и где теряется время.</p>
      </div>
      <div class="col-lg-4 text-lg-end">
        <a href="#" class="btn btn-light btn-lg px-4">Рассказать о задаче</a>
      </div>
    </div>
  </div>
</div>""",
  },
  {
    "id": "cta-form",
    "title": "Форма призыва в карточке",
    "source": {"label": "Bootstrap · Checkout", "url": f"{BS}/checkout/", "file": "checkout/index.html", "license": LIC},
    "notes": "Полоса с формой: текст слева, поля и кнопка справа. Сразу собирает контакт.",
    "html": """<div class="container py-5">
  <div class="row g-4 align-items-center border rounded-4 p-4 p-lg-5 bg-body-tertiary">
    <div class="col-lg-6">
      <h2 class="display-6 fw-semibold mb-2">Обсудим вашу задачу</h2>
      <p class="text-secondary mb-0">Оставьте почту — вернёмся с вопросами и планом первого шага.</p>
    </div>
    <div class="col-lg-6">
      <form class="row g-2">
        <div class="col-12"><label class="form-label small" for="ctaEmail">Почта</label><input class="form-control" id="ctaEmail" type="email" placeholder="you@company.com"></div>
        <div class="col-12"><label class="form-label small" for="ctaTask">Задача</label><input class="form-control" id="ctaTask" type="text" placeholder="Например, обработка заявок с сайта"></div>
        <div class="col-12 d-grid"><button class="btn btn-dark" type="button">Отправить</button></div>
      </form>
    </div>
  </div>
</div>""",
  },
]
save('cta', 'Формы и призывы к действию', cta)

nav = [
  {
    "id": "nav-simple",
    "title": "Навигация: бренд, ссылки, действие",
    "source": {"label": "Bootstrap · Navbars", "url": f"{BS}/navbars/", "file": "navbars/index.html", "license": LIC},
    "notes": "Одна строка: бренд, 4 ссылки, кнопка действия. Липкая, с границей снизу.",
    "html": """<nav class="navbar navbar-expand-lg border-bottom bg-body">
  <div class="container">
    <a class="navbar-brand fw-semibold" href="#">SAPUN</a>
    <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#navMain"><span class="navbar-toggler-icon"></span></button>
    <div class="collapse navbar-collapse" id="navMain">
      <ul class="navbar-nav me-auto mb-2 mb-lg-0">
        <li class="nav-item"><a class="nav-link active" href="#">Услуги</a></li>
        <li class="nav-item"><a class="nav-link" href="#">Продукты</a></li>
        <li class="nav-item"><a class="nav-link" href="#">Процесс</a></li>
        <li class="nav-item"><a class="nav-link" href="#">О нас</a></li>
      </ul>
      <a href="#" class="btn btn-dark btn-sm px-3">Обсудить задачу</a>
    </div>
  </div>
</nav>""",
  },
  {
    "id": "footer-columns",
    "title": "Футер: колонки и правовая строка",
    "source": {"label": "Bootstrap · Footers", "url": f"{BS}/footers/", "file": "footers/index.html", "license": LIC},
    "notes": "Четыре колонки ссылок, бренд и описание слева, правовая строка внизу с разделителем.",
    "html": """<footer class="bg-body-tertiary border-top">
  <div class="container py-5">
    <div class="row g-4">
      <div class="col-lg-4">
        <div class="fw-semibold mb-2">SAPUN</div>
        <p class="text-secondary small mb-0">Автоматизация заявок, документов и сайтов для небольших команд.</p>
      </div>
      <div class="col-6 col-lg-2"><h3 class="h6 text-uppercase text-secondary small mb-2">Услуги</h3>
        <ul class="list-unstyled small mb-0"><li class="mb-1"><a class="link-secondary" href="#">Заявки</a></li><li class="mb-1"><a class="link-secondary" href="#">Документы</a></li><li><a class="link-secondary" href="#">Сайты</a></li></ul></div>
      <div class="col-6 col-lg-2"><h3 class="h6 text-uppercase text-secondary small mb-2">Компания</h3>
        <ul class="list-unstyled small mb-0"><li class="mb-1"><a class="link-secondary" href="#">О нас</a></li><li class="mb-1"><a class="link-secondary" href="#">Процесс</a></li><li><a class="link-secondary" href="#">Контакты</a></li></ul></div>
      <div class="col-6 col-lg-2"><h3 class="h6 text-uppercase text-secondary small mb-2">Документы</h3>
        <ul class="list-unstyled small mb-0"><li class="mb-1"><a class="link-secondary" href="#">Конфиденциальность</a></li><li><a class="link-secondary" href="#">Условия</a></li></ul></div>
      <div class="col-6 col-lg-2"><h3 class="h6 text-uppercase text-secondary small mb-2">Связь</h3>
        <ul class="list-unstyled small mb-0"><li class="mb-1"><a class="link-secondary" href="#">hello@sapun.net</a></li><li><a class="link-secondary" href="#">Telegram</a></li></ul></div>
    </div>
    <hr class="my-4">
    <div class="d-flex flex-wrap justify-content-between gap-2 small text-secondary"><span>© 2026 SAPUN</span><span>Грузия · ЕС · США</span></div>
  </div>
</footer>""",
  },
]
save('nav-footer', 'Навигация и футеры', nav)
