// One outline icon set, 1.6 stroke, drawn on a 24 grid. Grey by default (currentColor).
const P: Record<string, string> = {
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12.5l4.5 4.5L19 7',
  send: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M8 8h8v8H8z',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  terminal: 'M5 7l5 5-5 5M12 17h7',
  chat: 'M5 6h14v10H9l-4 3z',
  files: 'M7 4h7l4 4v12H7zM14 4v4h4',
  inbox: 'M4 13l2.5-7h11L20 13v5H4zM4 13h5l1 2h4l1-2h5',
  agents: 'M8.5 11a3 3 0 100-6 3 3 0 000 6zM3 19c.6-3 2.8-5 5.5-5s4.9 2 5.5 5M16 5.5a3 3 0 010 5.5M18 14c1.6.7 2.7 2.6 3 5',
  box: 'M4 6h16v5H4zM4 13h16v5H4zM7.5 8.5h.01M7.5 15.5h.01',
  pin: 'M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6',
  bell: 'M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5h4',
  bellOff: 'M6 16V11a6 6 0 019.5-4.9M18 11v5l1.5 2H8M10 20.5h4M4 4l16 16',
  search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM16 16l4 4',
  folder: 'M4 6h6l2 2h8v11H4z',
  power: 'M12 4v8M7 7a7 7 0 1010 0',
  moon: 'M19 14.5A8 8 0 019.5 5 7 7 0 1019 14.5z',
  fork: 'M7 4v6a4 4 0 004 4h2a4 4 0 014 4v2M7 4v16M17 4v6',
  edit: 'M5 19h4l10-10-4-4L5 15zM13 7l4 4',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  archive: 'M4 5h16v4H4zM6 9v10h12V9M10 13h4',
  key: 'M8 15a4 4 0 110-8 4 4 0 010 8zM12 11h8M17 11v3M20 11v2',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z',
  image: 'M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15 9.5h.01',
  refresh: 'M19 8a8 8 0 10.5 6M19 4v4h-4',
  fingerprint: 'M12 11v3a6 6 0 01-1 3.5M8 10a4 4 0 018 0v2.5M5 13.5a9 9 0 001 4.5M6 8.5A7 7 0 0118.5 9M19 12v1.5a12 12 0 01-.6 3.5M15 13a10 10 0 01-1.6 6',
  gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  bolt: 'M13 3L5 13h6l-1 8 8-10h-6z',
  globe: 'M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  phone: 'M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2',
  laptop: 'M5 6h14v9H5zM3 18h18',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  note: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5',
  clip: 'M16 7l-7.5 7.5a2 2 0 003 3L19 10a4 4 0 00-6-6l-7.5 7.5a6 6 0 008.5 8.5L20 14',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  mic: 'M12 4a3 3 0 00-3 3v5a3 3 0 006 0V7a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v3',
};

export function Icon({ name, size = 18, className }: { name: keyof typeof P | string; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={P[name] ?? ''} />
    </svg>
  );
}
