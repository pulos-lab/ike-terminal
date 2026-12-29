/** Tekst PDF-a jako linie z położeniem: w raportach tylko ono mówi, co jest w której kolumnie. */
import { getDocumentProxy } from 'unpdf';

export interface PdfItem {
  text: string;
  /** Lewy i prawy brzeg. */
  x: number;
  right: number;
}
export type PdfLine = PdfItem[];

/** Tyle może się różnić wysokość liter w jednym wierszu tabeli. */
const SAME_LINE = 2.5;

export async function readPdfLines(bytes: Uint8Array, maxPages: number): Promise<PdfLine[][]> {
  const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
  try {
    const pages: PdfLine[][] = [];
    for (let n = 1; n <= Math.min(pdf.numPages, maxPages); n++) {
      const { items } = await (await pdf.getPage(n)).getTextContent();
      const lines: { y: number; items: PdfItem[] }[] = [];
      const placed = items
        .flatMap((i) =>
          'str' in i && i.str.trim()
            ? [
                {
                  text: i.str.trim(),
                  x: i.transform[4],
                  right: i.transform[4] + i.width,
                  y: i.transform[5],
                },
              ]
            : [],
        )
        .sort((a, b) => b.y - a.y);
      for (const { y, ...item } of placed) {
        const line = lines.at(-1);
        if (line && line.y - y < SAME_LINE) line.items.push(item);
        else lines.push({ y, items: [item] });
      }
      pages.push(lines.map((l) => l.items.sort((a, b) => a.x - b.x)));
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}
