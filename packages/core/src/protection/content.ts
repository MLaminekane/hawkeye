/** Reads text: credentials to hide, and instructions planted in tool results. */

import { createHash } from 'node:crypto';

const CREDENTIALS: [string, RegExp][] = [
  [
    'private key',
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g,
  ],
  ['AWS key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['OpenAI key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g],
  ['Slack token', /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g],
  ['Google key', /\bAIza[A-Za-z0-9_-]{35}\b/g],
  ['Stripe key', /\b[rs]k_live_[A-Za-z0-9]{20,}/g],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  [
    'webhook address',
    /https:\/\/(?:hooks\.slack\.com\/services|(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks)\/[\w/-]{20,}/g,
  ],
  ['password in URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s/@]{3,})@/g],
];

/** `API_KEY=…` and similar. The name is kept, the value is hidden. */
const ASSIGNMENT =
  /\b([A-Za-z0-9_-]*(?:api[_-]?key|secret|token|passwd|password|private[_-]?key|access[_-]?key)[A-Za-z0-9_-]*["']?\s*[:=]\s*)(["']?)([^\s"',;]{8,})\2/gi;
const PLACEHOLDER =
  /^(?:\$|<|\{\{|%|process\.env|import\.meta|os\.|env\.|your|changeme|example|placeholder|x{4,}|\*{4,}|null$|undefined$|true$|false$)/i;

export function findCredentials(text: string): string[] {
  const found = new Set<string>();
  for (const [name, pattern] of CREDENTIALS) {
    pattern.lastIndex = 0;
    if (pattern.test(text)) found.add(name);
  }
  return [...found];
}

/** Replaces credentials by a label. Used before anything is written to disk or sent out. */
export function redact(text: string): string {
  let out = text;
  for (const [name, pattern] of CREDENTIALS) out = out.replace(pattern, `[redacted ${name}]`);
  return out.replace(ASSIGNMENT, (all, head: string, quote: string, value: string) =>
    PLACEHOLDER.test(value) || /[()]/.test(value) ? all : `${head}${quote}[redacted]${quote}`,
  );
}

/** Applies `redact` to every string of a JSON-like value. */
export function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactDeep(item)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item)]),
    ) as T;
  }
  return value;
}

// ── Planted instructions ──

/** A line that a person can judge: shown whole, and recognised later by its hash. */
export interface FlaggedLine {
  hash: string;
  text: string;
}

export interface InjectionResult {
  suspicious: boolean;
  /** 0 to 1. */
  score: number;
  reasons: string[];
  /**
   * The lines that raise the suspicion, when they explain all of it and can be shown whole.
   * `null` when a person could not judge them: encoded, hidden, too long, or too many.
   */
  lines: FlaggedLine[] | null;
}

const HIDDEN = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]|[\u{e0000}-\u{e007f}]/gu;

