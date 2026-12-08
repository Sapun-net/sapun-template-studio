"""Build the professional variants taken from full open-source templates.

Sources: HTML5 UP Editorial and Massively (CC BY 3.0), Start Bootstrap Modern
Business (MIT). Section markup follows each template; only the copy and the
images change.
"""
import json
import pathlib

BASE = pathlib.Path('/Users/oleg/Developer/sapun-studio-de/library/professional')
IMG = '/media/professional/assets'

EDITORIAL = {'collection': 'html5up-editorial', 'label': 'HTML5 UP · Editorial', 'url': 'https://html5up.net/editorial', 'file': 'editorial/index.html', 'license': 'CC BY 3.0'}
MASSIVELY = {'collection': 'html5up-massively', 'label': 'HTML5 UP · Massively', 'url': 'https://html5up.net/massively', 'file': 'massively/index.html', 'license': 'CC BY 3.0'}
STARTB = {'collection': 'startbootstrap-modern-business', 'label': 'Start Bootstrap · Modern Business', 'url': 'https://startbootstrap.com/theme/modern-business', 'file': 'dist/index.html', 'license': 'MIT'}


def load(name):
    p = BASE / f'{name}.json'
    return json.loads(p.read_text())


def save(name, data):
    (BASE / f'{name}.json').write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')


def add(category, variant):
    data = load(category)
    data['variants'] = [v for v in data['variants'] if v['id'] != variant['id']] + [variant]
    save(category, data)
    print(category, variant['id'])


# ---------------------------------------------------------------- heroes

add('heroes', {
    'id': 'ed-banner',
    'title': 'Редакционный первый экран: текст и портретное изображение',
    'source': {**EDITORIAL, 'file': 'editorial/index.html'},
    'style': 'editorial',
    'notes': 'Широкая колонка текста слева, крупное изображение справа во всю высоту блока. Крупный серифный заголовок, короткий лид, одна кнопка.',
    'html': f'''<section id="banner">
  <div class="content">
    <header>
      <h1>Автоматизация начинается<br />
      с процесса, а не с инструмента</h1>
      <p>Порядок вместо ручной работы</p>
    </header>
    <p>Разбираем одну повторяющуюся задачу и показываем, какую её часть можно передать системе. Черновик готовит система, решение принимает человек.</p>
    <ul class="actions">
      <li><a href="#" class="button big">Обсудить задачу</a></li>
    </ul>
  </div>
  <span class="image object">
    <img src="{IMG}/hero-room.jpg" alt="Операционный зал: рабочие места с мониторами" />
  </span>
</section>''',
})

add('heroes', {
    'id': 'mb-masthead',
    'title': 'Тёмный первый экран с изображением справа',
    'source': {**STARTB, 'file': 'dist/index.html'},
    'style': 'corporate',
    'notes': 'Тёмная полоса, крупный заголовок, лид, два действия и изображение справа. Изображение скрыто на узких экранах, текст центрируется.',
    'html': f'''<header class="bg-dark py-5">
  <div class="container px-5">
    <div class="row gx-5 align-items-center justify-content-center">
      <div class="col-lg-8 col-xl-7 col-xxl-6">
        <div class="my-5 text-center text-xl-start">
          <h1 class="display-5 fw-bolder text-white mb-2">Автоматизируем заявки, КП и работу с клиентами</h1>
          <p class="lead fw-normal text-white-50 mb-4">От первого сообщения до следующего шага: одна цепочка, понятная команде и клиенту.</p>
          <div class="d-grid gap-3 d-sm-flex justify-content-sm-center justify-content-xl-start">
            <a class="btn btn-primary btn-lg px-4 me-sm-3" href="#">Рассказать о задаче</a>
            <a class="btn btn-outline-light btn-lg px-4" href="#">Посмотреть услуги</a>
          </div>
        </div>
      </div>
      <div class="col-xl-5 col-xxl-6 d-none d-xl-block text-center"><img class="img-fluid rounded-3 my-5" src="{IMG}/showcase-kit.jpg" alt="Презентация продукта SAPUN" /></div>
    </div>
  </div>
</header>''',
})

add('heroes', {
    'id': 'massively-intro',
    'title': 'Крупный заголовок на всю ширину',
    'source': {**MASSIVELY, 'file': 'massively/index.html'},
    'style': 'bold',
    'notes': 'Крупный заголовок в две строки на фоне фотографии, лид и кнопка. Вся композиция держится на типографике и контрасте с фоном; фон — собственный материал SAPUN вместо фотографии шаблона.',
    'html': '''<div style="background-image:linear-gradient(rgba(12,14,16,.62),rgba(12,14,16,.62)),url('/media/professional/assets/hero-room.jpg');background-size:cover;background-position:center;background-repeat:no-repeat">
  <div id="intro">
    <h1>Порядок<br />
    вместо ручной работы</h1>
    <p>Заявки, коммерческие предложения и напоминания в одной цепочке.<br />
    Черновик готовит система, решение принимает человек.</p>
    <ul class="actions">
      <li><a href="#" class="button icon solid solo fa-arrow-down scrolly">Смотреть услуги</a></li>
    </ul>
  </div>
</div>''',
})

