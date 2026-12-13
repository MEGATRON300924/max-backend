import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../middleware/errors.js';
import { generateGeminiDocumentContent } from '../services/ai.service.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveModelProfile } from '../services/model-routing.service.js';
import { reserveMaxCodeUsage, releaseMaxCodeUsage, type MaxCodeUsageReservation } from '../services/max-code-usage.service.js';

const router = Router();
router.use(requireAuth);

const documentWriterInstruction = [
  'You are MAX Document Writer. Create complete, accurate, polished file content.',
  'Return exactly one valid JSON object and no Markdown fences.',
  'Required fields: filename, format, title, content, rows, sheetName, files.',
  'Allowed formats: pdf, docx, xlsx, csv, json, html, md, txt, zip.',
  'Honor the requested file format. If the user asks for a PDF, set format to pdf.',
  'For text formats, content must be the complete finished document, not instructions.',
  'For spreadsheets, rows must be arrays with a header row. For zip, files must contain filename and complete content.',
  'For software project ZIPs, design a modular, idiomatic architecture with reusable widgets/components, shared services, models, routes, and focused files. Reuse the same component instead of duplicating it across pages. Include all essential files and resolve every local import; never omit required manifests or configuration files.',
  'For MAX Code project generation, use current official documentation research supplied in the prompt for framework versions and APIs. Return a complete nested project ZIP specification, not a plan or a handful of snippets. Do not claim that the archive was compiled or executed unless that actually happened.',
  'Use a safe filename without a path. Do not invent URLs or claim the file has been saved.',
  'For biographies of Zion Opaaje (MegaTron), use only established facts: Nigerian technology builder and student; founder of The Tron Forge Limited; creator of The MAX AI Ecosystem; builds software and AI products including MAX AI and TTFL Store. Do not invent awards, qualifications, employers, dates, or achievements.'
].join(' ');

function parseGeneratedJson(value: string): unknown {
  const raw = value.replace(/^\uFEFF/, '').trim()
    .replace(/^\x60{3}(?:json)?\s*/i, '')
    .replace(/\s*\x60{3}$/i, '')
    .trim();

  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    if (start < 0) throw new Error('Gemini did not return a JSON object');

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < raw.length; index += 1) {
      const char = raw[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) return JSON.parse(raw.slice(start, index + 1));
      }
    }
    throw new Error('Gemini returned incomplete JSON');
  }
}

const generatedDocumentSchema = z.object({
  filename: z.string().trim().min(1).max(180),
  format: z.enum(['pdf', 'docx', 'xlsx', 'csv', 'json', 'html', 'md', 'txt', 'zip']),
  title: z.string().max(180).optional(),
  content: z.unknown().optional(),
  rows: z.array(z.array(z.unknown())).max(10000).optional(),
  sheetName: z.string().max(31).optional(),
  files: z.array(z.object({
    filename: z.string().trim().min(1).max(500),
    content: z.string().max(2_000_000)
  })).max(500).optional()
}).passthrough().superRefine((spec, context) => {
  if (spec.format === 'zip' && !spec.files?.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['files'], message: 'A ZIP file must contain at least one file.' });
  }
  if (spec.format === 'xlsx' && !spec.rows?.length && spec.content === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['rows'], message: 'An Excel workbook requires tabular rows.' });
  }
  if (!['zip', 'xlsx'].includes(spec.format) && spec.content === undefined && !spec.rows?.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['content'], message: 'The requested document has no content.' });
  }
});

router.post('/generate-content', async (req, res, next) => {
  let codeReservation: MaxCodeUsageReservation | null = null;
  try {
    const input = z.object({ prompt: z.string().trim().min(1).max(20000), codingMode: z.boolean().optional().default(false) }).parse(req.body);
    const authRequest = req as AuthenticatedRequest;
    const principal = { authSubject: authRequest.auth?.subject, tier: authRequest.auth?.tier };
    if (input.codingMode) codeReservation = await reserveMaxCodeUsage(principal.authSubject);
    const modelProfile = await resolveModelProfile(principal, req.header('x-max-school-id'), input.codingMode);
    const maxOutputTokens = input.codingMode ? 32768 : 16000;
    const generated = await generateGeminiDocumentContent(input.prompt, documentWriterInstruction, maxOutputTokens, modelProfile);
    const parsed = generatedDocumentSchema.safeParse(parseGeneratedJson(generated.content));
    if (parsed.success && parsed.data.format === 'zip') {
      const fileLimit = input.codingMode ? 500 : 200;
      const perFileLimit = input.codingMode ? 1_000_000 : 2_000_000;
      if ((parsed.data.files?.length ?? 0) > fileLimit || (parsed.data.files ?? []).some(file => file.content.length > perFileLimit)) {
        throw new ApiError(502, 'DOCUMENT_PROJECT_LIMIT_EXCEEDED', input.codingMode
          ? 'The generated project exceeds MAX Code’s current per-file or file-count limit. Split the project into smaller modules and generate them as separate ZIPs.'
          : 'The generated ZIP exceeds the standard file-generation limit. Enable MAX Code for larger software projects.');
      }
    }
    if (!parsed.success) {
      throw new ApiError(502, 'DOCUMENT_INVALID_RESPONSE', 'MAX received an incomplete file specification. Please retry with a clearer request or split a large project into smaller parts.');
    }
    const content = JSON.stringify(parsed.data);

    codeReservation = null;
    res.json({ data: { content, provider: generated.provider, model: generated.model } });
  } catch (error) {
    // A failed generation should not consume a MAX Code request.
    if (codeReservation) await releaseMaxCodeUsage(codeReservation);
    next(error);
  }
});

export const filesRouter = router;
