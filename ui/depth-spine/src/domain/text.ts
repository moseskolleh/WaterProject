/** How the workspace writes numbers and units. */

const DIGITS: Record<string, string> = { 2: '₂', 3: '₃', 4: '₄' };

/** The toolkit's plain units and ions as they are printed: m3 is m³. */
export function printed(text: string): string {
  return text
    .replace(/\b(c?m)([23])\b/g, (_, unit: string, power: string) => unit + (power === '3' ? '³' : '²'))
    .replace(/\buS\/cm\b/g, 'µS/cm')
    .replace(/\bdeg C\b/g, '°C')
    .replace(/\b(Ca|Mg|Na|H)?(CO|NO|SO|PO|NH)([234])\b/g,
      (_, before: string | undefined, ion: string, count: string) => (before ?? '') + ion + DIGITS[count]);
}

export const usd = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 });

/** A depth as it was logged: whole metres without a decimal, halves with one. */
export const metres = (n: number) => String(Math.round(n * 100) / 100);

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Save something the workspace wrote as a file. */
export function download(content: string, type: string, extension: string, ...name: string[]) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = `${name.map(slug).filter(Boolean).join('-') || 'borehole'}.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  /* the browser reads the file after the click has returned */
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
