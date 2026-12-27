const opcodes = {
  OP_FALSE: 0,
  OP_0: 0,
  OP_PUSHDATA1: 76,
  OP_PUSHDATA2: 77,
  OP_PUSHDATA4: 78,
  OP_1NEGATE: 79,
  OP_PUSHNUM_NEG1: 79,
  OP_RESERVED: 80,
  OP_TRUE: 81,
  OP_1: 81,
  OP_2: 82,
  OP_3: 83,
  OP_4: 84,
  OP_5: 85,
  OP_6: 86,
  OP_7: 87,
  OP_8: 88,
  OP_9: 89,
  OP_10: 90,
  OP_11: 91,
  OP_12: 92,
  OP_13: 93,
  OP_14: 94,
  OP_15: 95,
  OP_16: 96,
  OP_PUSHNUM_1: 81,
  OP_PUSHNUM_2: 82,
  OP_PUSHNUM_3: 83,
  OP_PUSHNUM_4: 84,
  OP_PUSHNUM_5: 85,
  OP_PUSHNUM_6: 86,
  OP_PUSHNUM_7: 87,
  OP_PUSHNUM_8: 88,
  OP_PUSHNUM_9: 89,
  OP_PUSHNUM_10: 90,
  OP_PUSHNUM_11: 91,
  OP_PUSHNUM_12: 92,
  OP_PUSHNUM_13: 93,
  OP_PUSHNUM_14: 94,
  OP_PUSHNUM_15: 95,
  OP_PUSHNUM_16: 96,
  OP_NOP: 97,
  OP_VER: 98,
  OP_IF: 99,
  OP_NOTIF: 100,
  OP_VERIF: 101,
  OP_VERNOTIF: 102,
  OP_ELSE: 103,
  OP_ENDIF: 104,
  OP_VERIFY: 105,
  OP_RETURN: 106,
  OP_TOALTSTACK: 107,
  OP_FROMALTSTACK: 108,
  OP_2DROP: 109,
  OP_2DUP: 110,
  OP_3DUP: 111,
  OP_2OVER: 112,
  OP_2ROT: 113,
  OP_2SWAP: 114,
  OP_IFDUP: 115,
  OP_DEPTH: 116,
  OP_DROP: 117,
  OP_DUP: 118,
  OP_NIP: 119,
  OP_OVER: 120,
  OP_PICK: 121,
  OP_ROLL: 122,
  OP_ROT: 123,
  OP_SWAP: 124,
  OP_TUCK: 125,
  OP_CAT: 126,
  OP_SUBSTR: 127,
  OP_LEFT: 128,
  OP_RIGHT: 129,
  OP_SIZE: 130,
  OP_INVERT: 131,
  OP_AND: 132,
  OP_OR: 133,
  OP_XOR: 134,
  OP_EQUAL: 135,
  OP_EQUALVERIFY: 136,
  OP_RESERVED1: 137,
  OP_RESERVED2: 138,
  OP_1ADD: 139,
  OP_1SUB: 140,
  OP_2MUL: 141,
  OP_2DIV: 142,
  OP_NEGATE: 143,
  OP_ABS: 144,
  OP_NOT: 145,
  OP_0NOTEQUAL: 146,
  OP_ADD: 147,
  OP_SUB: 148,
  OP_MUL: 149,
  OP_DIV: 150,
  OP_MOD: 151,
  OP_LSHIFT: 152,
  OP_RSHIFT: 153,
  OP_BOOLAND: 154,
  OP_BOOLOR: 155,
  OP_NUMEQUAL: 156,
  OP_NUMEQUALVERIFY: 157,
  OP_NUMNOTEQUAL: 158,
  OP_LESSTHAN: 159,
  OP_GREATERTHAN: 160,
  OP_LESSTHANOREQUAL: 161,
  OP_GREATERTHANOREQUAL: 162,
  OP_MIN: 163,
  OP_MAX: 164,
  OP_WITHIN: 165,
  OP_RIPEMD160: 166,
  OP_SHA1: 167,
  OP_SHA256: 168,
  OP_HASH160: 169,
  OP_HASH256: 170,
  OP_CODESEPARATOR: 171,
  OP_CHECKSIG: 172,
  OP_CHECKSIGVERIFY: 173,
  OP_CHECKMULTISIG: 174,
  OP_CHECKMULTISIGVERIFY: 175,
  OP_NOP1: 176,
  OP_NOP2: 177,
  OP_CHECKLOCKTIMEVERIFY: 177,
  OP_CLTV: 177,
  OP_NOP3: 178,
  OP_CHECKSEQUENCEVERIFY: 178,
  OP_CSV: 178,
  OP_NOP4: 179,
  OP_NOP5: 180,
  OP_NOP6: 181,
  OP_NOP7: 182,
  OP_NOP8: 183,
  OP_NOP9: 184,
  OP_NOP10: 185,
  OP_CHECKSIGADD: 186,
  OP_PUBKEYHASH: 253,
  OP_PUBKEY: 254,
  OP_INVALIDOPCODE: 255,
};
// add unused opcodes
for (let i = 187; i <= 255; i++) {
  opcodes[`OP_RETURN_${i}`] = i;
}

