// Long-term memory notes stored in workspace/MEMORY.md, one "- note" line each.
// Notes come from the agent memory tool, the sidebar form, uploaded files and
// GitHub memory files (MEMORY.md, CLAUDE.md, AGENTS.md, memory/*.md, ...).
import fs from 'node:fs';
import { searchGithubRepos } from './skills.js';

const GH_HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'manus-agent' };
export const MAX_MEMORY_FILE_BYTES = 300_000;

export function readNotes(file) {
  let content = '';
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return content
    .split('\n')
    .map((line) => line.replace(/^-\s*/, '').trim())
    .filter((line) => line && !line.startsWith('#'));
}

export function writeNotes(file, notes) {
  const idx = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  if (idx > 0) fs.mkdirSync(file.slice(0, idx), { recursive: true });
  fs.writeFileSync(file, `# Memory\n\n${notes.map((note) => `- ${note}`).join('\n')}\n`);
}

// Turn a text file (markdown, notes, bullets) into short single-line notes.
export function textToNotes(text) {
  const raw = String(text || '').replace(/\r\n?/g, '\n');
  if (raw.length > MAX_MEMORY_FILE_BYTES) {
    throw new Error('That file is too large for memory (max 300 KB).');
  }
  // Auto-detect and convert JSON, CSV, HTML, or plain text to notes.
  let content = raw;
  // JSON: extract string values as notes.
  try {
    const json = JSON.parse(raw);
    const strings = [];
    function collect(obj) {
      if (typeof obj === 'string') strings.push(obj);
      else if (Array.isArray(obj)) obj.forEach(collect);
      else if (obj && typeof obj === 'object') Object.values(obj).forEach(collect);
    }
    collect(json);
    if (strings.length > 0) content = strings.join('\n');
  } catch {
    // Not JSON: keep original.
  }
  // HTML: strip tags.
  if (/<[a-zA-Z][^>]*>/.test(content)) {
    content = content.replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, '\n')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"');
  }
  // CSV: convert rows to notes.
  if (/^([^\n]*,){1,}/.test(content.trim())) {
    const lines = content.split('\n').filter((l) => l.trim());
    if (lines.length > 1) {
      const header = lines[0].split(',').map((h) => h.trim());
      const rows = lines.slice(1).map((row) => {
        const cols = row.split(',').map((c) => c.trim());
        return cols.map((c, i) => `${header[i] || `col${i}`}: ${c}`).join(', ');
      });
      content = rows.join('\n');
    }
  }
  const notes = [];
  for (const block of content.split(/\n\s*\n/)) {
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter(
        (line) =>
          line &&
          !/^```/.test(line) &&
          !/^([-*_])\1{2,}$/.test(line) &&
          !/^\|?\s*:?-{2,}/.test(line)
      );
    if (lines.length === 0) continue;
    let line = lines
      .map((l) =>
        l
          .replace(/^#{1,6}\s*/, '')
          .replace(/^[-*+]\s+/, '')
          .replace(/^\d+[.)]\s+/, '')
          .replace(/^>\s*/, '')
          .trim()
      )
      .filter(Boolean)
      .join(' ');
    line = line.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    while (line.length > 500) {
      let cut = line.lastIndexOf('. ', 480);
      if (cut < 200) cut = line.lastIndexOf(' ', 480);
      if (cut < 200) cut = 480;
      notes.push(line.slice(0, cut + 1).trim());
      line = line.slice(cut + 1).trim();
    }
    if (line) notes.push(line);
    if (notes.length >= 80) break;
  }
  return notes.filter(Boolean).slice(0, 80);
}

// Add notes to the memory file. Duplicate notes (same text, any case) are skipped.
export function addNotes(file, newNotes) {
  const notes = readNotes(file);
  const seen = new Set(notes.map((n) => n.toLowerCase()));
  let added = 0;
  let skipped = 0;
  for (const raw of newNotes) {
    const note = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!note) continue;
    const key = note.toLowerCase();
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    notes.push(note);
    added += 1;
  }
  if (added > 0) writeNotes(file, notes);
  return { added, skipped, notes };
}

// ---------- GitHub memory files ----------

function isMemoryPath(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (/(^|\/)(node_modules|vendor|dist|build|\.git|\.github)\//.test(lower)) return false;
  const base = lower.split('/').pop();
  if (['memory.md', 'claude.md', 'agents.md', 'gemini.md', 'copilot-instructions.md', '.cursorrules', '.windsurfrules'].includes(base)) {
    return true;
  }
  return /(^|\/)(memory|memories)\/[^/]+\.md$/.test(lower);
}

// Search GitHub repos and list memory-style files in them.
export async function findMemoryFilesOnGithub(query, webRequest, { maxRepos = 4, maxFiles = 24 } = {}) {
  const q = String(query || '').trim() || 'claude memory';
  const repos = await searchGithubRepos(q, webRequest, maxRepos);
  const lists = await Promise.all(
    repos.map(async (r) => {
      const [owner, repo] = String(r.full_name || '').split('/');
      if (!owner || !repo) return [];
      try {
        const res = await webRequest(
          `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(r.branch || 'main')}?recursive=1`,
          { headers: GH_HEADERS, timeoutMs: 25_000 }
        );
        if (res.status !== 200) return [];
        const data = JSON.parse(res.text);
        const paths = (Array.isArray(data.tree) ? data.tree : [])
          .filter((t) => t.type === 'blob' && isMemoryPath(t.path))
          .map((t) => t.path)
          .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
          .slice(0, 8);
        return paths.map((p) => ({
          repo: r.full_name,
          repoUrl: r.url,
          repoStars: r.stars,
          branch: r.branch || 'main',
          path: p,
          url: `https://raw.githubusercontent.com/${owner}/${repo}/${r.branch || 'main'}/${p}`,
        }));
      } catch {
        return [];
      }
    })
  );
  const all = lists.flat().slice(0, maxFiles);
  const withMeta = await Promise.all(
    all.map(async (item) => {
      const name = String(item.path.split('/').pop() || 'memory').replace(/\.md$/i, '').replace(/^\./, '') || 'memory';
      try {
        const res = await webRequest(item.url, { timeoutMs: 20_000 });
        if (res.status !== 200) return { ...item, name, description: '' };
        const body = res.text.replace(/^---[\s\S]*?---\s*/, '');
        const first =
          body
            .split('\n')
            .map((l) => l.trim().replace(/^[#>*\-\s]+/, '').trim())
            .find((l) => l.length > 2) || '';
        return { ...item, name, description: first.slice(0, 140) };
      } catch {
        return { ...item, name, description: '' };
      }
    })
  );
  const seen = new Set();
  return withMeta.filter((item) => {
    const key = `${item.repo}|${item.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Accept a raw GitHub link or a github.com/.../blob/... link and return the raw URL.
export function toRawGithubUrl(url) {
  const u = String(url || '').trim();
  if (/^https:\/\/raw\.githubusercontent\.com\//i.test(u)) return u;
  const m = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/.exec(u);
  if (m) return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}/${m[4]}`;
  return '';
}

export async function fetchMemoryFileFromGithub(url, webRequest) {
  const raw = toRawGithubUrl(url);
  if (!raw) throw new Error('Send a GitHub file link (raw link or a link with /blob/).');
  const res = await webRequest(raw, { timeoutMs: 25_000 });
  if (res.status === 404) throw new Error(`Memory file not found: ${raw}`);
  if (res.status < 200 || res.status >= 300) throw new Error(`GitHub returned status ${res.status}.`);
  if (res.text.length > MAX_MEMORY_FILE_BYTES) throw new Error('That file is too large for memory (max 300 KB).');
  if (/^\s*<(!doctype|html)/i.test(res.text)) throw new Error('That link returns a web page, not a memory file.');
  return res.text;
}
