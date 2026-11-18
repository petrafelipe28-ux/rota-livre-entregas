const maxExpandedBytes = 25 * 1024 * 1024;

export async function validateXlsxArchive(data: ArrayBuffer) {
  const view = new DataView(data);
  const bytes = new Uint8Array(data);
  const invalid = () => new Error('Estrutura XLSX inválida ou não suportada.');
  let end = view.byteLength - 22;
  const earliest = Math.max(0, view.byteLength - 65557);
  while (end >= earliest) {
    if (
      view.getUint32(end, true) === 0x06054b50 &&
      end + 22 + view.getUint16(end + 20, true) === view.byteLength
    ) break;
    end--;
  }
  if (end < earliest) throw invalid();
  const entries = view.getUint16(end + 10, true);
  const directoryStart = view.getUint32(end + 16, true);
  if (
    view.getUint32(end + 4, true) !== 0 ||
    view.getUint16(end + 8, true) !== entries ||
    directoryStart + view.getUint32(end + 12, true) !== end
  ) throw invalid();
  if (entries === 0 || entries > 500)
    throw new Error('A planilha deve ter entre 1 e 500 arquivos internos.');

  const files: { start: number; end: number; compressedStart: number; expanded: number; method: number }[] = [];
  const names = new Set<string>();
  let position = directoryStart;
  let total = 0;
  for (let index = 0; index < entries; index++) {
    if (position + 46 > end || view.getUint32(position, true) !== 0x02014b50)
      throw invalid();
    const flags = view.getUint16(position + 8, true);
    const method = view.getUint16(position + 10, true);
    const compressed = view.getUint32(position + 20, true);
    const expanded = view.getUint32(position + 24, true);
    const nameLength = view.getUint16(position + 28, true);
    const nameStart = position + 46;
    const localStart = view.getUint32(position + 42, true);
    position = nameStart + nameLength + view.getUint16(position + 30, true) + view.getUint16(position + 32, true);
    if (
      position > end || flags & 1 || (method !== 0 && method !== 8) ||
      localStart + 30 > directoryStart || view.getUint32(localStart, true) !== 0x04034b50 ||
      view.getUint16(localStart + 6, true) !== flags ||
      view.getUint16(localStart + 8, true) !== method ||
      view.getUint16(localStart + 26, true) !== nameLength
    ) throw invalid();
    const compressedStart = localStart + 30 + nameLength + view.getUint16(localStart + 28, true);
    const compressedEnd = compressedStart + compressed;
    const nameBytes = bytes.subarray(nameStart, nameStart + nameLength);
    const name = new TextDecoder().decode(nameBytes);
    if (
      compressedEnd > directoryStart ||
      !name || name.includes('\\') || name.includes('\0') ||
      name.startsWith('/') || name.split('/').includes('..') || names.has(name) ||
      !nameBytes.every((byte, i) => byte === bytes[localStart + 30 + i])
    ) throw invalid();
    names.add(name);
    total += expanded;
    if (total > maxExpandedBytes)
      throw new Error('Planilha descompactada excede 25 MB.');
    files.push({ start: localStart, end: compressedEnd, compressedStart, expanded, method });
  }

  files.sort((a, b) => a.start - b.start);
  if (position !== end || files.some((file, i) => i > 0 && file.start < files[i - 1].end))
    throw invalid();

  for (const file of files) {
    if (file.method === 0) {
      if (file.end - file.compressedStart !== file.expanded) throw invalid();
      continue;
    }
    const compressed = data.slice(file.compressedStart, file.end);
    let expanded = 0;
    try {
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = stream.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        expanded += value.length;
        if (expanded > file.expanded) {
          await reader.cancel();
          throw invalid();
        }
      }
    } catch {
      throw invalid();
    }
    if (expanded !== file.expanded) throw invalid();
  }
}
