'use strict';

/**
 * Кодировка вывода команд. Консольные программы Windows (cmd, ping, dir, echo)
 * пишут в трубу в OEM-кодировке (во французской Windows — 850, в русской — 866),
 * а не в UTF-8: d.toString() превращал «Réponse» в кракозябры. Поэтому команда
 * запускается в консоли UTF-8 (utf8Command), а вывод разбирается так: корректный
 * UTF-8 — как есть, иначе — OEM-кодировка системы (программы, которые консоль не спрашивают).
 */

const fs = require('node:fs');
const path = require('node:path');
const { isUtf8 } = require('node:buffer');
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

// Строка cmd — до 8191 символа; длиннее команду запускаем как раньше, без обёртки.
const WRAP_LIMIT = 7900;

/** Старый .bat или .cmd, записанный в кодировке консоли: в UTF-8 его буквы (и пути с ними) сломались бы. */
function runsOemBatch(command, cwd) {
  return [...command.matchAll(/"([^"]+\.(?:bat|cmd))"|([^\s"&|<>()]+\.(?:bat|cmd))(?![\w.])/gi)].some((m) => {
    try {
      return !isUtf8(fs.readFileSync(path.resolve(cwd, m[1] || m[2])));
    } catch {
      return false; // нет такого файла
    }
  });
}

/**
 * Как запустить команду cmd, чтобы кириллица дошла: { file, args, env } или null — запускать как есть.
 *
 * Во французской Windows консоль — 850, русских букв в ней нет, и dir с echo отдавали «??????»:
 * исправить это при чтении вывода уже нельзя. Команду выполняет вложенный cmd, запущенный после
 * смены кодировки на UTF-8 (свою кодировку cmd читает при запуске, поэтому «chcp 65001 & dir» не
 * помогает). Текст идёт через переменную с отложенной подстановкой: внешний cmd его не разбирает.
 */
function utf8Command(command, { cwd = '.', platform = process.platform, base = process.env } = {}) {
  const root = base.SystemRoot || base.SYSTEMROOT;
  if (platform !== 'win32' || !root || String(command).length > WRAP_LIMIT) return null;
  if (runsOemBatch(String(command), cwd)) return null;
  // Полные пути: программа chcp или cmd в папке проекта не должна запуститься вместо системной.
  const cmd = `${root}\\System32\\cmd.exe`;
  return {
    file: cmd,
    args: [`/d /v:on /s /c ""${root}\\System32\\chcp.com" 65001>nul & "${cmd}" /d /v:off /s /c "!D3M3NK0_COMMAND!""`],
    env: { D3M3NK0_COMMAND: String(command) },
  };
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

module.exports = { decodeOutput, utf8Command, oemCodePage, OEM_TABLES };
