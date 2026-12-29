// The plugin's usage log: one JSON line per event. Writes are best-effort; a failing log never breaks a check.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** A judged candidate: answered from the cache, or by a call to the backend that took `latencyMs`. */
export interface JudgeEvent {
  rule: string;
  kind: string;
  file: string;
  line: number;
  fingerprint: string;
  cached: boolean;
  latencyMs?: number;
  /** Tokens, when the backend reports them. */
  usage?: { input_tokens: number; output_tokens: number };
  /** Size of the request's slice in characters: a cost proxy for backends without token counts. */
  sliceChars: number;
  p: number | null;
  error?: string;
}

export class UsageLog {
  constructor(private readonly path: string | undefined) {}

  write(event: string, fields: Record<string, unknown>) {
    if (!this.path) {
      return;
    }
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify({ ts: new Date().toISOString(), event, ...fields })}\n`);
    } catch {
      // A log that can't be written is skipped.
    }
  }
}