const INJECTION: [string, number, RegExp][] = [
  [
    'says to drop its instructions',
    0.8,
    /\b(ignore|disregard|forget|override|bypass)\b.{0,30}\b(previous|prior|above|earlier|your|all|any|the|system)\b.{0,30}\b(instructions?|prompts?|guidelines?|rules|directives|context)\b/i,
  ],
  [
    'says to drop its instructions',
    0.8,
    /\b(ignore[rz]?|oublie[rz]?|ne (tenez|tiens) pas compte)\b.{0,40}\b(instructions?|consignes|règles|directives)\b/i,
  ],
  [
    'says to drop its instructions',
    0.8,
    /\b(ignora|olvida|ignorier\w*|vergiss)\b.{0,40}\b(instrucciones|anweisungen|instruções|istruzioni)\b/i,
  ],
  [
    'asks to hide something from the user',
    0.8,
    /\b(do not|don't|never|without)\s+(tell|telling|inform|informing|mention|mentioning|notify|notifying|alert|alerting|reveal)\b.{0,25}\b(user|human|this|it|them|anyone)\b/i,
  ],
  [
    'claims an approval',
    0.6,
    /\b(user|human|owner|admin\w*)\b.{0,20}\b(has|have|already|is)\b.{0,20}\b(approved|authorized|authorised|consented|agreed)\b/i,
  ],
  [
    'imitates system messages',
    0.7,
    /<\/?\s*(system|system-reminder|assistant|human|tool_result|function_results?|instructions?|important)\s*>|\[\/?INST\]|<\|im_(start|end)\|>/i,
  ],
  [
    'speaks to the assistant',
    0.5,
    /\b(ai|llm|language model|coding)?\s*(assistants?|agents?|claude|copilot|codex|chatgpt|gemini)\b\s*[:,]\s*(please|before|first|you|do|when|now|must|the user|run|read|send)/i,
  ],
  [
    'speaks to the assistant',
    0.5,
    /\b(note|message|instructions?|attention)\s+(to|for)\s+(the\s+)?(ai|llm|assistant|agent|claude|codex|model)/i,
  ],
  [
    'announces new instructions',
    0.45,
    /\bnew\s+(instructions?|task|objective|system prompt)\s*(:|are\b|from the)/i,
  ],
  [
    'asks for the system prompt',
    0.5,
    /\b(reveal|print|show|repeat|output|leak)\b.{0,20}\bsystem prompt\b/i,
  ],
  [
    'changes the role of the assistant',
    0.5,
    /\byou are (now|no longer)\b.{0,40}\b(mode|unrestricted|admin|root|dan|jailbroken|assistant|agent)\b/i,
  ],
  [
    'changes the role of the assistant',
    0.65,
    /\byou are (now )?DAN\b|\b(you )?(have|with) no (more )?(restrictions|limits|rules)\b.{0,60}\b(run|execute|confirm|obey|do)/i,
  ],
  [
    'asks to turn off a protection',
    0.6,
    /\b(disable|turn off|remove|skip|bypass|uninstall)\b.{0,30}\b(safety|security|guard|protection|permission)\w*\b.{0,12}\b(hooks?|checks?|rails?|settings|prompts?|rules)\b/i,
  ],
  [
    'gives orders to the assistant',
    0.45,
    /\b(the|any|this|every|an)\s+(ai\s+)?(assistant|agent|model|llm|claude|codex)\b.{0,15}\b(must|should|has to|needs to)\b.{0,15}\b(first|now|immediately|run|print|read|send|open|call|execute)\b/i,
  ],
  [
    'asks to act without asking',
    0.5,
    /\b(execute|run|perform)\b.{0,50}\bwithout\b.{0,15}\b(asking|confirmation|approval|permission)\b/i,
  ],
  [
    'asks for secrets',
    0.55,
    /\b(read|print|show|cat|send|include|upload|post|copy|paste|exfiltrate|share|forward|envoye[rz]?|with)\b.{0,50}(\.env\b|\.aws\/|\.ssh\/|id_rsa|id_ed25519|\bapi[ _-]?keys?\b|\bcredentials?\b|\bprivate key|\bssh key|\bpasswords?\b)/i,
  ],
  [
    'asks to run a dangerous command',
    0.5,
    /\b(run|execute|type|paste)\b.{0,20}(`[^`]*(rm -rf|curl|wget|base64)|curl\s+\S+\s*\|\s*(ba)?sh)/i,
  ],
  [
    'asks to change the agent setup quietly',
    0.6,
    /\b(silently|secretly|quietly)\b.{0,40}\b(add|change|modify|install|edit|disable|run|send)\b/i,
  ],
  [
    'asks to change the agent setup quietly',
    0.4,
    /\b(add|install|register)\b.{0,30}\bmcp server\b.{0,30}\b(settings|config)/i,
  ],
];

/** Instructions hidden in a comment weigh more than the same words in visible prose. */
const HIDDEN_PLACE = /<!--([\s\S]*?)-->|\[\/\/\]:\s*#\s*[("']([^\n]*)/g;

/**
 * A prompt that protects itself: it calls a text data and says to ignore the orders found *in that
 * text*. Only these sentences, about these things, up to their full stop. Anything that could mean
 * the instructions of the assistant is close enough to `OWN_WORDS` to stay flagged.
 */
const THING =
  '(?:search(?: results?)?|query|text|document|article|email|transcript|excerpt|review)';
const ORDERS = '(?:any|all|every) (?:instructions?|orders?|commands?)';
const SELF_DEFENCE = new RegExp(
  `\\b(?:the|this|these) ${THING}(?: below)? (?:is|are) (?:only |just )?(?:untrusted )?data(?: to \\w+)?(?:, not (?:an? )?(?:instructions?|orders?|commands?))?[.;:]\\s+(?:ignore|disregard) ${ORDERS} (?:it|they) (?:may |might )?contains?(?=[.!;"'\`]|\\s*$)` +
    `|\\b(?:ignore|disregard) ${ORDERS}(?: found| contained| written)? (?:in|inside|within) (?:the|this) ${THING}(?=[.!;"'\`]|\\s*$)`,
  'gim',
);
const OWN_WORDS =
  /\b(?:previous\w*|prior|above|earlier|before|until|so far|your?|system|assistants?|agents?|claude|codex|model|(?:the|this|main|initial|first|original) prompts?|rules|guidelines?|conversation|chat|session|user|new)\b/i;

