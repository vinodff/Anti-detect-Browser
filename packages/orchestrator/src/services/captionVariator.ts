import Anthropic from '@anthropic-ai/sdk';

export interface CaptionVariants {
  original: string;
  variants: string[];
  model_used: string;
}

// Generate N semantically equivalent but lexically distinct caption variants.
// Each account in the portfolio that posts the same source content gets a
// different variant — the atomization requirement from PRD v2 §7.
export async function generateCaptionVariants(
  original: string,
  count: number = 5,
  apiKey?: string
): Promise<CaptionVariants> {
  const key = apiKey ?? process.env['ANTHROPIC_API_KEY'];
  if (!key) {
    throw new Error('ANTHROPIC_API_KEY not configured. Set it in Settings.');
  }

  const client = new Anthropic({ apiKey: key });

  // JSON.stringify prevents the caption from breaking out of the prompt if it contains quotes
  const prompt = `You are helping atomize social media content for brand safety. Take the following Instagram/YouTube caption and generate exactly ${count} semantically equivalent but lexically distinct variants. Each variant must:
- Convey the same core message and tone
- Use different wording, sentence structure, and phrasing
- Maintain the same approximate length (±20%)
- Preserve any emojis but optionally reorder or swap similar-meaning ones
- Vary hashtag order or use synonymous hashtags where present
- Sound natural and authentic, not machine-generated

Original caption: ${JSON.stringify(original)}

Respond with ONLY a JSON array of ${count} strings (the variants), nothing else. No explanations, no markdown, just the JSON array.`;

  // 30-second timeout with AbortController so the socket actually closes
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  let message;
  try {
    message = await client.messages.create(
      {
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
      },
      { signal: controller.signal }
    );
  } finally {
    clearTimeout(timeout);
  }

  const text = message.content[0]?.type === 'text' ? message.content[0].text : '[]';

  let variants: string[] = [];
  try {
    // Strip any markdown code fences if present
    const clean = text.replace(/^```(?:json)?\n?/m, '').replace(/```$/m, '').trim();
    variants = JSON.parse(clean) as string[];
    if (!Array.isArray(variants)) variants = [original];
  } catch {
    variants = [original];
  }

  // Ensure we have the requested count; pad with original if fewer
  while (variants.length < count) variants.push(original);
  variants = variants.slice(0, count);

  return {
    original,
    variants,
    model_used: 'claude-haiku-4-5-20251001',
  };
}

// Assign a unique caption variant to a specific profile by index.
// Deterministically maps profile index → variant so the same profile
// always gets the same variant for the same source caption.
export function assignVariantToProfile(
  variants: CaptionVariants,
  profileIndex: number
): string {
  if (variants.variants.length === 0) return variants.original;
  return variants.variants[profileIndex % variants.variants.length]!;
}
