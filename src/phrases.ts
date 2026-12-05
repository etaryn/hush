export interface Phrase { id: string; text: string }

export const PHRASES: Phrase[] = [
  { id: 'p01', text: 'Can you hear me okay?' },
  { id: 'p02', text: 'I agree with that.' },
  { id: 'p03', text: "Let's ship it on Friday." },
  { id: 'p04', text: "Sorry, I'm in a library." },
  { id: 'p05', text: 'Can you share your screen?' },
  { id: 'p06', text: "I'll send the notes after." },
  { id: 'p07', text: 'That sounds good to me.' },
  { id: 'p08', text: 'Could you repeat that?' },
  { id: 'p09', text: 'I have a quick question.' },
  { id: 'p10', text: "Let's take this offline." },
  { id: 'p11', text: 'Thanks everyone, bye.' },
  { id: 'p12', text: "What's the deadline?" },
];

export const DISTRACTORS: string[] = [
  'Can everyone see my screen?',
  "I'll be right back.",
  'Let me check my calendar.',
  'You are on mute.',
  'Can we move to the next item?',
  "I don't have anything to add.",
  'Who is taking notes today?',
  'Let me share the link in the chat.',
];
