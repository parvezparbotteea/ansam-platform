import type { Attendance, Majority, VoteChoice } from '../db/types.js';

/**
 * Majority engine (Code Civil Mauricien, defaults to be confirmed by the property's lawyer):
 *  - simple     art. 664-34: more votes for than against, among the owners present, represented or voting remotely;
 *  - absolute   art. 664-35: more than half of the votes of all the owners;
 *               art. 664-36: if not reached but at least one third of all the votes are for, an immediate second vote
 *               is held in the same meeting at the simple majority;
 *  - double     art. 664-37: a majority of the owners in number, holding at least two thirds of all the votes;
 *  - unanimity  art. 664-38: all the votes of all the owners.
 * Owners whose votes are suspended (arrears of more than a year) are left out of every total, and the majority is
 * calculated on the remaining votes. Only owners with shares in the resolution's key take part.
 */
export const MAJORITY_ARTICLE: Record<Majority, string | null> = {
  none: null, simple: '664-34', absolute: '664-35', double: '664-37', unanimity: '664-38',
};

export interface TallyVoter {
  id: string;
  name: string;
  weight: number;
  suspended: boolean;
  attendance: Attendance;
  choice: VoteChoice | null;
}

export interface Tally {
  majority: Majority;
  round: 1 | 2;
  members: number;          // owners taking part (shares in the key, not suspended)
  totalVotes: number;       // their votes
  presentVotes: number;     // present, represented or voting remotely
  forVotes: number;
  againstVotes: number;
  abstainVotes: number;
  forCount: number;
  required: number;         // votes "for" needed
  adopted: boolean;
  secondVote: boolean;      // 664-36: second vote can be held now
  against: { id: string; name: string; weight: number }[];
  abstain: { id: string; name: string; weight: number }[];
  absent: { id: string; name: string; weight: number }[];
  suspended: { id: string; name: string; weight: number }[];
}

export function tally(majority: Majority, round: 1 | 2, voters: TallyVoter[]): Tally {
  const rule: Majority = round === 2 ? 'simple' : majority;
  const eligible = voters.filter((v) => v.weight > 0 && !v.suspended);
  const sum = (list: TallyVoter[]) => list.reduce((s, v) => s + v.weight, 0);
  const pick = (list: TallyVoter[]) => list.map((v) => ({ id: v.id, name: v.name, weight: v.weight }));
  const attending = eligible.filter((v) => v.attendance !== 'absent');
  const fors = eligible.filter((v) => v.choice === 'for');
  const againsts = eligible.filter((v) => v.choice === 'against');
  const abstains = eligible.filter((v) => v.choice === 'abstain');
  const totalVotes = sum(eligible);
  const forVotes = sum(fors);
  const againstVotes = sum(againsts);
  let required = 0;
  let adopted = false;
  switch (rule) {
    case 'simple':
      required = againstVotes + 1;
      adopted = forVotes > againstVotes;
      break;
    case 'absolute':
      required = Math.floor(totalVotes / 2) + 1;
      adopted = forVotes * 2 > totalVotes;
      break;
    case 'double':
      required = Math.ceil((totalVotes * 2) / 3);
      adopted = fors.length * 2 > eligible.length && forVotes * 3 >= totalVotes * 2;
      break;
    case 'unanimity':
      required = totalVotes;
      adopted = totalVotes > 0 && forVotes === totalVotes;
      break;
    case 'none':
      break;
  }
  const secondVote = majority === 'absolute' && round === 1 && !adopted && forVotes * 3 >= totalVotes && totalVotes > 0;
  return {
    majority, round, members: eligible.length, totalVotes, presentVotes: sum(attending),
    forVotes, againstVotes, abstainVotes: sum(abstains), forCount: fors.length, required, adopted, secondVote,
    against: pick(againsts), abstain: pick(abstains),
    absent: pick(eligible.filter((v) => v.attendance === 'absent')),
    suspended: pick(voters.filter((v) => v.weight > 0 && v.suspended)),
  };
}

/** Calendar days between two ISO dates (b − a). */
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export const MU_TZ = 'Indian/Mauritius';

/** ISO date of an instant in a time zone. */
export function dateIn(d: Date, timeZone = MU_TZ) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** "Tuesday 12 May 2026, 18:00 (Mauritius)" in the reader's language and time zone. */
export function formatWhen(d: Date, lang: 'en' | 'fr', timeZone = MU_TZ) {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
  } catch {
    tz = MU_TZ;
  }
  const s = new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', {
    timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(d);
  const zone = tz === MU_TZ ? (lang === 'fr' ? 'heure de Maurice' : 'Mauritius time') : tz.replace(/_/g, ' ');
  return `${s} (${zone})`;
}
