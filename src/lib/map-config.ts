export function mapTileSource(template: string | undefined) {
  if (!template) return undefined;
  try {
    const url = new URL(template);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.hostname.includes('{') &&
      !url.hostname.includes('}') &&
      ['{z}', '{x}', '{y}'].every((part) => template.includes(part))
    ) return { template, origin: url.origin };
  } catch {
    return undefined;
  }
}
