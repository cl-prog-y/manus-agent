---
name: github-skills
description: How to find repos, docs and skills on GitHub, and install a skill from GitHub.
---

# GitHub search and skills

Use this skill when the task is about GitHub, open-source code, or when you need a capability that a skill may describe.

## Search
- Use `github_search` with short keywords (for example `claude skills`, `python csv tools`, `browser automation`). Results are sorted by stars.
- Open the repo README with `web_fetch` (use the repo link + `/blob/<branch>/README.md` converted to raw is not needed: `web_fetch` on the normal page works, or fetch `https://raw.githubusercontent.com/<owner>/<repo>/<branch>/README.md`).
- Check the default branch name from the search result before building raw URLs.

## Install a skill
- Many skill repos have a `SKILL.md` at the root, or one file per skill under `skills/<name>/SKILL.md`.
- Install one with the `skills` tool: `{"command":"install","ref":"owner/repo"}` or a full link such as `https://github.com/owner/repo/blob/main/skills/my-skill/SKILL.md`.
- After installing, load it with `{"command":"get","name":"..."}` and follow its instructions.

Only install small markdown skills. Never run unknown code from a repo without telling the user.