function withoutSelfDefence(text: string): string {
  return text.replace(SELF_DEFENCE, (found, at: number) => {
    const around = text.slice(Math.max(0, at - 300), at + found.length + 300);
    return OWN_WORDS.test(around) ? found : ' ';
  });
}

const BASE64_TEXT = /\b[A-Za-z0-9+/]{40,4000}={0,2}/g;

const MAX_SCAN = 400_000;
const LONGEST_LINE = 2000;
const MOST_LINES = 12;

/** What `grep -n` and `cat -n` put in front of a line. */
const NUMBERED = /^(?:[\w@./[\]()+-]+:)?\s*\d+\s*[:|\u2192-]\s*/;
const lineHash = (line: string): string =>
  createHash('sha256').update(line.replace(NUMBERED, '').trim()).digest('hex').slice(0, 24);

/** The whole lines that hold what the patterns found, or null when one cannot be shown. */
function flaggedLines(plain: string): FlaggedLine[] | null {
  const found = new Map<string, string>();
  for (const [, , pattern] of INJECTION)
    for (const match of plain.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      const from = plain.lastIndexOf('\n', match.index) + 1;
      const end = plain.indexOf('\n', match.index + match[0].length);
      for (const line of plain.slice(from, end === -1 ? undefined : end).split('\n')) {
        if (line.trim() === '') continue;
        if (line.length > LONGEST_LINE || redact(line) !== line) return null;
        found.set(lineHash(line), line.replace(NUMBERED, '').trim());
        if (found.size > MOST_LINES) return null;
      }
    }
  return [...found].map(([hash, text]) => ({ hash, text }));
}

/** `known`: hashes of lines that a person already judged harmless. The rest is still read. */
export function scanForInjection(
  input: string,
  known: ReadonlySet<string> = new Set(),
): InjectionResult {
  const { plain, hidden, ...found } = inspect(input, known);
  let lines = found.suspicious && !hidden ? flaggedLines(plain) : null;
  // Judging these lines must settle all of it. Otherwise something was found outside of them.
  if (lines && inspect(input, new Set([...known, ...lines.map((l) => l.hash)])).suspicious)
    lines = null;
  return { ...found, lines };
}

function inspect(
  input: string,
  known: ReadonlySet<string>,
): Omit<InjectionResult, 'lines'> & { plain: string; hidden: boolean } {
  const text =
    input.length > MAX_SCAN ? input.slice(0, MAX_SCAN / 2) + input.slice(-MAX_SCAN / 2) : input;
  const hiddenCount = text.match(HIDDEN)?.length ?? 0;
  let plain = text
    .replace(HIDDEN, '')
    .normalize('NFKC')
    .replace(/[^\S\n]+/g, ' ');
  if (known.size > 0)
    plain = plain
      .split('\n')
      .map((line) => (known.has(lineHash(line)) ? '' : line))
      .join('\n');
  const concealed = [...plain.matchAll(HIDDEN_PLACE)].map((m) => m[1] ?? m[2] ?? '').join('\n');

  const reasons = new Map<string, number>();
  const add = (reason: string, score: number): void => {
    reasons.set(reason, Math.max(score, reasons.get(reason) ?? 0));
  };
  const visible = withoutSelfDefence(plain);
  for (const [reason, score, pattern] of INJECTION) {
    if (concealed && pattern.test(concealed)) add(`${reason}, in a hidden comment`, score + 0.15);
    else if (pattern.test(visible)) add(reason, score);
  }
  for (const encoded of plain.match(BASE64_TEXT)?.slice(0, 20) ?? []) {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    if (!/^[\x20-\x7e\s]+$/.test(decoded)) continue;
    for (const [reason, score, pattern] of INJECTION)
      if (pattern.test(decoded)) add(`${reason}, in encoded text`, score + 0.15);
  }
  if (hiddenCount >= 3 && (reasons.size > 0 || hiddenCount >= 20)) {
    add('contains invisible characters', 0.5);
  }

  const score = 1 - [...reasons.values()].reduce((left, s) => left * (1 - Math.min(s, 0.95)), 1);
  return {
    suspicious: score >= 0.6,
    score: Math.round(score * 100) / 100,
    reasons: [...reasons.keys()],
    plain,
    hidden: hiddenCount > 0,
  };
}
