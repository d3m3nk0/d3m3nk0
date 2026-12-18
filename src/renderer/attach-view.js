'use strict';

/**
 * Вложения в сообщении пользователя: модели уходит текст со списком файлов
 * («Вложения: - путь (подсказка)»), а в чате вместо него — миниатюры и карточки.
 *
 * parseAttachments() разбирает этот текст обратно: так красиво выглядят и
 * старые чаты, а в журнале и в запросе к модели ничего не меняется.
 * Разбор — без DOM, поэтому проверяется тестами в Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../i18n/i18n'));
  else root.AttachView = factory(root.I18N);
})(typeof self !== 'undefined' ? self : this, function (I18N) {
  // Те же строки, что NOTE в src/core/attachments.js (совпадение проверяет тест).
  const NOTES = {
    image: 'картинка — открой через view_image',
    pdf: 'PDF — читай через read_pdf',
    file: 'файл — read_file',
  };
  const SHOWN = 4; // миниатюр сразу; остальные — под плиткой «ещё N»

  /** Имя без префикса даты, который добавляет safeName(): 20261123-081500-скрин.png → скрин.png */
  const niceName = (rel) => String(rel).split(/[\\/]/).pop().replace(/^\d{8}-\d{6}-/, '');

  /**
   * { text, items: [{ rel, kind, name }] }. Список признаётся, только если он
   * последний в сообщении и каждая его строка — наша: обычный текст со словом
   * «Вложения:» остаётся текстом. Чат мог вестись на любом из языков окна.
   */
  function parseAttachments(raw) {
    const text = String(raw ?? '');
    for (const lang of I18N.LANGS) {
      const head = `\n\n${I18N.t(lang, 'Вложения:')}\n`;
      const at = text.lastIndexOf(head);
      if (at < 0) continue;
      const items = [];
      for (const line of text.slice(at + head.length).split('\n')) {
        const kind = Object.keys(NOTES).find((k) => line.startsWith('- ') && line.endsWith(` (${I18N.t(lang, NOTES[k])})`));
        if (!kind) { items.length = 0; break; }
        const rel = line.slice(2, -` (${I18N.t(lang, NOTES[kind])})`.length);
        items.push({ rel, kind, name: niceName(rel) });
      }
      if (items.length) return { text: text.slice(0, at), items };
    }
    return { text, items: [] };
  }

  /** Плитка: картинка — миниатюра, остальное — карточка с именем. */
  function tile(a, { tr, thumb, openImage, reveal }) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `att att-${a.kind}`;
    b.title = a.rel;
    const label = (cls, text) => {
      const s = document.createElement('span');
      s.className = cls;
      s.textContent = text;
      return s;
    };
    const asCard = (missing) => {
      b.classList.add('att-card');
      b.classList.toggle('missing', !!missing);
      const ext = a.kind === 'image' ? '🖼' : (/\.([a-z0-9]{1,5})$/i.exec(a.name)?.[1] || '📄').toUpperCase();
      b.replaceChildren(label('att-ext', ext), label('att-name', missing ? `${a.name} — ${tr('файла нет')}` : a.name));
    };
    if (a.kind !== 'image') {
      asCard(false);
      b.onclick = () => reveal(a);
      return b;
    }
    b.classList.add('att-thumb', 'loading');
    b.setAttribute('aria-label', tr('Открыть картинку {name}', { name: a.name }));
    thumb(a).then((res) => {
      b.classList.remove('loading');
      if (!res?.ok) {
        b.classList.remove('att-thumb');
        b.disabled = true;
        asCard(true);
        return;
      }
      const img = document.createElement('img');
      img.alt = a.name;
      img.src = res.data;
      b.replaceChildren(img);
      b.onclick = () => openImage(a, b);
    });
    return b;
  }

  /** Блок вложений под текстом сообщения. */
  function renderAttachmentsView(items, hooks) {
    const box = document.createElement('div');
    box.className = 'atts';
    const tiles = items.map((a) => tile(a, hooks));
    const hidden = tiles.length > SHOWN + 1 ? tiles.slice(SHOWN) : [];
    box.append(...tiles);
    if (hidden.length) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'att att-more';
      const set = (open) => {
        for (const t of hidden) t.hidden = !open;
        more.textContent = open ? hooks.tr('свернуть') : hooks.tr('ещё {n}', { n: hidden.length });
        more.setAttribute('aria-expanded', String(open));
      };
      more.onclick = () => set(hidden[0].hidden);
      set(false);
      box.append(more);
    }
    return box;
  }

  return { NOTES, SHOWN, parseAttachments, niceName, renderAttachmentsView };
});
