const USER_MESSAGE_SELECTOR =
  'user-query, user-query-content, .user-query-container, .query-text, .msg-user, [data-message-author-role="user"]';
const MODEL_REPLY_SELECTOR =
  'model-response, message-content, .model-response-text, .msg-model, [data-message-author-role="model"], [data-message-author-role="assistant"]';

export function isCodeInModelReply(codeEl) {
  if (!codeEl || typeof codeEl.closest !== "function") return false;
  if (codeEl.closest(USER_MESSAGE_SELECTOR)) return false;
  return Boolean(codeEl.closest(MODEL_REPLY_SELECTOR));
}

const POSIX_ROOT_PREFIX_RE =
  /^\/(home|mnt|Users|tmp|var|opt|srv|media|run|workspace|workspaces|projects|data|etc|usr|root|Volumes)\//;
const WINDOWS_ABS_PATH_RE = /^[a-zA-Z]:[\\/][^<>:"|?*\r\n]+$/;
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?:\/\/|mailto:|data:)/i;
const SHELL_META_RE = /[|&;<>`$]/;
const LINE_SUFFIX_RE = /(?::\d+(?:[-:]\d+)?|#L\d+(?:-L?\d+)?)$/;
const REL_FILE_EXT_RE = /\.[a-zA-Z0-9]{1,10}$/;
const KNOWN_ROOT_FILE_RE =
  /^(?:README|LICENSE|CHANGELOG|CONTRIBUTING|Makefile|Dockerfile|docker-compose|Gemfile|Procfile|SKILL|AGENTS|CLAUDE|GEMINI|package|package-lock|pnpm-lock|yarn|tsconfig|jsconfig|pyproject|Cargo|go|requirements|setup|manifest|project)(?:\.[a-zA-Z0-9._-]+)?$/i;
const BARE_FILE_NAME_RE =
  /^[a-zA-Z0-9._-]+\.(?:md|txt|json|jsonc|ya?ml|toml|ini|env|sh|ps1|bat|py|js|mjs|cjs|ts|tsx|jsx|css|scss|html|xml|svg|png|jpe?g|webp|gif|mp4|mov|mp3|wav|pdf|gd|tscn|tres|cfg|lock|sql|rs|go|java|c|cpp|h|hpp)$/i;
const REL_DIR_PREFIX_RE =
  /^(?:\.[\\/]|(?:src|docs|backend|frontend|extension|plugins|scripts|skills|tests?|assets|public|components|pages|lib|app|config|dist|out|build|packages|remotion-promo|voiceover)[\\/])/i;
const DOMAIN_LIKE_RE = /^(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|ai|app|gov|edu|cn|co|me|local|invalid|example)$/i;

function extractRevealParentDir(resolvedPath) {
  if (!resolvedPath || typeof resolvedPath !== "string") return "";
  const trimmed = resolvedPath.replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  if (/[\\/]$/.test(resolvedPath)) return trimmed;
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash <= 0) return "";
  const lastSeg = trimmed.slice(lastSlash + 1);
  if (!REL_FILE_EXT_RE.test(lastSeg) && !KNOWN_ROOT_FILE_RE.test(lastSeg)) return "";
  return trimmed.slice(0, lastSlash);
}

export function extractRevealableLocalPath(
  rawText,
  { projects = [], hasWorkspace = false, parentDir = "" } = {}
) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (/[\r\n\t\0]/.test(trimmed)) return null;
  if (URL_SCHEME_RE.test(trimmed)) return null;
  if (SHELL_META_RE.test(trimmed)) return null;
  if (trimmed.startsWith("-") || trimmed.startsWith("//") || trimmed.startsWith("\\\\")) return null;

  const candidate = trimmed.replace(LINE_SUFFIX_RE, "");
  if (!candidate || candidate === "/" || candidate === "." || candidate === "..") return null;

  if (WINDOWS_ABS_PATH_RE.test(candidate)) {
    return candidate;
  }

  if (candidate.startsWith("/")) {
    const projectRoots = (Array.isArray(projects) ? projects : [])
      .map((p) => String(p?.path ?? "").replace(/\/+$/, ""))
      .filter((p) => p.startsWith("/") && p.length > 1);
    if (projectRoots.some((root) => candidate === root || candidate.startsWith(`${root}/`))) {
      return candidate;
    }
    if (POSIX_ROOT_PREFIX_RE.test(candidate)) {
      return candidate;
    }
    if (/^\/[^/\s]+\/[^/\s]+\.[a-zA-Z0-9]{1,10}$/.test(candidate)) {
      return candidate;
    }
    return null;
  }

  if (candidate.startsWith("../") || candidate.startsWith("..\\") || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(candidate)) {
    return null;
  }
  if (candidate.includes("://") || candidate.includes("()")) return null;

  const hasSep = candidate.includes("/") || candidate.includes("\\");
  if (hasSep) {
    if (!hasWorkspace) return null;
    if (/\s{2,}/.test(candidate)) return null;
    const segments = candidate.split(/[\\/]/).filter(Boolean);
    if (segments.length === 0) return null;
    const first = segments[0];
    const last = segments[segments.length - 1];
    if (/\s/.test(first) && !REL_FILE_EXT_RE.test(last)) return null;
    if (REL_FILE_EXT_RE.test(last) || candidate.endsWith("/") || candidate.endsWith("\\") || REL_DIR_PREFIX_RE.test(candidate)) {
      return candidate;
    }
    return null;
  }

  if (!/\s/.test(candidate) && !DOMAIN_LIKE_RE.test(candidate)) {
    const cleanParent = String(parentDir ?? "").trim().replace(/[\\/]+$/, "");
    if (cleanParent && (BARE_FILE_NAME_RE.test(candidate) || KNOWN_ROOT_FILE_RE.test(candidate))) {
      const sep = WINDOWS_ABS_PATH_RE.test(cleanParent) ? "\\" : "/";
      return `${cleanParent}${sep}${candidate}`;
    }
    if (hasWorkspace && KNOWN_ROOT_FILE_RE.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

export { extractRevealParentDir };
