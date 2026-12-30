// Import the parser directly: the package entry point runs a debug PDF read
// when bundled by Next.js, which can interfere with real uploads.
const pdfParse: (data: Uint8Array, options?: { pagerender?: (pageData: any) => Promise<string> }) => ReturnType<typeof import('pdf-parse')> = require('pdf-parse/lib/pdf-parse.js');

// Same text assembly as pdf-parse's default renderer: a new line whenever the
// baseline (y position) changes.
async function renderPage(pageData: any): Promise<string> {
  const content = await pageData.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false });
  let lastY: number | undefined;
  let text = '';
  for (const item of content.items) {
    const y = item.transform[5];
    text += lastY === undefined || lastY === y ? item.str : `\n${item.str}`;
    lastY = y;
  }
  return text;
}

export async function safePdfParse(buffer: Buffer) {
  const pages: string[] = [];
  // PDF.js expects Uint8Array slice semantics; Node Buffer.slice returns a view.
  const result = await pdfParse(new Uint8Array(buffer), {
    pagerender: async pageData => {
      const text = await renderPage(pageData);
      pages[pageData.pageNumber - 1] = text;
      return text;
    },
  });
  return { ...result, pages: Array.from(pages, page => page ?? '') };
}
