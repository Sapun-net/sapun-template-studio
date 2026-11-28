import { hostOf } from './util.js';

const LANG_WORDS = [
  [/русск|russian|\bru\b/i, 'ru', 'Русский'],
  [/англ|english|\ben\b/i, 'en', 'English'],
  [/грузин|georgian|kartvel|ქართული/i, 'ka', 'ქართული'],
  [/немец|german|deutsch/i, 'de', 'Deutsch'],
  [/француз|french|français/i, 'fr', 'Français'],
  [/турец|turkish|türkçe/i, 'tr', 'Türkçe'],
  [/армян|armenian/i, 'hy', 'Հայերեն'],
  [/араб|arabic/i, 'ar', 'العربية'],
];

const SITE_TYPES = [
  { type: 'ecommerce', re: /магазин|интернет-магазин|товар|корзин|каталог|витрин|shop|store|e-?commerce|storefront|product/i, label: 'Интернет-магазин' },
  { type: 'marketplace', re: /маркетплейс|marketplace|multi-?vendor/i, label: 'Маркетплейс' },
  { type: 'corporate', re: /корпоратив|компани|услуг|business|corporate|company|agency|агентств/i, label: 'Корпоративный сайт' },
  { type: 'landing', re: /лендинг|landing|одностранич|promo|промо/i, label: 'Лендинг' },
  { type: 'portfolio', re: /портфолио|portfolio|фотограф|photographer/i, label: 'Портфолио' },
  { type: 'blog', re: /блог|blog|журнал|magazine|новост/i, label: 'Блог / медиа' },
  { type: 'saas', re: /\bsaas\b|dashboard|дашборд|приложени|app product/i, label: 'SaaS / продукт' },
];

const BUSINESS_TYPES = [
  { key: 'electronics', re: /бытов(ая|ой|ую)?\s*техник|электроник|техник[аи]|appliance|electronics|gadget/i, label: 'Бытовая техника и электроника' },
  { key: 'clothing', re: /одежд|модн|бутик|fashion|clothing|apparel|boutique/i, label: 'Одежда и мода' },
  { key: 'furniture', re: /мебел|furniture|interior|интерьер/i, label: 'Мебель и интерьер' },
  { key: 'food', re: /ресторан|кафе|еда|продукт|food|restaurant|cafe|grocery|bakery/i, label: 'Еда и HoReCa' },
  { key: 'auto', re: /авто|машин|auto|car|vehicle/i, label: 'Авто' },
  { key: 'beauty', re: /косметик|красот|салон|beauty|cosmetic|salon|spa/i, label: 'Красота и здоровье' },
  { key: 'realestate', re: /недвижим|квартир|real estate|property|realtor/i, label: 'Недвижимость' },
  { key: 'construction', re: /строитель|ремонт|construction|renovation|contractor/i, label: 'Строительство и ремонт' },
  { key: 'travel', re: /туризм|путешеств|отель|travel|hotel|tour/i, label: 'Туризм' },
  { key: 'services', re: /услуг|service|клиник|clinic|юрид|legal|консалт|consult/i, label: 'Услуги' },
];

const FEATURES = [
  { key: 'catalogue', re: /каталог|catalog|категори|category|product listing/i, label: 'Каталог товаров', pages: ['catalogue'] },
  { key: 'search', re: /поиск|search|найти/i, label: 'Поиск', pages: [] },
  { key: 'filters', re: /фильтр|filter|сортиров|sort/i, label: 'Фильтры и сортировка', pages: [] },
  { key: 'product_cards', re: /карточк|product card|товарн/i, label: 'Карточки товаров', pages: ['product'] },
  { key: 'product_page', re: /карточка товара|product page|страниц[аы] товар|product detail/i, label: 'Страница товара', pages: ['product'] },
  { key: 'cart', re: /корзин|cart|basket/i, label: 'Корзина', pages: ['cart'] },
  { key: 'checkout', re: /оформлен|checkout|оплат|payment|заказ/i, label: 'Оформление заказа', pages: ['checkout'] },
  { key: 'reservation', re: /резерв|бронир|reservation|booking|наличи/i, label: 'Резерв / запрос наличия', pages: [] },
  { key: 'wishlist', re: /избранн|wishlist|favorite/i, label: 'Избранное', pages: [] },
  { key: 'reviews', re: /отзыв|review|рейтинг|rating/i, label: 'Отзывы и рейтинги', pages: [] },
  { key: 'i18n', re: /язык|language|локализац|multilingual|мультиязыч/i, label: 'Мультиязычность', pages: [] },
  { key: 'admin', re: /админ|admin|панель управлен|dashboard/i, label: 'Админ-панель', pages: ['admin'] },
  { key: 'blog', re: /блог|blog|новост|news/i, label: 'Блог / новости', pages: ['blog'] },
  { key: 'contact', re: /контакт|contact|связаться|форма/i, label: 'Контакты и форма', pages: ['contact'] },
  { key: 'about', re: /о нас|about|компани/i, label: 'О компании', pages: ['about'] },
  { key: 'auth', re: /регистрац|вход|login|auth|аккаунт/i, label: 'Аккаунты / вход', pages: ['auth'] },
];

const STYLES = [
  { key: 'modern', re: /современ|modern|актуальн/i, label: 'Современный' },
  { key: 'minimal', re: /минимал|minimal|чист|лаконич/i, label: 'Минималистичный' },
  { key: 'premium', re: /премиум|premium|luxury|элитн|дорог/i, label: 'Премиальный' },
  { key: 'bold', re: /ярк|bold|выразительн|смел/i, label: 'Выразительный' },
  { key: 'warm', re: /уютн|тепл|warm|натуральн/i, label: 'Тёплый / натуральный' },
  { key: 'corporate', re: /строг|делов|corporate|professional|профессиональн/i, label: 'Деловой' },
];

