// Phrase-bank mode (proof of concept): a small closed vocabulary chosen for distinct lip shapes and lengths.
// Closed sets are how working silent-speech products reach usable accuracy (see docs/RESEARCH.md).
export const BANK = [
  'Yes',
  'No',
  'Maybe',
  'Thank you',
  'Sounds good',
  "I'm not sure",
  'Give me a minute',
  'Can you repeat that?',
  'I agree',
  "Let's talk later",
];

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
