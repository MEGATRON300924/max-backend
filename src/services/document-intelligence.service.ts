import { inflateRawSync } from 'node:zlib';
import { ApiError } from '../middleware/errors.js';

const MAX_EXPANDED = 25 * 1024 * 1024;
const MAX_TEXT = 150_000;

type Segment = { source: string; text: string };

function decodeXml(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)));
}
function xmlText(s: string) {
  return decodeXml(s.replace(/<w:tab\b[^>]*\/>/g, '\t').replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '').replace(/[\r\t ]+/g, ' ').trim());
}
function crc32(b: Buffer) {
  let c = 0xffffffff;
  for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0); }
  return (c ^ 0xffffffff) >>> 0;
}
function zipEntries(b: Buffer) {
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new ApiError(415, 'DOCUMENT_ARCHIVE_INVALID', 'Invalid Office document archive.');
  const count = b.readUInt16LE(end + 10), size = b.readUInt32LE(end + 12), start = b.readUInt32LE(end + 16);
  if (b.readUInt16LE(end + 4) || b.readUInt16LE(end + 6) || count > 200 || start + size > end)
    throw new ApiError(415, 'DOCUMENT_ARCHIVE_UNSUPPORTED', 'Unsupported Office archive layout.');
  const out = new Map<string, Buffer>(); let p = start, total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new ApiError(415, 'DOCUMENT_ARCHIVE_INVALID', 'Invalid archive directory.');
    const flags = b.readUInt16LE(p + 8), method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16);
    const compressed = b.readUInt32LE(p + 20), expanded = b.readUInt32LE(p + 24);
    const nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32);
    const ext = b.readUInt32LE(p + 38), local = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + nl);
    p += 46 + nl + el + cl;
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').includes('..') || (((ext >>> 16) & 0o170000) === 0o120000))
      throw new ApiError(415, 'DOCUMENT_ARCHIVE_PATH_INVALID', 'Unsafe path in Office archive.');
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new ApiError(415, 'DOCUMENT_ARCHIVE_ENCRYPTED', 'Password-protected Office files are not supported.');
    total += expanded;
    if (total > MAX_EXPANDED || expanded > MAX_EXPANDED || compressed > b.length || (method !== 0 && method !== 8))
      throw new ApiError(413, 'DOCUMENT_EXPANSION_LIMIT', 'Office document exceeds safe extraction limits.');
    if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) throw new ApiError(415, 'DOCUMENT_ARCHIVE_INVALID', 'Invalid archive entry.');
    const dataStart = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(dataStart, dataStart + compressed);
    if (dataStart + compressed > b.length) throw new ApiError(415, 'DOCUMENT_ARCHIVE_INVALID', 'Truncated archive entry.');
    let data: Buffer;
    try { data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: MAX_EXPANDED }); }
    catch { throw new ApiError(415, 'DOCUMENT_ARCHIVE_INVALID', 'Corrupt compressed archive entry.'); }
    if (data.length !== expanded || crc32(data) !== crc) throw new ApiError(415, 'DOCUMENT_ARCHIVE_INTEGRITY_ERROR', 'Office archive integrity check failed.');
    out.set(name, data);
  }
  return out;
}
function csvRows(s: string) {
  const first = s.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = [',', '\t', ';'].sort((a, b) => first.split(b).length - first.split(a).length)[0]!;
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '"') { if (quoted && s[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && ch === delimiter) { row.push(cell); cell = ''; }
    else if (!quoted && (ch === '\n' || ch === '\r')) { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); if (row.some(x => x)) rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  row.push(cell); if (row.some(x => x)) rows.push(row); return rows;
}

export function extractDocumentText(filename: string, mimeType: string, content: Buffer) {
  if (!content.length) throw new ApiError(400, 'DOCUMENT_EMPTY', 'The document is empty.');
  if (content.length > 10 * 1024 * 1024) throw new ApiError(413, 'DOCUMENT_TOO_LARGE', 'Documents above 10 MB cannot be processed.');
  const ext = filename.toLowerCase().split('.').pop() || '';
  let format = ext, segments: Segment[] = [];
  if (ext === 'pdf' || mimeType === 'application/pdf') throw new ApiError(415, 'DOCUMENT_REQUIRES_MULTIMODAL', 'PDF requires multimodal analysis.');
  if (ext === 'zip' || mimeType === 'application/zip' || mimeType === 'application/x-zip-compressed') {
    const archive = zipEntries(content);
    const readableExtensions = new Set([
      'txt','md','csv','tsv','json','html','htm','xml','log','js','mjs','cjs','css','scss','yaml','yml',
      'py','ipynb','sql','sh','bat','ps1','java','kt','swift','go','rs','c','h','cpp','hpp','cs','php','rb','dart','r','tex',
      'docx','xlsx','pptx'
    ]);
    for (const [entryName, entryContent] of archive) {
      const entryExt = entryName.toLowerCase().split('.').pop() || '';
      if (!readableExtensions.has(entryExt)) continue;
      try {
        const extracted = extractDocumentText(entryName, 'application/octet-stream', entryContent);
        if (extracted.segments.length) segments.push(...extracted.segments);
        else if (extracted.text.trim()) segments.push({ source: entryName, text: extracted.text });
      } catch {
        segments.push({ source: entryName, text: '[MAX could not extract this file. It may be corrupt or use an unsupported document feature.]' });
      }
    }
    if (!segments.length) throw new ApiError(415, 'DOCUMENT_ARCHIVE_NO_READABLE_FILES', 'This ZIP archive contains no supported text or Office documents. MAX can read source code, text, CSV, JSON, DOCX, XLSX and PPTX files inside ZIP archives.');
    format = 'zip';
  } else if (ext === 'docx' || mimeType.includes('wordprocessingml.document')) {
    if (content.subarray(0, 2).toString() !== 'PK') throw new ApiError(415, 'DOCUMENT_DOCX_INVALID', 'Invalid DOCX signature.');
    const xml = zipEntries(content).get('word/document.xml')?.toString('utf8');
    if (!xml) throw new ApiError(415, 'DOCUMENT_DOCX_INVALID', 'DOCX document body is missing.');
    segments = xml.split(/<\/w:p>/).map(xmlText).filter(Boolean).map((text, i) => ({ source: `${filename} — paragraph ${i + 1}`, text }));
    format = 'docx';
  } else if (ext === 'pptx' || mimeType.includes('presentationml.presentation')) {
    if (content.subarray(0, 2).toString() !== 'PK') throw new ApiError(415, 'DOCUMENT_PPTX_INVALID', 'Invalid PPTX signature.');
    const files = zipEntries(content);
    const slides = [...files.entries()]
      .filter(([name]) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort(([a], [b]) => Number(a.match(/slide(\d+)/i)?.[1] || 0) - Number(b.match(/slide(\d+)/i)?.[1] || 0));
    for (const [name, raw] of slides.slice(0, 200)) {
      const slideNumber = Number(name.match(/slide(\d+)/i)?.[1] || 0);
      const xml = raw.toString('utf8');
      const paragraphs = xml.split(/<\/a:p>/).map(xmlText).filter(Boolean);
      if (paragraphs.length) segments.push({ source: `${filename} — slide ${slideNumber}`, text: paragraphs.join('\n') });
    }
    if (!segments.length) throw new ApiError(415, 'DOCUMENT_PPTX_EMPTY', 'No readable slide text was found.');
    format = 'pptx';
  } else if (ext === 'xlsx' || mimeType.includes('spreadsheetml.sheet')) {
    if (content.subarray(0, 2).toString() !== 'PK') throw new ApiError(415, 'DOCUMENT_XLSX_INVALID', 'Invalid XLSX signature.');
    const files = zipEntries(content), sharedXml = files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '';
    const shared = [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m => xmlText(m[1] ?? ''));
    const wb = files.get('xl/workbook.xml')?.toString('utf8') ?? '', rel = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
    const links = new Map<string, string>();
    for (const m of rel.matchAll(/<Relationship\b([^>]*)\/?\s*>/g)) {
      const id = m[1]?.match(/Id="([^"]+)"/)?.[1], target = m[1]?.match(/Target="([^"]+)"/)?.[1];
      if (id && target && !target.startsWith('/') && !target.split('/').includes('..')) links.set(id, target.startsWith('xl/') ? target : 'xl/' + target);
    }
    const sheets = [...wb.matchAll(/<sheet\b([^>]*)\/?\s*>/g)].slice(0, 30);
    for (const [si, sheet] of sheets.entries()) {
      const attrs = sheet[1] ?? '', name = attrs.match(/name="([^"]+)"/)?.[1] ?? `Sheet ${si + 1}`;
      const rid = attrs.match(/r:id="([^"]+)"/)?.[1], target = rid ? links.get(rid) : undefined;
      const xml = target ? files.get(target)?.toString('utf8') : undefined;
      if (!xml) continue;
      for (const [ri, row] of [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].entries()) {
        const cells = [...(row[1] ?? '').matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map(c => {
          const type = c[1]?.match(/t="([^"]+)"/)?.[1], value = c[2]?.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
          const inline = c[2]?.match(/<is>([\s\S]*?)<\/is>/)?.[1];
          return type === 's' ? (shared[Number(value)] ?? '') : inline ? xmlText(inline) : decodeXml(value);
        });
        if (cells.some(x => x.trim())) segments.push({ source: `${filename} — sheet "${name}", row ${ri + 1}`, text: cells.join(' | ') });
      }
    }
    if (!segments.length) throw new ApiError(415, 'DOCUMENT_XLSX_EMPTY', 'No readable worksheet rows found.');
    format = 'xlsx';
  } else {
    const allowed = ['txt', 'md', 'csv', 'tsv', 'json', 'html', 'htm', 'xml', 'log', 'js', 'mjs', 'cjs', 'css', 'scss', 'yaml', 'yml', 'py', 'ipynb', 'sql', 'sh', 'bat', 'ps1', 'java', 'kt', 'swift', 'go', 'rs', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'rb', 'dart', 'r', 'tex'];
    if (!mimeType.startsWith('text/') && !['application/json', 'application/xml', 'application/csv'].includes(mimeType) && !allowed.includes(ext))
      throw new ApiError(415, 'DOCUMENT_TYPE_UNSUPPORTED', 'Supported formats: PDF, DOCX, XLSX, CSV, JSON, HTML, Markdown, XML and plain text.');
    let text = content.toString('utf8').replace(/^\uFEFF/, '');
    if (text.includes('\u0000')) throw new ApiError(415, 'DOCUMENT_BINARY_UNSUPPORTED', 'The file is not a supported text document.');
    if (ext === 'json' || mimeType === 'application/json') {
      try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { throw new ApiError(415, 'DOCUMENT_JSON_INVALID', 'Malformed JSON document.'); }
      format = 'json';
    } else if (['html', 'htm'].includes(ext) || mimeType === 'text/html') {
      text = decodeXml(text.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|li|h[1-6]|tr|br)>/gi, '\n').replace(/<[^>]+>/g, ' ')).trim();
      format = 'html';
    } else if (ext === 'csv' || mimeType === 'text/csv' || mimeType === 'application/csv') {
      segments = csvRows(text).map((row, i) => ({ source: `${filename} — row ${i + 1}`, text: row.join(' | ') })); format = 'csv';
    } else if (ext === 'xml' || mimeType.includes('xml')) { text = xmlText(text); format = 'xml'; }
    else format = ext === 'md' ? 'markdown' : 'text';
    if (!segments.length) segments = text.split(/\r?\n/).filter(x => x.trim()).map((text, i) => ({ source: `${filename} — line ${i + 1}`, text }));
  }
  const joined = segments.map(s => `[${s.source}]\n${s.text}`).join('\n\n');
  const truncated = joined.length > MAX_TEXT, bounded = joined.slice(0, MAX_TEXT);
  return { filename, format, text: bounded, segments: segments.filter(s => bounded.includes(s.text)).slice(0, 2000), truncated };
}
