import { z } from "zod";

// Source: Access Control BR7 (the reason is plain text, length-capped).
// C0 controls except line feed, DEL, C1 controls and bidirectional
// formatting characters are refused (BR7).
const hasControlChar = (s: string): boolean =>
  Array.from(s).some((ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return (
      code <= 0x09 ||
      (code >= 0x0b && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x200e && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    );
  });
export const BudgetResetReasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .refine((s) => !hasControlChar(s), "control characters are not allowed");
