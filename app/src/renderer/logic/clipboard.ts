export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    const clipboard = globalThis.navigator?.clipboard;
    if (typeof clipboard?.writeText === 'function') {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // 권한 거부 시에도 DOM 복사를 시도한다.
  }

  const doc = globalThis.document;
  if (!doc?.body) return false;

  try {
    const previousActive = doc.activeElement as HTMLElement | null;
    const sink = doc.createElement('textarea');
    sink.readOnly = true;
    sink.className = 'clipboard-fallback-sink';
    sink.setAttribute('aria-hidden', 'true');
    sink.tabIndex = -1;
    sink.value = text;

    try {
      doc.body.appendChild(sink);
      sink.focus({ preventScroll: true });
      sink.select();
      sink.setSelectionRange(0, text.length);
      return doc.execCommand('copy');
    } finally {
      sink.remove();
      previousActive?.focus?.({ preventScroll: true });
    }
  } catch {
    return false;
  }
}
