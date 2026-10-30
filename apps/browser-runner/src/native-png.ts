const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Firefox's canvas PNG encoder adds a varying deBG chunk. Keep every image,
 * color and compression byte, removing only that nonvisual ancillary metadata. */
export function canonicalNativePng(bytes: Buffer): Buffer {
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error('Native PNG signature is invalid.');
  const chunks = [bytes.subarray(0, 8)];
  let at = 8, ended = false, removed = false;
  while (at < bytes.length) {
    if (bytes.length - at < 12) throw new Error('Native PNG chunk is truncated.');
    const length = bytes.readUInt32BE(at), end = at + length + 12;
    if (end > bytes.length) throw new Error('Native PNG chunk exceeds the output bounds.');
    const type = bytes.subarray(at + 4, at + 8).toString('ascii');
    if (at === 8 && (type !== 'IHDR' || length !== 13)) throw new Error('Native PNG header is invalid.');
    if (type === 'deBG') removed = true;
    else chunks.push(bytes.subarray(at, end));
    if (type === 'IEND') {
      if (length !== 0 || end !== bytes.length) throw new Error('Native PNG end marker is invalid.');
      ended = true;
    }
    at = end;
  }
  if (!ended) throw new Error('Native PNG end marker is missing.');
  return removed ? Buffer.concat(chunks) : bytes;
}
