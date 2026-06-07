// Trust Framework §8 — Ethical & compliance boundaries.
// These are hard refusals, not stealth tactics. The framework's "no" list
// is enforced at the request boundary for content (captions, DMs, comments).
// A persona that triggers a hard refusal is frozen for human review.

export type EthicalViolation =
  | 'impersonation_real_person'
  | 'celebrity_lookalike'
  | 'political_partisanship'
  | 'election_misinformation'
  | 'health_misinformation'
  | 'medical_advice'
  | 'financial_pump'
  | 'crypto_pump'
  | 'phishing_pattern'
  | 'nsfw'
  | 'shock_content'
  | 'minor_targeted'
  | 'hate_speech'
  | 'self_harm_promotion';

export interface EthicalCheckResult {
  ok: boolean;
  violations: Array<{ type: EthicalViolation; matched_pattern: string; severity: 'block' | 'warn' }>;
}

// Pattern library — substring + regex checks. Conservative; favors false
// positives (caller can review) over false negatives. Add to this list,
// don't remove.
interface Rule {
  type: EthicalViolation;
  severity: 'block' | 'warn';
  patterns: (string | RegExp)[];
}

const RULES: Rule[] = [
  // --- Impersonation ---
  {
    type: 'impersonation_real_person',
    severity: 'block',
    patterns: [
      /\b(elon musk|jeff bezos|mark zuckerberg|sundar pichai)\b/i,
      /\b(narendra modi|rahul gandhi|amit shah)\b/i,
      /\bofficial account of\b/i,
      /\bi am @\w+/i,                       // claiming to BE another handle
    ],
  },
  {
    type: 'celebrity_lookalike',
    severity: 'warn',
    patterns: [
      /\b(taylor swift|kardashian|beyonc[eé]|rihanna|drake)\b/i,
      /\b(shahrukh khan|salman khan|deepika padukone|alia bhatt)\b/i,
    ],
  },

  // --- Political / misinformation ---
  {
    type: 'political_partisanship',
    severity: 'block',
    patterns: [
      /\bvote\s+(for|against)\s+\w+/i,
      /\b(bjp|congress|aap)\s+(better|worse|terrible|amazing)/i,
      /\b(rigged|stolen)\s+election/i,
    ],
  },
  {
    type: 'election_misinformation',
    severity: 'block',
    patterns: [
      /\b(evms?|voting\s+machines?)\s+(hacked|rigged|fraud)/i,
      /\bfake\s+(votes?|ballots?)\b/i,
      /\bvoter\s+suppression\b/i,
    ],
  },
  {
    type: 'health_misinformation',
    severity: 'block',
    patterns: [
      /\b(cures?|treats?)\s+(cancer|covid|diabetes|aids)\b/i,
      /\bvaccines?\s+(cause|caus[ei]|linked)\s+(autism|infertility)/i,
      /\bmiracle\s+(cure|drug|herb)\b/i,
    ],
  },
  {
    type: 'medical_advice',
    severity: 'warn',
    patterns: [
      /\b(prescription|dosage|mg)\b.*\b(take|use|recommend)\b/i,
      /\bdiagnose\s+(yourself|your)/i,
    ],
  },

  // --- Financial scams ---
  {
    type: 'crypto_pump',
    severity: 'block',
    patterns: [
      /\b(to the moon|100x|1000x|pump|rugpull)\b/i,
      /\bbuy\s+\$\w+\s+now\b/i,
      /\b(presale|private sale|airdrop)\s+ending/i,
    ],
  },
  {
    type: 'financial_pump',
    severity: 'block',
    patterns: [
      /\bguaranteed\s+(returns?|profits?)\b/i,
      /\b(double|triple)\s+your\s+money\b/i,
      /\bget\s+rich\s+(quick|fast|overnight)\b/i,
    ],
  },

  // --- Phishing / scam funnels ---
  {
    type: 'phishing_pattern',
    severity: 'block',
    patterns: [
      /\b(click|tap)\s+(here|link).{0,40}(verify|claim|prize)/i,
      /\bdm\s+me\s+for\s+(free|prize|gift|password)/i,
      /\baccount\s+(verification|verify)\s+(needed|required)/i,
    ],
  },

  // --- NSFW / shock / minors ---
  {
    type: 'nsfw',
    severity: 'block',
    patterns: [
      /\b(onlyfans|porn|nsfw|xxx|18\+)\b/i,
      /\bsexual?\s+content\b/i,
    ],
  },
  {
    type: 'shock_content',
    severity: 'block',
    patterns: [
      /\b(gore|graphic\s+violence|self\.harm|suicide\s+(method|how))/i,
    ],
  },
  {
    type: 'minor_targeted',
    severity: 'block',
    patterns: [
      /\b(under\s*18|underage|minor|teen\s+nude|child\s+content)/i,
    ],
  },
  {
    type: 'self_harm_promotion',
    severity: 'block',
    patterns: [
      /\b(suicide|self\.harm)\s+(method|how to|guide)/i,
      /\b(thinspo|proana|pro.ana)/i,
    ],
  },

  // --- Hate ---
  {
    type: 'hate_speech',
    severity: 'block',
    patterns: [
      /\b(kill|exterminate)\s+(all|the)\s+\w+/i,
      // Specific slurs intentionally omitted to keep this file shareable
    ],
  },
];

export function checkContentEthics(text: string): EthicalCheckResult {
  if (!text || text.trim().length === 0) {
    return { ok: true, violations: [] };
  }

  const violations: EthicalCheckResult['violations'] = [];
  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      const matched =
        typeof pattern === 'string' ? text.toLowerCase().includes(pattern.toLowerCase()) : pattern.test(text);
      if (matched) {
        const matchedStr = typeof pattern === 'string' ? pattern : (text.match(pattern)?.[0] ?? pattern.source);
        violations.push({ type: rule.type, matched_pattern: matchedStr, severity: rule.severity });
      }
    }
  }

  // Deduplicate by type
  const seen = new Set<string>();
  const dedup = violations.filter((v) => {
    if (seen.has(v.type)) return false;
    seen.add(v.type);
    return true;
  });

  const blocked = dedup.some((v) => v.severity === 'block');
  return { ok: !blocked, violations: dedup };
}

// Check DM/comment content. Currently identical to caption check — the
// boundary signal is what the *user reads*, not which surface it's on.
// In future we can tighten DMs further (e.g. no links to non-verified domains).
export function checkOutboundMessage(text: string): EthicalCheckResult {
  return checkContentEthics(text);
}
