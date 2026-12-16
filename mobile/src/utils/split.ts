// Split payment: the person booking lists a mobile number for every teammate (players - 1). The server re-checks all of
// it; this only gives quick, clear messages before sending. A teammate's "I have paid" is only a claim: money counts
// when the venue records it.
export type SplitMember = { name: string; phone: string };
export type SplitCheck = { ok: true; members: SplitMember[] } | { ok: false; message: string };

const tenDigits = (value: string): string | null => {
  const digits = value.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(local) ? local : null;
};

export function checkSplit(players: number, ownPhone: string | null, rows: SplitMember[]): SplitCheck {
  const needed = Math.max(0, players - 1);
  if (needed === 0) return { ok: false, message: 'Splitting needs at least 2 players.' };
  const members: SplitMember[] = [];
  const seen = new Set<string>(ownPhone ? [ownPhone] : []);
  for (let i = 0; i < needed; i += 1) {
    const row = rows[i] ?? { name: '', phone: '' };
    const phone = tenDigits(row.phone);
    if (!phone) return { ok: false, message: `Enter a 10-digit mobile number for teammate ${i + 1}.` };
    if (seen.has(phone)) return { ok: false, message: `Teammate ${i + 1} repeats a number. Use a different number for each person.` };
    seen.add(phone);
    members.push({ name: row.name.trim().slice(0, 80), phone });
  }
  return { ok: true, members };
}

// Each person's share, as the server will show it (rounded up, so the shares always cover the total).
export const shareOf = (total: number, players: number) => (players > 0 ? Math.ceil(total / players) : total);
