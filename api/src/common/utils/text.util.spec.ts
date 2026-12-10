import { splitCharacters, takeCharacters } from './text.util';

describe('Unicode text boundaries', () => {
  const text = 'A👩🏽‍💻o\u031b\u0301🇻🇳';

  it('keeps emoji sequences and combining accents together when streaming', () => {
    expect([...splitCharacters(text, 2)]).toEqual(['A👩🏽‍💻', 'ớ🇻🇳']);
  });

  it('truncates a preview at a complete character', () => {
    expect(takeCharacters(text, 2)).toBe('A👩🏽‍💻');
  });
});
