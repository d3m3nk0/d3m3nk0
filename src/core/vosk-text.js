'use strict';

/**
 * Текст → вход модели Vosk TTS: слова вместо цифр и латиницы, фонемы по словарю
 * модели, знаки препинания отдельными потоками. Чистые функции без нейросети:
 * её запускает tts-worker.js.
 */

/* ------------------------------ числа словами ------------------------------ */

const UNITS = ['ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'одиннадцать', 'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать', 'девятнадцать'];
const TENS = ['', '', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто'];
const HUNDREDS = ['', 'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот'];
const SCALES = [null, ['тысяча', 'тысячи', 'тысяч'], ['миллион', 'миллиона', 'миллионов'], ['миллиард', 'миллиарда', 'миллиардов']];

/** Форма слова после числа: 1 файл, 2 файла, 5 файлов. */
function plural(n, [one, few, many]) {
  const d = n % 100;
  if (d > 10 && d < 20) return many;
  if (d % 10 === 1) return one;
  return d % 10 > 1 && d % 10 < 5 ? few : many;
}

/** Целое до 12 цифр словами; gender: 'm' | 'f' | 'n' — для «один» и «два». */
function numberWords(digits, gender = 'm') {
  // Ведущие нули значат код, а не число; длинное число тоже читаем по цифре.
  if (digits.length > 12 || /^0\d/.test(digits)) return [...digits].map((d) => UNITS[d]).join(' ');
  let n = Number(digits);
  if (!n) return UNITS[0];
  const out = [];
  for (let scale = 0; n; scale++, n = Math.floor(n / 1000)) {
    const part = n % 1000;
    if (!part) continue;
    const g = scale === 1 ? 'f' : scale ? 'm' : gender;
    const words = [HUNDREDS[Math.floor(part / 100)]];
    let rest = part % 100;
    if (rest >= 20) {
      words.push(TENS[Math.floor(rest / 10)]);
      rest %= 10;
    }
    if (rest === 1) words.push({ m: 'один', f: 'одна', n: 'одно' }[g]);
    else if (rest === 2) words.push(g === 'f' ? 'две' : 'два');
    else if (rest) words.push(UNITS[rest]);
    if (scale) words.push(plural(part, SCALES[scale]));
    out.unshift(words.filter(Boolean).join(' '));
  }
  return out.join(' ');
}

// Слова после числа, которые к нему не относятся: «от 1 до 5», «2 и 3», «1.5» («один точка пять»).
const NOT_COUNTED = new Set('точка запятая а и или да но на за до по для при я мы вы они не ни бы же то что это если уже еще ещё только можно нужно когда тогда где после около'.split(' '));
const SOFT_FEMININE = /(?:ность|часть|область|запись|подпись|модель|сеть|цель|роль|связь)$/;

/** Род по следующему слову: «1 ошибка» → одна, «2 ошибки» → две, «2 файла» → два. */
function genderBefore(digits, next) {
  if (NOT_COUNTED.has(next)) return 'm';
  if (/1$/.test(digits)) return /мя$/.test(next) ? 'n' : /[ая]$/.test(next) || SOFT_FEMININE.test(next) ? 'f' : /[ое]$/.test(next) ? 'n' : 'm';
  return /2$/.test(digits) && /(?:[иы]|[иы]е)$/.test(next) && next !== 'пути' ? 'f' : 'm';
}

/* ----------------------------- даты и порядковые ---------------------------- */

// Основы порядковых: 0–19, десятки, сотни. Окончание добавляет ordinal().
const ORDINALS = ['', 'перв', 'втор', 'трет', 'четверт', 'пят', 'шест', 'седьм', 'восьм', 'девят', 'десят', 'одиннадцат', 'двенадцат', 'тринадцат', 'четырнадцат', 'пятнадцат', 'шестнадцат', 'семнадцат', 'восемнадцат', 'девятнадцат'];
const ORDINAL_TENS = ['', '', 'двадцат', 'тридцат', 'сороков', 'пятидесят', 'шестидесят', 'семидесят', 'восьмидесят', 'девяност'];
const ORDINAL_HUNDREDS = ['', 'сот', 'двухсот', 'трёхсот', 'четырёхсот', 'пятисот', 'шестисот', 'семисот', 'восьмисот', 'девятисот'];
const ORDINAL_THOUSANDS = ['', 'тысячн', 'двухтысячн', 'трёхтысячн', 'четырёхтысячн', 'пятитысячн', 'шеститысячн', 'семитысячн', 'восьмитысячн', 'девятитысячн'];
const THIRD = { ый: 'ий', ая: 'ья', ое: 'ье', ую: 'ью', ого: 'ьего', ому: 'ьему', ом: 'ьем', ым: 'ьим', ых: 'ьих', ые: 'ьи' };

/** Порядковое от 1 до 9999 с окончанием слова «новый»: (21, 'ого') → двадцать первого. */
function ordinal(n, ending) {
  const rest = n % 100;
  const [last, stem] = rest && rest < 20 ? [rest, ORDINALS[rest]]
    : rest % 10 ? [rest % 10, ORDINALS[rest % 10]]
      : rest ? [rest, ORDINAL_TENS[rest / 10]]
        : n % 1000 ? [n % 1000, ORDINAL_HUNDREDS[(n % 1000) / 100]] : [n, ORDINAL_THOUSANDS[n / 1000]];
  const end = last === 3 ? THIRD[ending] : ending === 'ый' && [2, 6, 7, 8, 40].includes(last) ? 'ой' : ending;
  const before = n - last ? `${numberWords(String(n - last)).replace(/^одна (?=тысяча)/, '')} ` : '';
  return before + stem + end;
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const DAY_MONTH = new RegExp(`(?:(?<![а-яё])(сегодня|завтра|вчера|на|по|к)\\s+)?(?<![\\d.,:])(?:(\\d\\d?)\\s?[-–—]\\s?)?(\\d\\d?)\\s+(?=(?:${MONTHS.join('|')})(?![а-яё]))`, 'gi');
const YEAR_ENDING = { год: 'ый', года: 'ого', году: 'ом', годом: 'ым' };
// Окончание через дефис: 1-й, 2-я, 5-го.
const SUFFIXES = { й: 'ый', ый: 'ый', ий: 'ый', ой: 'ый', я: 'ая', ая: 'ая', е: 'ое', ое: 'ое', го: 'ого', ого: 'ого', му: 'ому', ому: 'ому', м: 'ом', ом: 'ом', ю: 'ую', ую: 'ую', х: 'ых', ых: 'ых' };
const isDay = (d) => d >= 1 && d <= 31;

/** Даты, годы и «1-й» — порядковыми числительными; остальные числа не трогает. */
function dates(text) {
  const full = (all, d, m, y) => (isDay(d) && MONTHS[m - 1] ? `${ordinal(Number(d), 'ого')} ${MONTHS[m - 1]} ${ordinal(Number(y), 'ого')} года` : all);
  return text
    .replace(/(?<![\w.,-])(\d\d?)\.(\d\d?)\.((?:19|20)\d\d)(?:\s*(?:года|г(?=\.\s*$|\.\s+[А-ЯЁA-Z])|г\.))?(?![\w-]|[.,]\d)/g, full) // точка «г.» в конце фразы — и её конец
    .replace(/(?<![\w.,-])((?:19|20)\d\d)-(\d\d)-(\d\d)(?![\w-]|[.,]\d)/g, (all, y, m, d) => full(all, d, m, y))
    .replace(DAY_MONTH, (all, word, first, day) => {
      if (!isDay(day) || (first && !isDay(first))) return all;
      const ending = !word ? 'ого' : /^к$/i.test(word) ? 'ому' : 'ое'; // «1 января вышла» — первого, «на 1 января» — первое
      return `${word ? `${word} ` : ''}${first ? `${ordinal(Number(first), ending)} - ` : ''}${ordinal(Number(day), ending)} `;
    })
    .replace(/(?<![\d.,])((?:1[5-9]|20)\d\d)\s+(год(?:а|у|ом)?)(?![а-яё])/gi, (_m, y, word) => `${ordinal(Number(y), YEAR_ENDING[word.toLowerCase()])} ${word}`)
    .replace(/(?<![а-яёА-ЯЁ])([вВ]\s+)?(?<![\d.,])((?:1[5-9]|20)\d\d)\s?г(?:(?=\.\s*$|\.\s+[А-ЯЁA-Z])|\.)/g, (_m, at, y) => `${at || ''}${ordinal(Number(y), at ? 'ом' : 'ого')} ${at ? 'году' : 'года'}`)
    .replace(/(?<![\d.,-])(\d{1,4})-([а-яё]{1,3})(?![а-яё-])/gi, (all, d, suffix) => {
      const n = Number(d);
      const s = suffix.toLowerCase();
      if (!n || d[0] === '0' || !Object.hasOwn(SUFFIXES, s)) return all;
      if (s === 'х' && n > 1 && n < 5) return ['двух', 'трёх', 'четырёх'][n - 2];
      return ordinal(n, s === 'е' && n > 10 && n % 10 === 0 ? 'ые' : SUFFIXES[s]); // 90-е — девяностые
    });
}

/* --------------------------------- латиница -------------------------------- */

// Частые слова программиста; «+» — перед ударной гласной.
const LATIN = {
  api: 'эй пи +ай', app: '+эп', bash: 'б+эш', chrome: 'хр+ом', claude: 'кл+од', code: 'к+од', commit: 'комм+ит', config: 'к+онфиг',
  css: 'си эс +эс', ctrl: 'к+онтрол', alt: '+альт', shift: 'ш+ифт', user: '+юзер', name: 'н+ейм', d3m3nk0: 'дем+енко', docker: 'д+окер', electron: 'эл+ектрон', email: 'им+ейл', error: '+эррор', file: 'ф+айл',
  git: 'г+ит', github: 'гитх+аб', google: 'г+угл', html: 'аш ти эм +эль', http: 'аш ти ти п+и', https: 'аш ти ти пи +эс', id: 'ай д+и',
  install: 'инст+ол', java: 'дж+ава', javascript: 'джаваскр+ипт', js: 'джей +эс', json: 'джейс+он', linux: 'л+инукс', main: 'м+ейн',
  markdown: 'маркд+аун', merge: 'м+ёрдж', microsoft: 'майкрос+офт', model: 'м+одел', node: 'н+оуд', ok: 'ок+ей', pdf: 'пэ дэ +эф',
  powershell: 'пауэрш+елл', pull: 'п+ул', push: 'п+уш', python: 'п+айтон', readme: 'р+идми', release: 'рел+из', run: 'р+ан',
  server: 'с+ервер', start: 'ст+арт', test: 'т+ест', update: 'апд+ейт', usb: 'ю эс б+и', web: 'в+эб', wifi: 'вай ф+ай', windows: 'в+индоус',
};
const LETTERS = {
  a: 'эй', b: 'би', c: 'си', d: 'ди', e: 'и', f: 'эф', g: 'джи', h: 'эйч', i: 'ай', j: 'джей', k: 'кей', l: 'эль', m: 'эм',
  n: 'эн', o: 'оу', p: 'пи', q: 'кью', r: 'ар', s: 'эс', t: 'ти', u: 'ю', v: 'ви', w: 'дабл ю', x: 'икс', y: 'уай', z: 'зет',
};
const PAIRS = [
  [/tion/g, 'шен'], [/sch|sh/g, 'ш'], [/tch|ch/g, 'ч'], [/th/g, 'т'], [/ph/g, 'ф'], [/ck/g, 'к'], [/qu/g, 'кв'], [/wh/g, 'в'],
  [/oo|ou/g, 'у'], [/ee|ea/g, 'и'], [/ai|ay|ei|ey/g, 'ей'], [/c(?=[eiy])/g, 'с'], [/j/g, 'дж'], [/x/g, 'кс'], [/^y/, 'й'], [/^e/, 'э'],
];
const SINGLE = { a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', k: 'к', l: 'л', m: 'м', n: 'н', o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', y: 'и', z: 'з' };

/** Английское слово русскими буквами: точного чтения нет, зато слово слышно. */
function latinWord(word) {
  const w = word.toLowerCase();
  if (Object.hasOwn(LATIN, w)) return LATIN[w];
  if (w.length === 1 || !/[aeiouy]/.test(w) || (word === word.toUpperCase() && word.length <= 4)) return [...w].map((c) => LETTERS[c]).join(' ');
  let out = w.length > 3 ? w.replace(/([^aeiouy])e$/, '$1') : w;
  for (const [from, to] of PAIRS) out = out.replace(from, to);
  return out.replace(/[a-z]/g, (c) => SINGLE[c]).replace(/[аеиоуэ]/, '+$&');
}

/* ------------------------------- нормализация ------------------------------ */

const SYMBOLS = { '№': 'номер', '+': 'плюс', '=': 'равно', '&': 'и', '€': 'евро', '$': 'долларов', '₽': 'рублей', '°': 'градусов', '×': 'на', '@': 'собака', '<': 'меньше', '>': 'больше', '≈': 'примерно', '→': '-' };
const PERCENT = ['процент', 'процента', 'процентов'];
const UNITS_OF = {
  '%': PERCENT,
  КБ: ['килобайт', 'килобайта', 'килобайт'], МБ: ['мегабайт', 'мегабайта', 'мегабайт'], ГБ: ['гигабайт', 'гигабайта', 'гигабайт'], ТБ: ['терабайт', 'терабайта', 'терабайт'],
  мс: ['миллисекунда', 'миллисекунды', 'миллисекунд'], '°C': ['градус', 'градуса', 'градусов'], '°': ['градус', 'градуса', 'градусов'],
  $: ['доллар', 'доллара', 'долларов'], '₽': ['рубль', 'рубля', 'рублей'], '€': ['евро', 'евро', 'евро'],
};
// Сокращения после числа. «г» и «с» не трогаем: это и граммы, и год, и предлог.
const SHORT_UNITS = {
  тыс: ['тысяча', 'тысячи', 'тысяч'], млн: ['миллион', 'миллиона', 'миллионов'], млрд: ['миллиард', 'миллиарда', 'миллиардов'],
  кг: ['килограмм', 'килограмма', 'килограммов'], км: ['километр', 'километра', 'километров'], м: ['метр', 'метра', 'метров'], см: ['сантиметр', 'сантиметра', 'сантиметров'], мм: ['миллиметр', 'миллиметра', 'миллиметров'],
  ч: ['час', 'часа', 'часов'], мин: ['минута', 'минуты', 'минут'], сек: ['секунда', 'секунды', 'секунд'], руб: UNITS_OF['₽'],
};
const PER = { с: 'в секунду', сек: 'в секунду', мин: 'в минуту', ч: 'в час' };
const formOf = (num, forms) => (/[.,]/.test(num) ? forms[1] : plural(Number(num), forms));

// Точка сокращения — пауза, только если на ней кончается фраза.
const DOT = '(?:(?=\\.\\s*$|\\.\\s+[А-ЯЁA-Z])|\\.)';
const SHORT_UNIT = `(${Object.keys(SHORT_UNITS).join('|')})(?![а-яёА-ЯЁ])(?:${DOT}|)`;
const ABBREVIATIONS = [
  ['и\\s+т\\.\\s?д', 'и так далее'], ['и\\s+т\\.\\s?п', 'и тому подобное'], ['и\\s+др', 'и другие'],
  ['т\\.\\s?е', 'то есть'], ['т\\.\\s?к', 'так как'], ['напр', 'например'], ['см', 'смотри'], ['стр(?=\\.\\s*\\d)', 'страница'],
].map(([from, to]) => [new RegExp(`(?<![а-яёА-ЯЁ\\d.]|\\d\\s)${from.replace(/^[а-я]/, (c) => `[${c}${c.toUpperCase()}]`)}${DOT}`, 'g'), to]);

/** «т. е.», «5 мин», «10 км/ч», «$100» — полными словами. */
function shortWords(text) {
  let out = text;
  for (const [from, to] of ABBREVIATIONS) out = out.replace(from, to);
  return out
    .replace(/(?<=\d\s?(?:[кмг]?м|[КМГТ]?Б|[КМГТ]?бит))\/(сек|с|мин|ч)(?![а-яё])/gi, (_m, unit) => ` ${PER[unit.toLowerCase()]}`)
    .replace(/([$€₽])\s?(\d+(?:[.,]\d+)?)(?![.,]?\d)(?:\s?(тыс|млн|млрд)(?![а-яё])\.?)?/g, (_m, sign, num, scale) => (scale ? `${num} ${formOf(num, SHORT_UNITS[scale])} ${UNITS_OF[sign][2]}` : `${num} ${formOf(num, UNITS_OF[sign])}`))
    .replace(new RegExp(`(?<![\\d.,])((?:\\d+[.,])?\\d+)\\s?${SHORT_UNIT}`, 'g'), (_m, num, unit) => `${num} ${formOf(num, SHORT_UNITS[unit])}`)
    .replace(new RegExp(`(?<=\\d (?:тысяч|миллион|миллиард)[а-я]*\\s)${SHORT_UNIT}`, 'g'), (_m, unit) => SHORT_UNITS[unit][2]); // 5 млн руб.
}

/** Только то, что модель умеет прочитать: кириллица, «+» ударения и знаки препинания. */
function normalize(text) {
  return dates(String(text))
    .replace(/([аеиоуыэюя])\u0301/gi, '\u0001$1') // за́мок: ударение автора
    .replace(/[À-ɏ]/g, (c) => c.normalize('NFD')[0]) // é → e
    .replace(/[«»“”„]/g, '"')
    .replace(/…/g, '...')
    .replace(/(^|[\s(])[-−–](?=\d)/g, '$1минус ')
    .replace(/(\d)\s?[–—-]\s?(?=\d)/g, '$1 - ')
    .replace(/[–—−]/g, '-')
    .replace(/(?<![\d.,])(\d{1,3})((?:[ \u00a0\u202f]\d{3})+)(?![\d.,]?\d)/g, (_m, a, b) => a + b.replace(/\D/g, '')) // 32 000
    .replace(/[a-z0-9]+/gi, (w) => (/\d/.test(w) && Object.hasOwn(LATIN, w.toLowerCase()) ? ` ${LATIN[w.toLowerCase()].replace(/\+/g, '\u0001')} ` : w))
    .replace(/^[^]*$/, shortWords)
    .replace(/((?:\d+[.,])?\d+)\s*(%|[КМГТ]Б(?![а-яё])|мс(?![а-яё])|°(?:[CС](?![а-яё]))?|[$€₽])/gi, (all, num, unit) => {
      const forms = UNITS_OF[unit] || UNITS_OF[unit.toUpperCase().replace('С', 'C')] || UNITS_OF[unit.toLowerCase()]; // «°С» пишут и кириллицей
      return forms ? `${num} ${formOf(num, forms)}` : all;
    })
    .replace(/(\d)\.(?=\d)/g, '$1 точка ')
    .replace(/(\d),(?=\d)/g, '$1 запятая ')
    .replace(/(\d):(?=\d)/g, '$1 ')
    .replace(/(\d+)(?=(\s*)([а-яё]*))/gi, (_m, d, _s, next) => ` ${numberWords(d, genderBefore(d, next.toLowerCase()))} `)
    .replace(/[№+=&€$₽°×@<>≈→%]/g, (c) => ` ${SYMBOLS[c] || 'процентов'} `)
    .replace(/([a-z])([A-Z])/g, '$1 $2') // camelCase
    .replace(/[a-z]+/gi, (w) => ` ${latinWord(w).replace(/\+/g, '\u0001')} `)
    .replace(/([а-яё])[./](?=[а-яё])/gi, '$1 ') // пути и расширения
    .replace(/[^а-яё\u0001 ,.?!;:"()-]/gi, ' ')
    .replace(/\u0001/g, '+')
    .replace(/\s+([,.?!;:)])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ---------------------------------- фонемы --------------------------------- */

const VOWELS = { а: 'a', я: 'a', у: 'u', ю: 'u', о: 'o', ё: 'o', э: 'e', е: 'e', и: 'i', ы: 'y' };
const PAIRED = { б: 'b', в: 'v', г: 'g', д: 'd', з: 'z', к: 'k', л: 'l', м: 'm', н: 'n', п: 'p', р: 'r', с: 's', т: 't', ф: 'f', х: 'h' };
const FIXED = { ж: 'zh', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', й: 'j' };

/** Слово не из словаря: фонемы по буквам, «+» — перед ударной гласной. */
function spell(word) {
  const out = [];
  const letters = word.replace(/\+/g, '');
  const stressed = word.includes('+') ? word.indexOf('+') : [...letters].filter((c) => VOWELS[c]).length === 1 ? letters.search(/[аяуюоёэеиы]/) : letters.indexOf('ё');
  [...letters].forEach((c, i) => {
    const next = letters[i + 1] || '';
    if (PAIRED[c]) out.push(PAIRED[c] + (/[яёюиье]/.test(next) ? 'j' : ''));
    else if (FIXED[c]) out.push(FIXED[c]);
    else if (VOWELS[c]) {
      if (/[яюеё]/.test(c) && (i === 0 || /[ъьаяоёуюэеиы-]/.test(letters[i - 1]))) out.push('j');
      out.push(VOWELS[c] + (i === stressed ? 1 : 0));
    }
  });
  return out;
}

/**
 * Словарь модели: строки «слово вероятность фонемы…», отсортированы по байтам.
 * 100 МБ остаются буфером — поиск делением пополам; Map из двух миллионов строк
 * занял бы в несколько раз больше.
 */
class Dictionary {
  constructor(buffer) {
    this.buffer = buffer;
  }

  /** Начало строки, в которой лежит байт at. */
  lineAt(at) {
    return at <= 0 ? 0 : this.buffer.lastIndexOf(10, at - 1) + 1;
  }

  /** Фонемы слова (самый вероятный вариант) или null. */
  find(word) {
    const { buffer } = this;
    const key = Buffer.from(`${word} `);
    let low = 0;
    let high = buffer.length;
    while (low < high) {
      const start = this.lineAt((low + high) >> 1);
      const space = buffer.indexOf(32, start);
      if (space < 0) {
        high = start;
        continue;
      }
      if (buffer.compare(key, 0, key.length - 1, start, space) < 0) {
        const end = buffer.indexOf(10, start);
        low = end < 0 ? buffer.length : end + 1;
      } else high = start;
    }
    let best = null;
    let top = 0;
    for (let at = low; at < buffer.length && buffer.compare(key, 0, key.length, at, at + key.length) === 0; ) {
      const end = buffer.indexOf(10, at);
      const line = buffer.toString('utf8', at, end < 0 ? buffer.length : end).trim();
      const [, probability, ...phones] = line.split(/\s+/);
      if (Number(probability) > top) {
        top = Number(probability);
        best = phones;
      }
      if (end < 0) break;
      at = end + 1;
    }
    return best;
  }
}

/* -------------------------------- вход модели ------------------------------- */

/** Слово → куски словаря BERT (WordPiece): самый длинный подходящий с начала. */
function wordPieces(word, vocab) {
  const out = [];
  for (let from = 0; from < word.length; ) {
    let to = word.length;
    while (to > from && !vocab.has((from ? '##' : '') + word.slice(from, to))) to--;
    if (to === from) return [vocab.get('[UNK]')];
    out.push(vocab.get((from ? '##' : '') + word.slice(from, to)));
    from = to;
  }
  return out;
}

/**
 * Нормализованный текст → { tokens, rows }. tokens — вход BERT; строка rows —
 * { ids: [фонема, знак, в кавычках, следующий знак, знак конца фразы], token }:
 * token — номер токена BERT, чей вектор получает фонема.
 */
function encode(text, { dictionary, vocab, symbols }) {
  const tokens = [vocab.get('[CLS]')];
  const rows = [{ phone: '^', marks: [], quote: 0, token: 0 }];
  let marks = [];
  let quote = 0;
  const gaps = []; // паузы ждут номера токена следующего слова
  const pause = () => {
    const row = { phone: ' ', marks, quote, token: 0 };
    rows.push(row);
    gaps.push(row);
    marks = [];
  };
  for (const part of text.replace(/ -(?= )/g, '-').match(/\.{3}|[а-яё+]+(?:-[а-яё+]+)*|[^а-яё+]/gi) || []) {
    if (part === ' ') pause();
    else if (!/[а-яё]/i.test(part)) {
      if (Object.hasOwn(symbols, part) || part === '"') tokens.push(...(part === '...' ? [...part] : [part]).map((c) => vocab.get(c) ?? vocab.get('[UNK]')));
      if (part === '"') quote ^= 1;
      else if (Object.hasOwn(symbols, part)) marks.push(part);
    } else {
      for (const gap of gaps.splice(0)) gap.token = tokens.length;
      const token = tokens.length;
      part.replace(/\+/g, '').split('-').forEach((piece, i) => {
        if (i) tokens.push(vocab.get('-'));
        tokens.push(...wordPieces(piece, vocab));
      });
      const word = part.toLowerCase();
      const phones = (!word.includes('+') && dictionary.find(word)) || word.split('-').flatMap((w) => (!w.includes('+') && dictionary.find(w)) || spell(w));
      marks = [];
      for (const phone of phones) if (Object.hasOwn(symbols, phone)) rows.push({ phone, marks: [], quote, token });
    }
  }
  pause();
  rows.push({ phone: '$', marks: [], quote: 0, token: 0 });
  gaps.push(rows.at(-1));
  for (const gap of gaps) gap.token = tokens.length; // конец фразы — [SEP]
  tokens.push(vocab.get('[SEP]'));

  let nextMark = ' ';
  let sentence = ' ';
  for (const row of rows.slice().reverse()) {
    const end = ['...', '.', '!', '?', '-'].find((m) => row.marks.includes(m));
    if (end) sentence = end;
    if (row.marks.length) nextMark = row.marks[0];
    row.ids = [symbols[row.phone], symbols[row.marks[0] || '_'], row.quote, symbols[nextMark], symbols[sentence]];
  }
  return { tokens, rows: rows.map(({ ids, token }) => ({ ids, token })) };
}

module.exports = { numberWords, normalize, spell, Dictionary, encode };
