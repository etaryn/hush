// Phrase-bank mode (proof of concept): a small closed vocabulary chosen for distinct lip shapes and lengths.
// Closed sets are how working silent-speech products reach usable accuracy (see docs/RESEARCH.md).
// Each phrase differs from every other in syllable count and/or a signature lip shape.
export const BANK_LIPS: Record<string, string> = {
  Yes: '1 syllable; lips spread wide, teeth visible, ends on a hiss (lips stay spread)',
  No: '1 syllable; mouth opens then lips push forward into a tight round O',
  Maybe: '2 syllables; TWO full lip closures (m... b), lips press together twice',
  'Thank you': '2 syllables; tongue tip shows between the teeth first, then lips round to "oo"',
  Perfect: '2 syllables; lips pop open from a closure (p), then upper teeth touch the lower lip (f)',
  "I'm not sure": '3 syllables; wide open "I", lips close for "m", then lips round and push out for "sure"',
  "Let's talk later": '4 syllables; tongue lifts to the upper teeth (l, t), jaw drops open for "talk", no lip closures',
  'Give me a minute': '5 syllables; teeth on lower lip (v), then lips close TWICE (m... m), long phrase',
};
export const BANK = Object.keys(BANK_LIPS);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]/g, '').replace(/\s+/g, ' ').trim();

/** Map any model output onto the closest bank phrase (exact match first, then word overlap). */
export function snapToBank(text: string): string | null {
  const n = norm(text);
  const exact = BANK.find((b) => norm(b) === n);
  if (exact) return exact;
  const words = new Set(n.split(' ').filter(Boolean));
  let best: string | null = null;
  let bestScore = 0;
  for (const b of BANK) {
    const bw = norm(b).split(' ');
    const inter = bw.filter((w) => words.has(w)).length;
    const score = inter / Math.max(bw.length, words.size);
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }
  return bestScore >= 0.5 ? best : null;
}
