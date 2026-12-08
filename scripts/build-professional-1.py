import json, os, pathlib

BASE = pathlib.Path('/Users/oleg/Developer/sapun-studio-de/library/professional')
BS = 'https://github.com/twbs/bootstrap/blob/v5.3.3/site/content/docs/5.3/examples'
LIC = 'MIT'

def ph(label='изображение', cls=''):
    return (f'<div class="ratio ratio-16x9 border rounded-3 d-flex align-items-center justify-content-center" '
            f'style="background:repeating-linear-gradient(135deg,#f7f6f2 0 10px,#efece5 10px 20px)">'
            f'<span class="badge text-bg-light border text-secondary fw-normal">{label}</span></div>')

def save(name, title, variants):
    data = {'category': name, 'title': title, 'variants': variants}
    (BASE / f'{name}.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(name, len(variants))

heroes = [
  {
    "id": "hero-split",
    "title": "Заголовок слева, визуальный блок справа",
    "source": {"label": "Bootstrap · Heroes", "url": f"{BS}/heroes/", "file": "heroes/index.html", "license": LIC},
    "notes": "Двухколоночный первый экран: надзаголовок, H1, лид, два действия и визуальный блок. Заголовок ограничен по ширине, лид короче.",
    "html": """<div class="container col-xxl-8 px-4 py-5">
  <div class="row flex-lg-row-reverse align-items-center g-5 py-5">
    <div class="col-10 col-sm-8 col-lg-6 mx-auto">
      __PHOTO__
    </div>
    <div class="col-lg-6">
      <p class="text-uppercase text-secondary fw-semibold small mb-3" style="letter-spacing:.08em">Услуги</p>
      <h1 class="display-5 fw-semibold lh-1 mb-3">Автоматизируем заявки, КП и работу с клиентами.</h1>
      <p class="lead mb-4">Каждая услуга начинается с реального процесса, повторяющейся задачи и понятной границы: что делает система, а что остаётся за человеком.</p>
      <div class="d-grid gap-2 d-md-flex justify-content-md-start">
        <a href="#" class="btn btn-dark btn-lg px-4">Рассказать о задаче</a>
        <a href="#" class="btn btn-outline-secondary btn-lg px-4">Посмотреть ситуации</a>
      </div>
    </div>
  </div>
</div>""".replace('__PHOTO__', ph('визуальный блок 3:2')),
  },
  {
    "id": "hero-centered",
    "title": "Центрированный первый экран",
    "source": {"label": "Bootstrap · Heroes", "url": f"{BS}/heroes/", "file": "heroes/index.html", "license": LIC},
    "notes": "Один смысловой центр: бейдж, крупный заголовок, лид по центру и действия. Подходит, когда визуального материала нет.",
    "html": """<div class="container col-xxl-8 px-4 py-5 text-center">
  <div class="py-5">
    <span class="badge rounded-pill text-bg-light border mb-3">SAPUN · автоматизация</span>
    <h1 class="display-4 fw-semibold lh-1 mb-3 mx-auto" style="max-width:18ch">Порядок вместо ручной работы</h1>
    <p class="lead text-secondary mx-auto mb-4" style="max-width:62ch">Заявки, коммерческие предложения и напоминания в одной цепочке. Черновик готовит система, решение принимает человек.</p>
    <div class="d-flex gap-2 justify-content-center flex-wrap">
      <a href="#" class="btn btn-dark btn-lg px-4">Обсудить задачу</a>
      <a href="#" class="btn btn-outline-secondary btn-lg px-4">Как это работает</a>
    </div>
  </div>
</div>""",
  },
]
save('heroes', 'Первые экраны', heroes)

headings = [
  {
    "id": "heading-center",
    "title": "Надзаголовок, заголовок и лид по центру",
    "source": {"label": "Bootstrap · Headers", "url": f"{BS}/headers/", "file": "headers/index.html", "license": LIC},
    "notes": "Классическая шапка раздела: короткий надзаголовок, заголовок в две-три строки, пояснение уже заголовка.",
    "html": """<div class="container py-5 text-center">
  <p class="text-uppercase text-secondary fw-semibold small mb-2" style="letter-spacing:.08em">Как мы работаем</p>
  <h2 class="display-6 fw-semibold lh-sm mx-auto mb-3" style="max-width:22ch">Три этапа вместо длинной инструкции</h2>
  <p class="lead text-secondary mx-auto mb-0" style="max-width:58ch">Сначала разбираем процесс, затем показываем, где теряется время, и только потом предлагаем автоматизацию.</p>
</div>""",
  },
  {
    "id": "heading-aside",
    "title": "Заголовок слева, пояснение справа",
    "source": {"label": "Bootstrap · Headers", "url": f"{BS}/headers/", "file": "headers/index.html", "license": LIC},
    "notes": "Редакционная шапка: заголовок занимает левую колонку, пояснение — правую. Держит широкий контейнер без растянутой строки.",
    "html": """<div class="container py-5">
  <div class="row g-4 align-items-start">
    <div class="col-lg-5">
      <p class="text-uppercase text-secondary fw-semibold small mb-2" style="letter-spacing:.08em">Услуги</p>
      <h2 class="display-6 fw-semibold lh-sm mb-0">Начните с задачи, а не с технологии.</h2>
    </div>
    <div class="col-lg-6 offset-lg-1">
      <p class="lead text-secondary mb-0">Найдите задачу, которая отнимает время сейчас. Для каждой услуги показаны рабочая цепочка, практический результат и решения, которые остаются за человеком.</p>
    </div>
  </div>
</div>""",
  },
]
save('headings', 'Заголовки и поясняющие тексты', headings)

texts = [
  {
    "id": "text-measure",
    "title": "Текстовый блок одной меры",
    "source": {"label": "Bootstrap · Typography", "url": "https://getbootstrap.com/docs/5.3/content/typography/", "file": "docs/content/typography", "license": LIC},
    "notes": "Одна колонка чтения: лид, абзацы, список. Ширина ограничена содержанием, а не контейнером.",
    "html": """<div class="container py-5">
  <div class="row">
    <div class="col-lg-7">
      <h2 class="h1 fw-semibold mb-3">Что меняется в работе</h2>
      <p class="lead text-secondary">Автоматизация начинается не с инструмента, а с описания процесса: кто получает запрос, что делает дальше и где теряется время.</p>
      <p class="text-secondary">Мы разбираем одну повторяющуюся задачу и показываем, какую её часть можно передать системе. Остальное остаётся у команды — вместе с решением и ответственностью.</p>
      <ul class="text-secondary">
        <li>Один вход для заявок из разных каналов.</li>
        <li>Черновик документа собирается из данных заявки.</li>
        <li>Напоминания о следующем шаге вместо ручного контроля.</li>
      </ul>
    </div>
  </div>
</div>""",
  },
  {
    "id": "text-columns",
    "title": "Текст в две колонки",
    "source": {"label": "Bootstrap · Grid", "url": "https://getbootstrap.com/docs/5.3/layout/grid/", "file": "docs/layout/grid", "license": LIC},
    "notes": "Две колонки для длинного пояснения: лид на всю ширину, затем два потока текста. Экономит высоту раздела.",
    "html": """<div class="container py-5">
  <div class="row g-4">
    <div class="col-lg-9">
      <h2 class="h1 fw-semibold mb-3">Как проходит разбор процесса</h2>
      <p class="lead text-secondary mb-0">Мы смотрим на реальную работу, а не на схему из презентации: кто отвечает, что записывает и где повторяет одно и то же.</p>
    </div>
  </div>
  <div class="row g-4 mt-1">
    <div class="col-md-6">
      <h3 class="h5 fw-semibold">Что смотрим</h3>
      <p class="text-secondary mb-0">Каналы обращений, момент передачи задачи, хранение данных клиента и подготовку документов. Всё, что повторяется больше двух раз в неделю.</p>
    </div>
    <div class="col-md-6">
      <h3 class="h5 fw-semibold">Что получаете</h3>
      <p class="text-secondary mb-0">Список шагов, которые можно автоматизировать, оценку эффекта и понятный следующий шаг. Без внедрения «на всякий случай».</p>
    </div>
  </div>
</div>""",
  },
]
save('texts', 'Текстовые секции', texts)

media = [
  {
    "id": "media-right",
    "title": "Текст слева, изображение справа",
    "source": {"label": "Bootstrap · Features", "url": f"{BS}/features/", "file": "features/index.html", "license": LIC},
    "notes": "Классический featurette: текст в левой колонке, изображение в правой, вертикальное выравнивание по центру.",
    "html": """<div class="container py-5">
  <div class="row align-items-center g-4">
    <div class="col-lg-6">
      <p class="text-uppercase text-secondary fw-semibold small mb-2" style="letter-spacing:.08em">Рабочая цепочка</p>
      <h2 class="h1 fw-semibold mb-3">Сначала — понятная цепочка</h2>
      <p class="text-secondary mb-0">Разбираем один реальный процесс: как клиент обращается, что происходит дальше, где теряется время и что стоит автоматизировать первым.</p>
    </div>
    <div class="col-lg-6">__PHOTO__</div>
  </div>
</div>""".replace('__PHOTO__', ph('схема процесса')),
  },
  {
    "id": "media-left",
    "title": "Изображение слева, текст справа",
    "source": {"label": "Bootstrap · Features", "url": f"{BS}/features/", "file": "features/index.html", "license": LIC},
    "notes": "Тот же блок зеркально. Чередование сторон держит ритм, когда медиа-блоков несколько подряд.",
    "html": """<div class="container py-5">
  <div class="row align-items-center g-4">
    <div class="col-lg-6 order-lg-1">__PHOTO__</div>
    <div class="col-lg-6 order-lg-2">
      <h2 class="h1 fw-semibold mb-3">Черновик готовит система</h2>
      <p class="text-secondary mb-0">Данные из заявки превращаются в структуру документа. Менеджер проверяет, правит формулировки и отправляет — вместо копирования между окнами.</p>
    </div>
  </div>
</div>""".replace('__PHOTO__', ph('интерфейс')),
  },
]
save('media-text', 'Текст с изображениями', media)

cards = [
  {
    "id": "cards-grid",
    "title": "Сетка карточек 3 в ряд",
    "source": {"label": "Bootstrap · Album", "url": f"{BS}/album/", "file": "album/index.html", "license": LIC},
    "notes": "Карточки с изображением, заголовком, описанием и нижней строкой действий. Одинаковая анатомия у всех карточек.",
    "html": """<div class="container py-5">
  <div class="d-flex justify-content-between align-items-end mb-4">
    <h2 class="h1 fw-semibold mb-0">Готовые инструменты</h2>
    <a href="#" class="link-secondary small">Все услуги</a>
  </div>
  <div class="row row-cols-1 row-cols-sm-2 row-cols-md-3 g-3">
    __CARD1__
    __CARD2__
    __CARD3__
  </div>
</div>"""
      .replace('__CARD1__', """<div class="col"><div class="card h-100 shadow-sm">
        <div class="card-body"><p class="text-uppercase text-secondary small fw-semibold mb-2" style="letter-spacing:.06em">Заявки</p>
        <h3 class="h5 card-title">Обработка входящих</h3>
        <p class="card-text text-secondary">Сообщение превращается в заявку с деталями и следующим шагом.</p></div>
        <div class="card-footer bg-transparent d-flex justify-content-between align-items-center"><small class="text-secondary">5–10 дней</small><a href="#" class="link-dark small">Подробнее</a></div>
      </div></div>""")
      .replace('__CARD2__', """<div class="col"><div class="card h-100 shadow-sm">
        <div class="card-body"><p class="text-uppercase text-secondary small fw-semibold mb-2" style="letter-spacing:.06em">Документы</p>
        <h3 class="h5 card-title">Счета и КП</h3>
        <p class="card-text text-secondary">Черновик документа собирается из данных заявки.</p></div>
        <div class="card-footer bg-transparent d-flex justify-content-between align-items-center"><small class="text-secondary">1–2 недели</small><a href="#" class="link-dark small">Подробнее</a></div>
      </div></div>""")
      .replace('__CARD3__', """<div class="col"><div class="card h-100 shadow-sm">
        <div class="card-body"><p class="text-uppercase text-secondary small fw-semibold mb-2" style="letter-spacing:.06em">Сайт</p>
        <h3 class="h5 card-title">Сайт с обработкой заявок</h3>
        <p class="card-text text-secondary">Страницы и формы связаны с рабочей цепочкой.</p></div>
        <div class="card-footer bg-transparent d-flex justify-content-between align-items-center"><small class="text-secondary">3–4 недели</small><a href="#" class="link-dark small">Подробнее</a></div>
      </div></div>"""),
  },
  {
    "id": "cards-list",
    "title": "Список карточек строками",
    "source": {"label": "Bootstrap · List groups", "url": "https://getbootstrap.com/docs/5.3/components/list-group/", "file": "docs/components/list-group", "license": LIC},
    "notes": "Строки вместо плитки: заголовок слева, описание справа, разделители. Для длинных описаний и прайс-подобных списков.",
    "html": """<div class="container py-5">
  <h2 class="h1 fw-semibold mb-4">Выберите часть работы</h2>
  <div class="list-group list-group-flush border-top">
    <div class="list-group-item py-4 px-0">
      <div class="row g-3">
        <div class="col-md-4"><h3 class="h5 mb-0">Обработка входящих</h3></div>
        <div class="col-md-8"><p class="text-secondary mb-1">Сообщение клиента превращается в структурированную заявку: детали, следующий шаг и ответственный.</p><small class="text-secondary">5–10 дней · от 1 200 ₾</small></div>
      </div>
    </div>
    <div class="list-group-item py-4 px-0">
      <div class="row g-3">
        <div class="col-md-4"><h3 class="h5 mb-0">Счета и КП</h3></div>
        <div class="col-md-8"><p class="text-secondary mb-1">Черновик документа собирается из данных заявки, менеджер проверяет и отправляет.</p><small class="text-secondary">1–2 недели · от 1 800 ₾</small></div>
      </div>
    </div>
    <div class="list-group-item py-4 px-0">
      <div class="row g-3">
        <div class="col-md-4"><h3 class="h5 mb-0">Сайт с обработкой заявок</h3></div>
        <div class="col-md-8"><p class="text-secondary mb-1">Страницы, формы и рабочая цепочка в одном контуре.</p><small class="text-secondary">3–4 недели · от 4 500 ₾</small></div>
      </div>
    </div>
  </div>
</div>""",
  },
]
save('cards', 'Карточки услуг и продуктов', cards)