export { opcodes };

/** extracts m and n from a multisig script (asm), returns nothing if it is not a multisig script */
export function parseMultisigScript(script: string): void | { m: number, n: number } {
  if (!script?.length) {
    return;
  }
  const ops = script.split(' ');
  if (ops.length < 3 || ops.pop() !== 'OP_CHECKMULTISIG') {
    return;
  }
  const opN = ops.pop();
  if (!opN) {
    return;
  }
  if (opN !== 'OP_0' && !opN.startsWith('OP_PUSHNUM_')) {
    return;
  }
  const n = parseInt(opN.match(/[0-9]+/)?.[0] || '', 10);
  if (ops.length < n * 2 + 1) {
    return;
  }
  // pop n public keys
  for (let i = 0; i < n; i++) {
    if (!/^0((2|3)\w{64}|4\w{128})$/.test(ops.pop() || '')) {
      return;
    }
    if (!/^OP_PUSHBYTES_(33|65)$/.test(ops.pop() || '')) {
      return;
    }
  }
  const opM = ops.pop();
  if (!opM) {
    return;
  }
  if (opM !== 'OP_0' && !opM.startsWith('OP_PUSHNUM_')) {
    return;
  }
  const m = parseInt(opM.match(/[0-9]+/)?.[0] || '', 10);

  if (ops.length) {
    return;
  }

  return { m, n };
}

export function getVarIntLength(n: number): number {
  if (n < 0xfd) {
    return 1;
  } else if (n <= 0xffff) {
    return 3;
  } else if (n <= 0xffffffff) {
    return 5;
  } else {
    return 9;
  }
}

/** Extracts miner names from a DATUM coinbase transaction */
export function parseDATUMTemplateCreator(coinbaseRaw: string): string[] | null {
  const bytes: number[] = [];
  for (let c = 0; c < coinbaseRaw.length; c += 2) {
      bytes.push(parseInt(coinbaseRaw.slice(c, c + 2), 16));
  }

  // PyBLOCK WAVICLES: el coinbase trae "...WAVICLES-BLAKE2b/<autor>" (el autor va tras
  // la barra, precedido de bytes de control). Lo sacamos como minerNames[1] para que la
  // UI muestre [logo PyBLOCK] + [autor] + [ᛞ]. Los bytes no imprimibles hacen de separador.
  const printable = bytes.map((b) => (b >= 32 && b < 127) ? String.fromCharCode(b) : '\x00').join('');
  const wIdx = printable.indexOf('WAVICLES-BLAKE2b/');
  if (wIdx >= 0) {
    const after = printable.slice(wIdx + 'WAVICLES-BLAKE2b/'.length);
    const m = after.match(/[\x00]*([\x20-\x7e]+?)\x00/);
    const author = (m ? m[1] : after.replace(/\x00/g, '')).trim().replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 64).trim();
    if (author) {
      return ['PYBLOCK WAVICLES', author];
    }
  }

  // PyBLOCK CAROUSEL sobre DATUM: "...PyBLOCK-CAROUSEL-DATUM/<autor>" (autor tras la
  // barra, separado por \x0f). La UI muestra [logo PyBLOCK teñido de azul DATUM] + [autor].
  const cIdx = printable.indexOf('PyBLOCK-CAROUSEL-DATUM/');
  if (cIdx >= 0) {
    const after = printable.slice(cIdx + 'PyBLOCK-CAROUSEL-DATUM/'.length);
    const m = after.match(/[\x00\x0f]*([\x20-\x7e]+?)[\x00\x0f]/);
    const author = (m ? m[1] : after.replace(/[\x00\x0f]/g, '')).trim().replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 64).trim();
    if (author) {
      return ['PYBLOCK CAROUSEL DATUM', author];
    }
  }

  // Skip block height
  let tagLengthByte = 1 + bytes[0];

  let tagsLength = bytes[tagLengthByte];
  if (tagsLength == 0x4c) {
    tagLengthByte += 1;
    tagsLength = bytes[tagLengthByte];
  }

  const tagStart = tagLengthByte + 1;
  const tags = bytes.slice(tagStart, tagStart + tagsLength);
  let tagString = String.fromCharCode(...tags);
  tagString = tagString.replace('\x00', '');

  // Se conservan guion, punto y guion bajo: son corrientes en los nombres que ponen los
  // mineros ("YUMM-DATUM", "pool.iohzrd.tech") y quitarlos los deformaba. El resto de
  // caracteres raros sí se filtran.
  return tagString.split('\x0f').map((name) => name.replace(/[^a-zA-Z0-9 ._-]/g, ''));
}