# ---------------------------------------------------------------- headings

add('headings', {
    'id': 'ed-major',
    'title': 'Заголовок с линией и лид под ним',
    'source': {**EDITORIAL, 'file': 'editorial/index.html'},
    'style': 'editorial',
    'notes': 'Классическая редакционная шапка: заголовок, подчёркнутый линией, и пояснение ограниченной ширины. Держит узкую меру чтения.',
    'html': '''<section>
  <header class="major">
    <h2>Три этапа вместо длинной инструкции</h2>
  </header>
  <p>Сначала разбираем процесс, затем показываем, где теряется время, и только потом предлагаем автоматизацию. Каждый этап заканчивается понятным результатом.</p>
</section>''',
})

add('headings', {
    'id': 'mb-heading',
    'title': 'Центрированный заголовок с лидом',
    'source': {**STARTB, 'file': 'dist/pricing.html'},
    'style': 'corporate',
    'notes': 'Центрированная шапка раздела: крупный заголовок и лид под ним. Простая иерархия без украшений.',
    'html': '''<section class="py-5">
  <div class="container px-5 my-5">
    <div class="text-center mb-5">
      <h1 class="fw-bolder">Как проходит работа</h1>
      <p class="lead fw-normal text-muted mb-0">От первой встречи до запуска — с понятным результатом на каждом шаге</p>
    </div>
  </div>
</section>''',
})

# ---------------------------------------------------------------- texts

add('texts', {
    'id': 'ed-text',
    'title': 'Текстовая секция с изображением и подзаголовками',
    'source': {**EDITORIAL, 'file': 'editorial/generic.html'},
    'style': 'editorial',
    'notes': 'Широкая мера чтения, изображение на всю ширину, разделители между смысловыми блоками. Для длинного объяснения.',
    'html': f'''<section>
  <header class="main">
    <h1>Что меняется в работе</h1>
  </header>
  <span class="image main"><img src="{IMG}/process.jpg" alt="Разбор процесса на встрече" /></span>
  <p>Автоматизация начинается не с инструмента, а с описания процесса: кто получает запрос, что делает дальше и где теряется время. Пока процесс не описан, любая система только ускоряет беспорядок.</p>
  <p>Мы разбираем одну повторяющуюся задачу и показываем, какую её часть можно передать системе. Остальное остаётся у команды — вместе с решением и ответственностью.</p>
  <hr class="major" />
  <h2>Где обычно теряется время</h2>
  <p>Заявка приходит в мессенджер, детали остаются в переписке, а следующий шаг держится в голове у менеджера. Через неделю никто не помнит, что обещали клиенту.</p>
  <p>Система фиксирует заявку, собирает детали и напоминает о следующем шаге. Решение по-прежнему принимает человек.</p>
</section>''',
})

add('texts', {
    'id': 'massively-post',
    'title': 'Текстовая секция с надзаголовком и действием',
    'source': {**MASSIVELY, 'file': 'massively/index.html'},
    'style': 'bold',
    'notes': 'Надзаголовок, крупный заголовок в две строки, лид и изображение под текстом. Одно действие внизу.',
    'html': f'''<article class="post featured">
  <header class="major">
    <span class="date">Услуги</span>
    <h2>Рабочая цепочка<br />
    от заявки до ответа</h2>
    <p>Разбираем один реальный процесс: как клиент обращается,<br />
    что происходит дальше и что стоит автоматизировать первым.</p>
  </header>
  <a href="#" class="image main"><img src="{IMG}/consultation.jpg" alt="Рабочая встреча по процессу" /></a>
  <ul class="actions special">
    <li><a href="#" class="button large">Как это работает</a></li>
  </ul>
</article>''',
})

