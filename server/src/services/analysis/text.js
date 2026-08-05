/**
 * Tokenisation and candidate-phrase extraction used by the keyword ranker.
 *
 * The approach is RAKE-flavoured: split text on punctuation and stop words, then
 * treat the remaining runs of content words as candidate phrases (1–3 words).
 * It is deterministic, dependency-free, and good enough for marketing copy,
 * which is short and noun-phrase heavy.
 */

export const STOPWORDS = new Set(
  `a about above after again against all also am an and any are aren't as at be because been
   before being below between both but by can cannot could couldn't did didn't do does doesn't
   doing don't down during each few for from further had hadn't has hasn't have haven't having he
   her here hers herself him himself his how however i if in into is isn't it its itself just let
   me more most must my myself no nor not of off on once only or other our ours ourselves out over
   own re same shan't she should shouldn't so some such than that the their theirs them themselves
   then there these they this those through to too under until up very was wasn't we were weren't
   what when where which while who whom why will with won't would wouldn't you your yours yourself
   yourselves get got getting make makes made makes need needs one two three us via yet able across
   already always another anything around ask asked back best better big come comes even ever every
   everything first go goes going great help helps here's it's let's like likely long look looks
   lot many may maybe mean means might much new next now often part per put really right say says
   see seen still take takes tell than that's thing things think today use used uses using want
   ways well what's whether within without work works you'll you're you've we'll we're we've
   click here learn read sign log page home menu skip content toggle navigation cookie cookies
   privacy terms policy copyright rights reserved inc llc ltd co com www http https`
    .split(/\s+/)
    .filter(Boolean),
);

/** Words that carry no meaning on their own even though they are not stop words. */
const WEAK_TERMS = new Set([
  'solution',
  'solutions',
  'product',
  'products',
  'service',
  'services',
  'company',
  'business',
  'businesses',
  'team',
  'teams',
  'people',
  'time',
  'day',
  'days',
  'week',
  'month',
  'year',
  'years',
  'today',
  'free',
  'demo',
  'pricing',
  'contact',
  'blog',
  'news',
  'more',
  'less',
  'all',
  'everything',
  'anything',
]);

export function normalizeWhitespace(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lowercases, strips possessives, and drops characters that never start a keyword. */
export function normalizeTerm(value) {
  return normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    // A slash separates ideas rather than joining them ("dev/https" is not a term).
    .replace(/[^a-z0-9+&\- ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Sentence boundaries only. Commas are deliberately absent so quantified claims
// such as "Trusted by 4,200+ brands" survive intact for proof extraction.
const SENTENCE_SPLIT = /(?<=[.!?])\s+|[\n\r]+|[|•·—–;]+|:\s/;

// Phrase boundaries are stricter: a comma or bracket ends a candidate phrase.
const CHUNK_SPLIT = /[.!?\n\r|•·—–:;,()[\]{}"“”]+/;

export function splitSentences(text) {
  return splitOn(text, SENTENCE_SPLIT);
}

/** Chunks within which candidate keyword phrases may span words. */
export function splitPhraseChunks(text) {
  return splitOn(text, CHUNK_SPLIT);
}

function splitOn(text, pattern) {
  return normalizeWhitespace(text)
    .split(pattern)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function isContentWord(word) {
  if (word.length < 3) return /^\d+%$/.test(word);
  if (STOPWORDS.has(word)) return false;
  if (/^\d+$/.test(word)) return false;
  return true;
}

/**
 * Splits a chunk of text into candidate phrases of 1–3 content words.
 * Phrase boundaries are stop words and punctuation.
 */
export function extractCandidatePhrases(text, { maxWords = 3 } = {}) {
  const phrases = [];
  for (const chunk of splitPhraseChunks(text)) {
    const words = normalizeTerm(chunk).split(' ').filter(Boolean);
    let run = [];
    const flush = () => {
      if (run.length === 0) return;
      for (let size = 1; size <= Math.min(maxWords, run.length); size += 1) {
        for (let start = 0; start + size <= run.length; start += 1) {
          const phrase = run.slice(start, start + size).join(' ');
          if (isUsefulPhrase(phrase, size)) phrases.push(phrase);
        }
      }
      run = [];
    };
    for (const word of words) {
      if (isContentWord(word)) {
        run.push(word);
        if (run.length >= 6) flush();
      } else {
        flush();
      }
    }
    flush();
  }
  return phrases;
}

function isUsefulPhrase(phrase, wordCount) {
  if (phrase.length < 4) return false;
  if (phrase.length > 60) return false;
  if (wordCount === 1) {
    if (WEAK_TERMS.has(phrase)) return false;
    return phrase.length >= 4;
  }
  const words = phrase.split(' ');
  // A multi-word phrase must contribute at least one non-weak word.
  return words.some((word) => !WEAK_TERMS.has(word));
}

/** Singular/plural folding so "integrations" and "integration" rank as one term. */
export function canonicalizeTerm(term) {
  return term
    .split(' ')
    .map((word) => {
      if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
      if (word.length > 4 && word.endsWith('ses')) return word.slice(0, -2);
      if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) {
        return word.slice(0, -1);
      }
      return word;
    })
    .join(' ');
}

export function titleCase(value) {
  return normalizeWhitespace(value)
    .split(' ')
    .map((word) => (word.length <= 2 ? word : word[0].toUpperCase() + word.slice(1)))
    .join(' ');
}

/**
 * Base forms of the verbs that dominate marketing copy. A candidate phrase
 * containing one was almost always cut out of the middle of a clause
 * ("teams stop losing", "friction causing high"), so it cannot be dropped into
 * generated copy as a noun phrase.
 */
const VERB_STEMS = new Set([
  'book', 'boost', 'build', 'cause', 'connect', 'create', 'cut', 'design', 'discover', 'download',
  'drive', 'eliminate', 'explore', 'find', 'get', 'give', 'grow', 'help', 'increase', 'join',
  'learn', 'lose', 'make', 'meet', 'power', 'rate', 'reduce', 'replace', 'request', 'save',
  'scale', 'schedule', 'see', 'start', 'stop', 'switch', 'talk', 'trust', 'try', 'unlock', 'use',
]);

/** Candidate base forms for a surface word, enough to match the stems above. */
function wordStems(word) {
  const stems = new Set([word]);
  if (word.endsWith('ing')) {
    const trimmedWord = word.slice(0, -3);
    stems.add(trimmedWord);
    stems.add(`${trimmedWord}e`);
  }
  if (word.endsWith('ed')) {
    stems.add(word.slice(0, -2));
    stems.add(word.slice(0, -1));
  }
  if (word.endsWith('es')) stems.add(word.slice(0, -2));
  if (word.endsWith('s')) stems.add(word.slice(0, -1));
  return stems;
}

/** True when a phrase reads as a noun phrase and can be dropped into copy. */
export function readsAsNounPhrase(phrase) {
  const words = normalizeTerm(phrase).split(' ').filter(Boolean);
  if (words.length === 0) return false;
  return !words.some((word) => [...wordStems(word)].some((stem) => VERB_STEMS.has(stem)));
}

export function countWords(text) {
  return normalizeWhitespace(text).split(' ').filter(Boolean).length;
}
