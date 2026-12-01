import { EXPORT_MIME, exportFileName, type Deck, type ExportFormat } from '../schema';

/**
 * Render a deck in one format. Each exporter (and its library: pptxgenjs, docx, jspdf) is a
 * separate lazy chunk, fetched only when someone clicks Export.
 */
export async function renderDeck(deck: Deck, format: ExportFormat): Promise<ArrayBuffer> {
  if (format === 'pptx') return (await import('./pptx')).deckToPptx(deck);
  if (format === 'docx') return (await import('./docx')).deckToDocx(deck);
  return (await import('./pdf')).deckToPdf(deck);
}

/** Render and save a deck in the browser; returns the file name. */
export async function downloadDeck(deck: Deck, format: ExportFormat): Promise<string> {
  const bytes = await renderDeck(deck, format);
  const name = exportFileName(deck, format);
  const url = URL.createObjectURL(new Blob([bytes], { type: EXPORT_MIME[format] }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // Give the browser a moment to start the download before the URL goes away.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return name;
}