function detectLanguages(text) {
  const found = [];
  for (const [re, code, label] of LANG_WORDS) {
    if (re.test(text)) found.push({ code, label });
  }
  const unique = [...new Map(found.map((l) => [l.code, l])).values()];
  if (!unique.length) return [{ code: 'ru', label: 'Русский' }];
  return unique;
}

export function parseBrief(text) {
  const t = String(text || '').trim();
  const siteType = SITE_TYPES.find((s) => s.re.test(t)) || { type: 'corporate', label: 'Корпоративный сайт' };
  const business = BUSINESS_TYPES.find((b) => b.re.test(t)) || { key: 'general', label: 'Общий бизнес' };
  const features = FEATURES.filter((f) => f.re.test(t)).map((f) => ({ key: f.key, label: f.label }));
  const styles = STYLES.filter((s) => s.re.test(t)).map((s) => ({ key: s.key, label: s.label }));
  const languages = detectLanguages(t);

  const pageSet = new Set(['home']);
  if (siteType.type === 'ecommerce' || siteType.type === 'marketplace') {
    ['catalogue', 'product', 'cart'].forEach((p) => pageSet.add(p));
  }
  for (const f of features) for (const p of f.pages || []) pageSet.add(p);
  if (!pageSet.has('contact')) pageSet.add('contact');
  if (siteType.type !== 'ecommerce' && siteType.type !== 'marketplace' && /компани|about|о нас/i.test(t)) pageSet.add('about');

  const audience = (() => {
    if (/b2b|оптов|дилер|бизнес-клиент/i.test(t)) return 'B2B-клиенты и профессиональные покупатели';
    if (siteType.type === 'ecommerce') return 'Частные покупатели, которые выбирают товары онлайн';
    if (siteType.type === 'corporate') return 'Потенциальные клиенты и партнёры компании';
    return 'Посетители сайта, заинтересованные в продукте';
  })();

  const constraints = [
    'Только бесплатные шаблоны, исходный код и лицензии, разрешающие коммерческое использование.',
    'Не покупать платные шаблоны, подписки, API и обязательные сервисы.',
    'Не изменять существующий клиентский сайт до выбора и утверждения шаблона.',
  ];
  if (/ktm/i.test(t)) constraints.push('Не менять текущий production-сайт клиента и не запускать редизайн до решения владельца.');

  const searchKeywords = [...new Set([
    business.key === 'electronics' ? 'electronics' : business.key,
    ...(siteType.type === 'ecommerce' ? ['ecommerce', 'storefront', 'shop'] : []),
    ...(features.some((f) => f.key === 'catalogue') ? ['catalog'] : []),
    ...(features.some((f) => f.key === 'cart') ? ['cart'] : []),
    ...(styles.some((s) => s.key === 'minimal') ? ['minimal'] : []),
    ...(styles.some((s) => s.key === 'modern') ? ['modern'] : []),
  ])].filter((k) => k && k !== 'general');

  const templatemoTags = [...new Set([
    ...(siteType.type === 'ecommerce' ? ['ecommerce', 'shop', 'store', 'catalog'] : []),
    ...(business.key === 'fashion' ? ['clothing'] : []),
    ...(business.key === 'food' ? ['restaurant', 'cafe'] : []),
    ...(siteType.type === 'corporate' ? ['business', 'corporate'] : []),
    ...(siteType.type === 'portfolio' ? ['portfolio'] : []),
    ...(styles.some((s) => s.key === 'minimal') ? ['minimal'] : []),
  ])];

  return {
    version: 1,
    source_text: t,
    site_type: siteType.type,
    site_type_label: siteType.label,
    business_type: business.key,
    business_type_label: business.label,
    audience,
    pages: [...pageSet],
    features,
    languages,
    style: styles.length ? styles : [{ key: 'modern', label: 'Современный' }],
    constraints,
    search_keywords: searchKeywords,
    templatemo_tags: templatemoTags,
    wants_ecommerce: siteType.type === 'ecommerce' || siteType.type === 'marketplace',
    summary: [
      siteType.label,
      business.label,
      `${features.length} функций`,
      languages.map((l) => l.label).join(', '),
      styles.map((s) => s.label).join(', '),
    ].filter(Boolean).join(' · '),
  };
}

export function scoreCandidate(c, brief) {
  let score = 0;
  const hay = `${c.name} ${c.description} ${(c.tags || []).join(' ')} ${c.stack || ''}`.toLowerCase();
  for (const k of brief.search_keywords || []) {
    if (k && hay.includes(String(k).toLowerCase())) score += 6;
  }
  const pageCoverage = (brief.pages || []).filter((p) => (c.pages || []).includes(p)).length;
  score += pageCoverage * 3;
  if (c.license_class === 'permissive') score += 6;
  else if (c.license_class === 'weak-copyleft') score += 3;
  else if (c.license_class === 'strong-copyleft') score += 0;
  else score -= 4;
  if (c.demo_url) score += 6;
  if ((c.detected || []).includes('search')) score += 2;
  if ((c.detected || []).includes('filters')) score += 2;
  score += Math.min(8, Math.log10((c.stars || 0) + 1) * 2.2);
  if (hostOf(c.demo_url) && hostOf(c.repo_url) && hostOf(c.demo_url) === hostOf(c.repo_url)) score += 1;
  return Math.round(Math.max(0, Math.min(100, score)));
}
