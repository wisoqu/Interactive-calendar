/**
 * A small, dependency-free profanity filter for the classroom chat.
 *
 * The filter is intentionally conservative: it matches whole Russian swear
 * roots and a short list of common English words. Inflected forms are covered
 * by the root plus a suffix. The original message is not stored anywhere; the
 * server writes the already-filtered text, so the author cannot recover the
 * removed words from the API.
 */

const PROFANITY_PATTERN =
  /(?<![\p{L}])(?:ху[йяеё]\p{L}*|пизд\p{L}*|бля[дт]\p{L}*|еб[аеёиу]\p{L}*|ёб\p{L}*|сук[аи]\p{L}*|пидо[рл]\p{L}*|гандон\p{L}*|залуп\p{L}*|мудак\p{L}*|мудил\p{L}*|долбо[её]б\p{L}*|охуе\p{L}*|нахуй\p{L}*|похуй\p{L}*|fuck\p{L}*|shit\p{L}*|bitch\p{L}*|asshole\p{L}*)(?![\p{L}])/giu;

export interface ProfanityFilterResult {
  text: string;
  count: number;
}

/**
 * Replaces every matched word with `***`. Punctuation and spacing survive, so
 * the sentence still reads naturally and the author can see what was removed.
 */
export function filterProfanity(input: string): ProfanityFilterResult {
  let count = 0;
  const text = input.replace(PROFANITY_PATTERN, () => {
    count += 1;
    return "***";
  });
  return { text, count };
}
