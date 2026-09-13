/** Conservative wrapping estimate using the shared UI renderer's effective line height.
 * It catches undersized generated boxes before preview; rendered QA remains authoritative.
 */
export function minimumGeneratedTextHeight(text: string, fontSize: number, width: number, lineHeight = 1.4): number {
  const advance = (character: string): number => {
    if (/\p{Mark}/u.test(character)) return 0;
    if (/\s/u.test(character)) return fontSize * 0.34;
    if (/[ilI.,'`:;!|]/u.test(character)) return fontSize * 0.3;
    if (/[mwMW@%]/u.test(character)) return fontSize * 0.9;
    if ((character.codePointAt(0) ?? 0) >= 0x2e80) return fontSize;
    return fontSize * (/[A-Z0-9]/u.test(character) ? 0.68 : 0.56);
  };
  let lines = 0;
  for (const paragraph of text.split(/\r?\n/u)) {
    lines += 1;
    let used = 0;
    for (const word of paragraph.split(/(\s+)/u)) {
      const size = [...word].reduce((sum, character) => sum + advance(character), 0);
      if (/^\s*$/u.test(word)) { used += size; continue; }
      if (used > 0 && used + size > width) { lines += 1; used = 0; }
      for (const character of word) {
        const size = advance(character);
        if (used > 0 && used + size > width) { lines += 1; used = 0; }
        used += size;
      }
    }
  }
  return Math.ceil(Math.max(1, lines) * fontSize * lineHeight);
}
