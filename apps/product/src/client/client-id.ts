let sequence = 0;

export function nextClientId(prefix: string): string {
  sequence += 1;
  return `${prefix}:${Date.now()}:${sequence}`;
}
