const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function* splitCharacters(text: string, size: number): Generator<string> {
  let start = 0;
  let length = 0;
  for (const { index } of graphemes.segment(text)) {
    if (length === size) {
      yield text.slice(start, index);
      start = index;
      length = 0;
    }
    length += 1;
  }
  if (length) yield text.slice(start);
}

export function takeCharacters(text: string, count: number): string {
  return splitCharacters(text, count).next().value ?? '';
}
