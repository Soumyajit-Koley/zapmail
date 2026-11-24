import Papa from 'papaparse';
import type { Recipient } from '@/types/compose';

const STRICT_EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

const EMAIL_HEADER_KEYS = new Set([
  'email',
  'emails',
  'e-mail',
  'email_address',
  'emailaddress',
  'recipient',
  'recipients',
  'mail',
]);

export interface RecipientParseSummary {
  validRecipients: Recipient[];
  duplicateCount: number;
  invalidTokens: string[];
  isEmptyFile: boolean;
}

export function isValidEmailAddress(value: string): boolean {
  const normalized = value.trim();
  if (!normalized || normalized.length > 254) return false;
  return STRICT_EMAIL_REGEX.test(normalized);
}

function createRecipientId(email: string): string {
  return `rcpt-${email.toLowerCase()}`;
}

export function parseRecipientTokens(
  rawTokens: readonly string[],
  existingEmails: ReadonlySet<string>
): {
  added: Recipient[];
  duplicateCount: number;
  invalidTokens: string[];
} {
  const seen = new Set<string>(existingEmails);
  const added: Recipient[] = [];
  const invalidTokens: string[] = [];
  let duplicateCount = 0;

  for (const raw of rawTokens) {
    const cleaned = raw.trim().replace(/^["'<]+|["'>]+$/g, '');
    if (!cleaned) continue;

    // Skip obvious header labels when parsing headerless CSV/TXT lines
    if (EMAIL_HEADER_KEYS.has(cleaned.toLowerCase())) {
      continue;
    }

    const lower = cleaned.toLowerCase();

    if (!isValidEmailAddress(cleaned)) {
      invalidTokens.push(cleaned);
      continue;
    }

    if (seen.has(lower)) {
      duplicateCount += 1;
      continue;
    }

    seen.add(lower);
    added.push({
      id: createRecipientId(lower),
      email: lower,
      valid: true,
    });
  }

  return { added, duplicateCount, invalidTokens };
}

export function splitManualRecipientInput(rawInput: string): string[] {
  return rawInput
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function extractTokensFromCsvText(content: string): string[] {
  const parsed = Papa.parse<string[]>(content, {
    header: false,
    skipEmptyLines: 'greedy',
  });

  const rows = parsed.data;
  if (rows.length === 0) {
    return [];
  }

  const firstRow = rows[0] ?? [];
  const emailColumnIndices: number[] = [];

  firstRow.forEach((cell, index) => {
    const normalizedHeader = cell.trim().toLowerCase();
    if (EMAIL_HEADER_KEYS.has(normalizedHeader)) {
      emailColumnIndices.push(index);
    }
  });

  const tokens: string[] = [];

  if (emailColumnIndices.length > 0) {
    // CSV has explicit email column header(s)
    for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex] ?? [];
      for (const colIndex of emailColumnIndices) {
        const value = row[colIndex];
        if (typeof value === 'string' && value.trim()) {
          tokens.push(...splitManualRecipientInput(value));
        }
      }
    }
    return tokens;
  }

  // CSV without explicit email header: inspect cells across rows
  for (const row of rows) {
    for (const cell of row) {
      if (typeof cell === 'string' && cell.trim()) {
        const subTokens = splitManualRecipientInput(cell);
        for (const sub of subTokens) {
          if (sub.includes('@')) {
            tokens.push(sub);
          } else if (row.length === 1) {
            // Single-column file: surface invalid entries so user gets accurate feedback
            tokens.push(sub);
          }
        }
      }
    }
  }

  return tokens;
}

export async function parseRecipientsFromFile(
  file: File,
  existingRecipients: readonly Recipient[]
): Promise<RecipientParseSummary> {
  const rawContent = await file.text();
  if (!rawContent.trim()) {
    return {
      validRecipients: [],
      duplicateCount: 0,
      invalidTokens: [],
      isEmptyFile: true,
    };
  }

  const existingSet = new Set(
    existingRecipients.map((recipient) => recipient.email.toLowerCase())
  );

  const isCsv =
    file.name.toLowerCase().endsWith('.csv') ||
    file.type.toLowerCase().includes('csv');

  const rawTokens = isCsv
    ? extractTokensFromCsvText(rawContent)
    : splitManualRecipientInput(rawContent);

  if (rawTokens.length === 0) {
    return {
      validRecipients: [],
      duplicateCount: 0,
      invalidTokens: [],
      isEmptyFile: true,
    };
  }

  const { added, duplicateCount, invalidTokens } = parseRecipientTokens(
    rawTokens,
    existingSet
  );

  return {
    validRecipients: added,
    duplicateCount,
    invalidTokens,
    isEmptyFile: false,
  };
}
