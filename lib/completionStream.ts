// The server appends citation JSON after this marker. Network chunks may split
// either the marker or the JSON at any character.
const SOURCES_MARKER = '---SOURCES---';

export function createCompletionStreamParser(onText: (text: string) => void, onSources: (data: any) => void) {
  let pending = '';
  let sources = false;
  const consume = (final = false) => {
    if (sources) {
      if (final && pending.trim()) onSources(JSON.parse(pending));
      return;
    }
    const marker = pending.indexOf(SOURCES_MARKER);
    if (marker >= 0) {
      onText(pending.slice(0, marker));
      pending = pending.slice(marker + SOURCES_MARKER.length);
      sources = true;
      if (final && pending.trim()) onSources(JSON.parse(pending));
      return;
    }
    let held = 0;
    if (!final) {
      for (let length = 1; length < SOURCES_MARKER.length; length++) {
        if (pending.endsWith(SOURCES_MARKER.slice(0, length))) held = length;
      }
    }
    const available = pending.length - held;
    if (available) onText(pending.slice(0, available));
    pending = pending.slice(available);
  };
  return {
    push(chunk: string) { pending += chunk; consume(); },
    finish() { consume(true); },
  };
}
