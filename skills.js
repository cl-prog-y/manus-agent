// Skills library: reusable instruction sets (SKILL.md), like Manus / Claude skills.
// A skill is a folder with a SKILL.md file that starts with front matter:
//   ---
//   name: web-research
//   description: How to research a topic on the web.
//   ---
//   instructions for the agent...
import fs from 'node:fs';
import path from 'node:path';

const GH_HEADERS = { Accept: 'application/vnd.github+json', 'User-Agent': 'manus-agent' };

export function sanitizeSkillName(name) {
  return (
    String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'skill'
  );
}

export function parseSkill(text, fallbackName = 'skill') {
  const source = String(text || '');
  let name = fallbackName;
  let description = '';
  let body = source;
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source);
  if (match) {
    body = match[2];
    for (const line of match[1].split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const value = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (key === 'name' && value) name = value;
      if (key === 'description' && value) description = value;
    }
  }
  const content = body.trim();
  if (!description) {
    description = content.split('\n').find((l) => l.trim() && !l.startsWith('#'))?.trim().slice(0, 140) || '';
  }
  return { name: sanitizeSkillName(name), description, content };
}

export class SkillStore {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }

  list() {
    const skills = [];
    let entries = [];
    try {
      entries = fs.readdirSync(this.dir, { withFileTypes: true });
    } catch {
      return skills;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(this.dir, entry.name, 'SKILL.md');
      try {
        const text = fs.readFileSync(file, 'utf8');
        const skill = parseSkill(text, entry.name);
        let source = '';
        try {
          source = JSON.parse(fs.readFileSync(path.join(this.dir, entry.name, 'meta.json'), 'utf8')).source || '';
        } catch {
          source = '';
        }
        skills.push({ ...skill, dir: entry.name, source });
      } catch {
        // Folder without SKILL.md: skip.
      }
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name) {
    const wanted = sanitizeSkillName(name);
    return this.list().find((s) => s.name === wanted || s.dir === wanted) || null;
  }

  save(text, fallbackName = 'skill', source = '') {
    const skill = parseSkill(text, fallbackName);
    if (!skill.content) throw new Error('The skill has no instructions.');
    if (skill.content.length > 60_000) throw new Error('The skill is too large.');
    const dir = path.join(this.dir, skill.name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${skill.name}\ndescription: ${skill.description.replace(/\n/g, ' ')}\n---\n\n${skill.content}\n`, 'utf8');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ source, installedAt: new Date().toISOString() }, null, 2), 'utf8');
    return { ...skill, dir: skill.name, source };
  }

  remove(name) {
    const skill = this.get(name);
    if (!skill) return false;
    fs.rmSync(path.join(this.dir, skill.dir), { recursive: true, force: true });
    return true;
  }

  catalogText() {
    const list = this.list();
    if (list.length === 0) return '(no skills installed)';
    return list.map((s) => `- ${s.name}: ${s.description || '(no description)'}`).join('\n');
  }
}

// ---------- GitHub helpers ----------

// Understand a skill reference: raw URL, blob link, tree link, repo link or owner/repo.
export function githubRefInfo(ref) {
  let r = String(ref || '').trim();
  if (!r) return null;
  if (/^[\w.-]+\/[\w.-]+$/.test(r)) r = `https://github.com/${r}`;
  if (r.startsWith('https://raw.githubusercontent.com/')) return { kind: 'raw', url: r };
  const m = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)(?:\/(blob|tree)\/([^/?#]+)(?:\/([^?#]*))?)?\/?$/.exec(r);
  if (!m) return null;
  const owner = m[1];
  const repo = m[2].replace(/\.git$/, '');
  const type = m[3] || '';
  const branch = m[4] || '';
  const rest = (m[5] || '').replace(/^\/+|\/+$/g, '');
  if (type === 'blob') return { kind: 'blob', owner, repo, branch, path: rest };
  if (type === 'tree') return { kind: 'tree', owner, repo, branch, dir: rest };
  return { kind: 'repo', owner, repo, branch: '', dir: '' };
}

async function getDefaultBranch(repo, webRequest) {
  try {
    const res = await webRequest(`https://api.github.com/repos/${repo.owner}/${repo.repo}`, { headers: GH_HEADERS, timeoutMs: 20_000 });
    if (res.status === 200) {
      const data = JSON.parse(res.text);
      if (typeof data.default_branch === 'string' && data.default_branch) return data.default_branch;
    }
  } catch {
    // Fall through.
  }
  return '';
}

// List SKILL.md files in a repo (or under one folder of it).
export async function listSkillFiles(repo, dir = '', webRequest, limit = 50) {
  let branch = repo.branch || '';
  if (!branch) branch = (await getDefaultBranch(repo, webRequest)) || '';
  const branches = branch ? [branch] : ['main', 'master'];
  const prefix = String(dir || '').replace(/^\/+|\/+$/g, '');
  for (const b of branches) {
    try {
      const res = await webRequest(
        `https://api.github.com/repos/${repo.owner}/${repo.repo}/git/trees/${encodeURIComponent(b)}?recursive=1`,
        { headers: GH_HEADERS, timeoutMs: 25_000 }
      );
      if (res.status !== 200) continue;
      const data = JSON.parse(res.text);
      let paths = (Array.isArray(data.tree) ? data.tree : [])
        .filter((t) => t.type === 'blob' && /(^|\/)SKILL\.md$/i.test(t.path || ''))
        .map((t) => t.path);
      if (prefix) paths = paths.filter((p) => p === `${prefix}/SKILL.md` || p.startsWith(prefix + '/'));
      paths.sort((a, b2) => a.split('/').length - b2.split('/').length || a.localeCompare(b2));
      return paths.slice(0, limit).map((p) => ({
        branch: b,
        path: p,
        url: `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${b}/${p}`,
      }));
    } catch {
      // Try the next branch.
    }
  }
  return [];
}

// Download exactly one SKILL.md and save it. Throws when the file is missing.
async function fetchSkillFromUrl(store, url, webRequest, missingMessage = '') {
  const res = await webRequest(url, { timeoutMs: 25_000 });
  if (res.status === 404) {
    throw new Error(missingMessage ? `${missingMessage}` : `Skill file not found: ${url}`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`GitHub returned status ${res.status} for ${url}`);
  }
  const text = res.text;
  if (text.length > 200_000) throw new Error('That SKILL.md file is too large.');
  if (/^\s*<(!doctype|html)/i.test(text)) {
    throw new Error(`That link returns a web page, not a SKILL.md file: ${url}`);
  }
  const fallback = url.split('/').slice(-2, -1)[0] || 'skill';
  return store.save(text, fallback, url);
}

// Install a skill from GitHub.
// Returns { skill } when installed, or { choices: [{ path, branch, url }] } when the
// repo has more than one SKILL.md and no exact path was picked.
// A link to an exact SKILL.md file never falls back to another skill.
export async function installSkillFromGithub(store, ref, webRequest, options = {}) {
  const info = githubRefInfo(ref);
  if (!info) {
    throw new Error('Use a GitHub repo (owner/repo), a github.com link, a /blob/ link to SKILL.md, or a raw.githubusercontent.com link.');
  }
  const pickPath = typeof options.path === 'string' ? options.path.trim().replace(/^\/+/, '') : '';

  // 1. Exact file link: only that file, no fallback.
  if (info.kind === 'raw' || info.kind === 'blob') {
    if (info.kind === 'blob') {
      if (!info.path || !/\.md$/i.test(info.path)) {
        throw new Error('That GitHub link does not point to a .md file. Use a link to a SKILL.md file, or a link to the repo.');
      }
      const url = `https://raw.githubusercontent.com/${info.owner}/${info.repo}/${info.branch}/${info.path}`;
      const skill = await fetchSkillFromUrl(store, url, webRequest, `Skill file not found: ${info.path} in ${info.owner}/${info.repo} (branch ${info.branch}). Nothing was installed.`);
      return { skill };
    }
    const skill = await fetchSkillFromUrl(store, info.url, webRequest, `Skill file not found: ${info.url} Nothing was installed.`);
    return { skill };
  }

  // 2. A repo link plus a path picked by the user: install exactly that file.
  if (pickPath) {
    const branch = info.branch || (await getDefaultBranch({ owner: info.owner, repo: info.repo }, webRequest)) || 'main';
    const url = `https://raw.githubusercontent.com/${info.owner}/${info.repo}/${branch}/${pickPath}`;
    const skill = await fetchSkillFromUrl(store, url, webRequest, `Skill file not found: ${pickPath} in ${info.owner}/${info.repo} (branch ${branch}). Nothing was installed.`);
    return { skill };
  }

  // 3. Repo or folder link: list the SKILL.md files. One -> install it, many -> let the user pick.
  const dir = info.kind === 'tree' ? info.dir : '';
  const found = await listSkillFiles(
    { owner: info.owner, repo: info.repo, branch: info.branch || '' },
    dir,
    webRequest
  );
  if (found.length === 0) {
    throw new Error(`No SKILL.md file was found in ${info.owner}/${info.repo}${dir ? `/${dir}` : ''}. Nothing was installed.`);
  }
  if (found.length === 1) {
    const skill = await fetchSkillFromUrl(store, found[0].url, webRequest);
    return { skill };
  }
  return {
    choices: found.map((f) => ({ path: f.path, branch: f.branch, url: f.url })),
  };
}

// Search GitHub repositories (public API, no token needed).
export async function searchGithubRepos(query, webRequest, limit = 5) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${limit}`;
  const res = await webRequest(url, { headers: GH_HEADERS, timeoutMs: 30_000 });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`GitHub search failed with status ${res.status}.${res.status === 403 || res.status === 429 ? ' Rate limit hit; try again later.' : ''}`);
  }
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error('GitHub search returned a bad answer.');
  }
  return (Array.isArray(data.items) ? data.items : []).map((r) => ({
    full_name: r.full_name,
    url: r.html_url,
    description: r.description || '',
    stars: r.stargazers_count || 0,
    language: r.language || '',
    branch: r.default_branch || 'main',
  }));
}

// Search GitHub for skills: find SKILL.md files in the best repos, with name and description.
export async function findSkillsOnGithub(query, webRequest, { maxRepos = 4, maxSkills = 24 } = {}) {
  const q = String(query || '').trim() || 'claude skills';
  const repos = await searchGithubRepos(q, webRequest, maxRepos);
  const lists = await Promise.all(
    repos.map(async (r) => {
      const [owner, repo] = r.full_name.split('/');
      const files = await listSkillFiles({ owner, repo, branch: r.branch }, '', webRequest, 12);
      return files.map((f) => ({ repo: r.full_name, repoUrl: r.url, repoStars: r.stars, ...f }));
    })
  );
  const all = lists.flat().slice(0, maxSkills);
  const withMeta = await Promise.all(
    all.map(async (item) => {
      const folder = item.path.split('/').slice(-2, -1)[0] || 'skill';
      try {
        const res = await webRequest(item.url, { timeoutMs: 20_000 });
        if (res.status !== 200) return { ...item, name: sanitizeSkillName(folder), skillDescription: '' };
        const parsed = parseSkill(res.text, folder);
        return { ...item, name: parsed.name, skillDescription: parsed.description };
      } catch {
        return { ...item, name: sanitizeSkillName(folder), skillDescription: '' };
      }
    })
  );
  const seen = new Set();
  const out = [];
  for (const s of withMeta) {
    if (!s.name || seen.has(s.name)) continue;
    seen.add(s.name);
    out.push(s);
  }
  return out;
}
