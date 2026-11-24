/**
 * TextInfo.ToTitleCase (en-US) for text that has already been lower-cased with ToLower() (the only way the original code calls it).
 * Verified against the real .NET implementation: test/common/titleCase.test.ts + scripts/golden/textharness.
 *
 * A word is a run that starts at a letter and continues through letters, marks, digits and ASCII apostrophes (') — so "o'neil" -> "O'neil" and
 * "abc123def" -> "Abc123def" — and ends at any space / control / format / punctuation / symbol character (so "jean-luc" -> "Jean-Luc" and the
 * typographic apostrophe U+2019 ends a word: "o’neil" -> "O’Neil"). Only the first letter of a word changes (to its title case).
 * All-caps words are left alone by .NET (acronym rule); that cannot matter here because the input is lower-cased.
 */
const LETTER = /^\p{L}$/u;
const SEPARATOR = /^[\p{Zs}\p{Zl}\p{Zp}\p{Cc}\p{Cf}\p{Pc}\p{Pd}\p{Ps}\p{Pe}\p{Pi}\p{Pf}\p{Po}\p{Sm}\p{Sc}\p{Sk}\p{So}]$/u;
/** Latin digraph letters that have a distinct title-case form (ToUpper would give the all-caps form). */
const TITLE_DIGRAPHS: Record<string, string> = { 'ǆ': 'ǅ', 'Ǆ': 'ǅ', 'ǉ': 'ǈ', 'Ǉ': 'ǈ', 'ǌ': 'ǋ', 'Ǌ': 'ǋ', 'ǳ': 'ǲ', 'Ǳ': 'ǲ' };

function titleOf(ch: string): string {
  const d = TITLE_DIGRAPHS[ch];
  if (d) return d;
  const up = ch.toUpperCase();
  return up.length === ch.length ? up : ch; // .NET maps one char to one char: no 'ß' -> 'SS' expansion
}

export function toTitleCase(str: string): string {
  const chars = [...str];
  let out = '';
  let i = 0;
  while (i < chars.length) {
    const c = chars[i]!;
    if (!LETTER.test(c)) { out += c; i++; continue; }
    out += titleOf(c);
    i++;
    while (i < chars.length) {
      const d = chars[i]!;
      if (d !== "'" && SEPARATOR.test(d)) break;
      out += d;
      i++;
    }
  }
  return out;
}

/** string.ToLower() with the en-US culture: simple 1:1 case mapping (no 'İ' -> 'i̇' expansion). */
export function toLowerNet(s: string): string {
  let out = '';
  for (const ch of s) {
    const lo = ch.toLowerCase();
    out += lo.length === ch.length ? lo : ch;
  }
  return out;
}
