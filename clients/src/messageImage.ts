// Limit the backing store on mobile devices. Keep the complete height even
// when an unusually long answer needs a lower resolution.
export function imageScale(width: number, height: number) {
  return Math.min(3, 16_000 / Math.max(width, height), Math.sqrt(10_000_000 / (width * height)));
}

function printBubble(source: HTMLElement, plainText?: string) {
  const card = document.createElement('div');
  card.className = 'message-print' + (source.closest('.worker') ? ' worker' : '');
  card.setAttribute('aria-hidden', 'true');
  card.inert = true;
  const row = document.createElement('div');
  row.className = source.closest('.mine') ? 'message mine' : 'message theirs';
  if (source.closest('.native-message.user')) row.className = 'native-message user';
  const bubble = source.cloneNode(true) as HTMLElement;
  const style = getComputedStyle(source);
  bubble.style.backgroundColor = style.backgroundColor;
  bubble.style.color = style.color;
  bubble.style.borderRadius = style.borderRadius;
  bubble.style.borderColor = style.borderColor;
  bubble.style.fontSize = style.fontSize;
  bubble.style.lineHeight = style.lineHeight;
  // The image is one message. Don't expand a reference to another message,
  // include controls, fetch linked files, or accidentally export an old draft.
  bubble.querySelectorAll('.citation, .source button, .pulse, .spin').forEach(node => node.remove());
  if (plainText !== undefined) {
    const text = bubble.querySelector<HTMLElement>(':scope > .plain');
    if (text) text.textContent = plainText;
  }
  for (const img of bubble.querySelectorAll('img')) {
    if (!img.src.startsWith('data:image/') && !img.src.startsWith('blob:')) img.replaceWith(img.alt);
    else img.loading = 'eager';
  }
  row.append(bubble);
  card.append(row);
  // Match the live line breaks. A table wider than its horizontal scroller
  // is the only reason to expand the page.
  row.style.width = Math.ceil(source.getBoundingClientRect().width) + 'px';
  return { card, row, bubble };
}

export async function renderMessage(source: HTMLElement, plainText: string | undefined, signal: AbortSignal) {
  const { card, row, bubble } = printBubble(source, plainText);
  const { default: render } = await import('html2canvas-pro');
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  document.body.append(card);
  let canvas: HTMLCanvasElement | undefined;
  try {
    await document.fonts.ready;
    await Promise.all([...bubble.querySelectorAll('img')].map(img => img.decode()));
    const extra = Math.max(0, ...Array.from(bubble.querySelectorAll('.table-scroll, .formula'), el => el.scrollWidth - el.clientWidth));
    if (extra) row.style.width = row.offsetWidth + extra + 'px';
    const { offsetWidth: width, offsetHeight: height } = card;
    const scale = imageScale(width, height);
    canvas = await render(card, {
      signal, scale, logging: false, backgroundColor: null,
      // Keep the app and its head out of the temporary document. The renderer
      // would inject a <base> into a cloned head, forbidden by our CSP.
      ignoreElements: el => !card.contains(el) && !el.contains(card),
      onclone(doc) {
        const style = doc.createElement('style');
        style.textContent = Array.from(document.styleSheets, sheet =>
          Array.from(sheet.cssRules, rule => rule.cssText).join('\n')).join('\n');
        doc.body.prepend(style);
      },
    });
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas!.toBlob(blob => blob ? resolve(blob) : reject(Error('export_failed')), 'image/png');
    });
    return { blob, width };
  } finally {
    card.remove();
    if (canvas) canvas.width = canvas.height = 0;
  }
}
