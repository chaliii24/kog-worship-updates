// Daily Bible Verse for the countdown screen.
//
// The verse of the day is derived from the local calendar date, so every
// operator on the same day sees the same reference — no server, no network.
// The verse TEXT is read from the installed offline translation through the
// same scripture IPC the Scripture tab uses, then stored on the countdown
// config so the live output renders it without touching the database.
export const DAILY_VERSES = [
  'John 3:16', 'Psalm 23:1', 'Psalm 27:1', 'Psalm 34:8', 'Psalm 37:4',
  'Psalm 46:1', 'Psalm 55:22', 'Psalm 56:3', 'Psalm 91:1', 'Psalm 118:24',
  'Psalm 119:105', 'Psalm 121:1', 'Psalm 121:2', 'Proverbs 3:5', 'Proverbs 3:6',
  'Exodus 14:14', 'Nehemiah 8:10', 'Joshua 1:9', 'Deuteronomy 31:6',
  'Isaiah 40:31', 'Isaiah 41:10', 'Isaiah 43:2', 'Jeremiah 29:11',
  'Lamentations 3:22', 'Lamentations 3:23', 'Micah 6:8', 'Zephaniah 3:17',
  'Matthew 5:16', 'Matthew 6:33', 'Matthew 11:28', 'John 8:12', 'John 14:6',
  'John 14:27', 'John 15:5', 'Romans 5:8', 'Romans 8:28', 'Romans 8:31',
  'Romans 12:2', '1 Corinthians 13:13', '1 Corinthians 16:13',
  '2 Corinthians 5:17', '2 Corinthians 12:9', 'Galatians 2:20', 'Galatians 5:22',
  'Ephesians 2:8', 'Ephesians 3:20', 'Philippians 1:6', 'Philippians 4:6',
  'Philippians 4:7', 'Philippians 4:13', 'Philippians 4:19', 'Colossians 3:23',
  '1 Thessalonians 5:16', '1 Thessalonians 5:17', '2 Timothy 1:7',
  'Hebrews 11:1', 'Hebrews 11:6', 'Hebrews 13:5', 'Hebrews 13:8', 'James 1:5',
  '1 Peter 5:7', '1 John 1:9', '1 John 4:4', '1 John 4:19', 'Revelation 21:4',
];

// Local YYYY-MM-DD key — the day flips at local midnight, not UTC midnight.
export function dateKeyOf(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Day-of-year pick: the same date always maps to the same verse, and the list
// cycles through every entry across the year.
export function dailyVerseFor(now = Date.now()) {
  const d = new Date(now);
  const yearStart = new Date(d.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((d - yearStart) / 86400000);
  const idx = ((dayOfYear % DAILY_VERSES.length) + DAILY_VERSES.length) % DAILY_VERSES.length;
  return { ref: DAILY_VERSES[idx], dateKey: dateKeyOf(now) };
}
