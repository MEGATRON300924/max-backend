const CODE_FILE_EXTENSION = /\.(?:c|cc|cpp|cs|dart|go|h|hpp|html|java|js|jsx|kt|mjs|php|py|rb|rs|sql|swift|ts|tsx|vue|svelte|css|scss|sh|json|yaml|yml)$/i;
const CODING_TERMS = /\b(?:code|coding|program(?:ming)?|developer|software|website|web app|mobile app|android app|ios app|api|backend|back-end|frontend|front-end|database|sql|javascript|typescript|python|java|kotlin|dart|flutter|react|next\.js|node(?:\.js)?|html|css|github|repository|repo|function|script|component|debug|debugging|bug|error|stack trace|refactor|deploy|deployment|compile|compiler|sdk|integration|terminal|command line|cli|automation|bot|algorithm|query|schema|endpoint)\b/i;
const BUILD_TASK = /\b(?:build|create|make|write|implement|develop|design|fix|debug|refactor|review|optimi[sz]e|test|deploy|run|compile|generate)\b.{0,100}\b(?:app|application|site|website|page|dashboard|platform|tool|service|component|api|backend|frontend|bot|script|program|function|database|query|schema|endpoint|feature|project|extension|plugin)\b/i;

export function isCodingIntent(content: unknown, fileNames: unknown[] = []): boolean {
  const prompt = String(content || '').replace(/^\s*(?:hey|hi|hello|max)[,!.\s]*/i, '').trim();
  if (!prompt) return false;
  if (/\`\`\`/.test(prompt)) return true;
  if (CODING_TERMS.test(prompt) || BUILD_TASK.test(prompt)) return true;
  const hasCodeFile = fileNames.some(name => CODE_FILE_EXTENSION.test(String(name || '').trim()));
  return hasCodeFile && /\b(?:review|read|explain|fix|debug|refactor|modify|update|edit|analyse|analyze|improve|understand|inspect)\b/i.test(prompt);
}
