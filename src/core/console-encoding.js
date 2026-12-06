'use strict';

/**
 * Кодировка вывода команд. Консольные программы Windows (cmd, ping, dir, echo)
 * пишут в трубу в OEM-кодировке (во французской Windows — 850, в русской — 866),
 * а не в UTF-8: d.toString() превращал «Réponse» в кракозябры. chcp 65001 без
 * настоящей консоли не помогает. Поэтому: корректный UTF-8 — как есть
 * (git, node, python с PYTHONIOENCODING), иначе — OEM-кодировка системы.
 */

const { spawnSync } = require('node:child_process');

// Верхняя половина (0x80–0xFF) кодировок, которых нет в TextDecoder Node.
const OEM_TABLES = {
  437:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
    '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
    'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
  850:
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»' +
    '░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀' +
    'ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ',
};

// Остальные OEM-кодировки, которые TextDecoder знает под своим именем.
const DECODER_NAMES = { 866: 'ibm866', 874: 'windows-874', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 65001: 'utf-8' };

let cachedOemcp;

/** OEM-кодировка системы (число), один раз за запуск; не Windows — null. */
function oemCodePage() {
  if (cachedOemcp !== undefined) return cachedOemcp;
  cachedOemcp = null;
  if (process.platform !== 'win32') return cachedOemcp;
  try {
    const r = spawnSync('cmd.exe', ['/d', '/c', 'chcp'], { windowsHide: true, encoding: 'latin1', timeout: 5000 });
    const m = String(r.stdout || '').match(/(\d+)\s*$/);
    if (m) cachedOemcp = Number(m[1]);
  } catch {
    // нет cmd.exe — остаётся UTF-8 с заменой битых байтов
  }
  return cachedOemcp;
}

function decodeOem(buf, cp) {
  const table = OEM_TABLES[cp];
  if (table) {
    let out = '';
    for (const b of buf) out += b < 0x80 ? String.fromCharCode(b) : table[b - 0x80];
    return out;
  }
  const name = DECODER_NAMES[cp] || (cp >= 1250 && cp <= 1258 ? `windows-${cp}` : null);
  if (name) {
    try {
      return new TextDecoder(name).decode(buf);
    } catch {
      // кодировки нет в этой сборке Node
    }
  }
  return null;
}

/**
 * Байты вывода команды → текст. oemcp — для тестов; по умолчанию системная.
 */
function decodeOutput(buf, { oemcp = oemCodePage() } = {}) {
  if (!buf || !buf.length) return '';
  try {
    // stream: недописанный символ в самом конце (вывод обрезан по пределу) —
    // не повод считать весь текст OEM-кодировкой.
    return new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: true });
  } catch {
    // не UTF-8 — значит, OEM-кодировка консоли
  }
  return (oemcp && decodeOem(buf, oemcp)) ?? buf.toString('utf8');
}

module.exports = { decodeOutput, oemCodePage, OEM_TABLES };