/**
 * ID único del gateway DATUM que hizo la plantilla, o null si el coinbase no tiene el
 * formato DATUM. Tras la altura y las etiquetas, DATUM empuja 3 bytes (sin pool: objetivo
 * PoT + ID) u 11 (con pool: objetivo PoT + ID + prime_id). El ID (2 bytes, little endian)
 * es fijo por instancia de gateway: sirve para separar gateways que no ponen nombre.
 */
export function parseDATUMUniqueId(coinbaseRaw: string): number | null {
  const b: number[] = [];
  for (let c = 0; c + 1 < coinbaseRaw.length; c += 2) {
    b.push(parseInt(coinbaseRaw.slice(c, c + 2), 16));
  }
  let i = 1 + (b[0] || 0);           // tras la altura
  if (i >= b.length) { return null; }
  let n = b[i];
  if (n === 0x4c) { i++; n = b[i]; i++; } else { i++; }
  if (n < 1 || n > 94) { return null; }
  i += n;                            // tras las etiquetas
  if (b[i] !== 0x03 && b[i] !== 0x0b) { return null; }
  if (i + 1 + b[i] > b.length) { return null; }
  return b[i + 2] | (b[i + 3] << 8);
}

/**
 * En pools descentralizados (DATUM/Lazarus/TIDES) el coinbase trae dos cadenas: una
 * genérica del pool/software y otra con el nombre del usuario. El ORDEN varía según
 * cómo lo configure cada minero (unos ponen el nombre primero, otros el genérico).
 * Reordena para que minerNames[1] sea SIEMPRE el nombre del usuario (el no genérico),
 * que es lo que muestran la UI y la tarta.
 */
export function reorderMinerNames(poolName: string, names: string[] | null): string[] | null {
  if (!names || names.length < 2) {
    return names;
  }
  const pn = (poolName || '').toLowerCase();
  const isGeneric = (n: string): boolean => {
    const l = (n || '').toLowerCase().trim();
    // PaperclipPool va ANTES que el caso 'datum': sus autores suelen llevar "DATUM" en el
    // nombre (p.ej. "YUMM-DATUM") y con la regla de datum se tomarían por el genérico.
    if (pn.includes('paperclip')) { return l.includes('paperclip'); }
    if (pn.includes('datum')) { return l.includes('datum'); }
    if (pn.includes('lazarus') || pn.includes('tides') || pn.includes('riptide')) { return l === 'lazarus' || l === 'tides' || l === 'riptide'; }
    if (pn.includes('convoy')) { return l.includes('convoy'); }
    if (pn === 'solo') { return l === 'solo'; }
    // Pool nuevo sin regla propia: es genérico el nombre que contiene el del pool
    // ("PaperclipPool", "pool.paperclippool.xyz"). Así cualquier pool DATUM que aparezca
    // pone al usuario en [1] sin tener que tocar este código.
    const canon = (x: string): string => (x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const cp = canon(poolName);
    return cp.length >= 3 && canon(l).includes(cp);
  };
  const g0 = isGeneric(names[0]);
  const g1 = isGeneric(names[1]);
  // Queremos [genérico, usuario]. Si el usuario está en [0] y el genérico en [1], swap.
  if (!g0 && g1) {
    return [names[1], names[0], ...names.slice(2)];
  }
  return names;
}