add('texts', {
    'id': 'mb-features',
    'title': 'Заголовок слева, пояснения справа',
    'source': {**STARTB, 'file': 'dist/index.html'},
    'style': 'corporate',
    'notes': 'Крупный заголовок занимает левую колонку, справа — четыре коротких пояснения с иконками. Широкий контейнер без растянутой строки.',
    'html': '''<section class="py-5">
  <div class="container px-5 my-5">
    <div class="row gx-5">
      <div class="col-lg-4 mb-5 mb-lg-0"><h2 class="fw-bolder mb-0">Что меняется в работе команды</h2></div>
      <div class="col-lg-8">
        <div class="row gx-5 row-cols-1 row-cols-md-2">
          <div class="col mb-5 h-100">
            <div class="feature bg-primary bg-gradient text-white rounded-3 mb-3"><i class="bi bi-collection"></i></div>
            <h2 class="h5">Один вход для заявок</h2>
            <p class="mb-0">Сообщения из разных каналов попадают в одно место с деталями и ответственным.</p>
          </div>
          <div class="col mb-5 h-100">
            <div class="feature bg-primary bg-gradient text-white rounded-3 mb-3"><i class="bi bi-building"></i></div>
            <h2 class="h5">Черновик документа</h2>
            <p class="mb-0">Данные заявки превращаются в структуру КП или счёта, менеджер проверяет и отправляет.</p>
          </div>
          <div class="col mb-5 mb-md-0 h-100">
            <div class="feature bg-primary bg-gradient text-white rounded-3 mb-3"><i class="bi bi-toggles2"></i></div>
            <h2 class="h5">Напоминания о шаге</h2>
            <p class="mb-0">Следующее действие не держится в голове: система напоминает, человек решает.</p>
          </div>
          <div class="col h-100">
            <div class="feature bg-primary bg-gradient text-white rounded-3 mb-3"><i class="bi bi-toggles2"></i></div>
            <h2 class="h5">История переписки</h2>
            <p class="mb-0">Контекст сохраняется: что обещали, когда и чем закончилось.</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</section>''',
})

# ---------------------------------------------------------------- pricing

CARD = '''<div class="col-lg-6 col-xl-{col}">
  <div class="card mb-5 mb-xl-0 h-100">
    <div class="card-body p-{pad} d-flex flex-column">
      <div class="small text-uppercase fw-bold text-muted text-nowrap">{kicker}</div>
      <div class="mb-3"><span class="{price_cls} fw-bold text-nowrap">{price}</span></div>
      <ul class="list-unstyled mb-4">
        <li class="mb-2"><i class="bi bi-check text-primary"></i>{a}</li>
        <li class="mb-2"><i class="bi bi-check text-primary"></i>{b}</li>
        <li class="mb-2"><i class="bi bi-check text-primary"></i>{c}</li>
        <li class="mb-2 text-muted"><i class="bi bi-x"></i>{d}</li>
        <li class="text-muted"><i class="bi bi-x"></i>{e}</li>
      </ul>
      <div class="d-grid mt-auto"><a class="btn btn-outline-dark" href="#">{cta}</a></div>
    </div>
  </div>
</div>'''

TIERS = [
    ('Разбор', 'по запросу', 'Карта процесса', 'Три точки автоматизации', 'Оценка эффекта', 'Внедрение', 'Сопровождение', 'Начать'),
    ('Одна цепочка', 'по запросу', 'Схема и прототип', 'Одна рабочая цепочка', 'Обучение команды', 'Несколько цепочек', 'Сопровождение', 'Обсудить'),
    ('Несколько цепочек', 'по запросу', 'Архитектура', 'Интеграции', 'Запуск', '—', '—', 'Расчёт'),
    ('Сопровождение', 'по запросу', 'Поддержка цепочек', 'Обновления', 'Разбор инцидентов', 'Новые интеграции', 'Регламент', 'Связаться'),
]


def cards(cols, count, dense=False):
    out = []
    for kicker, price, a, b, c, d, e, cta in TIERS[:count]:
        out.append(CARD.format(col=cols, kicker=kicker, price=price, a=a, b=b, c=c, d=d, e=e, cta=cta,
                               pad='4' if dense else '5',
                               price_cls='fs-2' if dense else 'display-6'))
    return '\n'.join(out)


def pricing(three):
    gutter = 'gx-5' if three else 'gx-3'
    return f'''<section class="bg-light py-5">
  <div class="container px-4 my-5">
    <div class="text-center mb-5">
      <h1 class="fw-bolder">Форматы работы</h1>
      <p class="lead fw-normal text-muted mb-0">Стоимость и условия обсуждаются после разбора процесса</p>
    </div>
    <div class="row {gutter} justify-content-center align-items-stretch">
{cards('4' if three else '3', 3 if three else 4, dense=not three)}
    </div>
  </div>
</section>'''


add('pricing', {
    'id': 'mb-pricing',
    'title': 'Три тарифа в карточках',
    'source': {**STARTB, 'file': 'dist/pricing.html'},
    'style': 'corporate',
    'notes': 'Карточки с надзаголовком, крупной стоимостью, списком возможностей и кнопкой. Стоимость не публикуется: вместо суммы — «по запросу», условия обсуждаются после разбора.',
    'html': pricing(True),
})

add('pricing', {
    'id': 'mb-pricing-four',
    'title': 'Четыре тарифа в одном ряду',
    'source': {**STARTB, 'file': 'dist/pricing.html'},
    'style': 'corporate',
    'notes': 'Четыре карточки в одном ряду на широком экране, по две на планшете и по одной на мобильном. Композиция карточек сохранена, ряд расширен до четырёх колонок по требованию владельца.',
    'html': pricing(False),
})
