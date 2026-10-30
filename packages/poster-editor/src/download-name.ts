export function safeDownloadName(value: string): string {
  let name = [...value].map(character => character.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(character) ? '_' : character).join('').slice(0, 80).replace(/[. ]+$/g, '') || 'Poster';
  // Windows reserves device stems even when a file extension is appended.
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) name = `_${name}`;
  return name.slice(0, 80).replace(/[. ]+$/g, '');
}
