---
name: web-research
description: How to research a topic on the web and write a short, sourced answer.
---

# Web research

Use this skill when the task asks for facts, news, comparisons or anything you do not already know for sure.

1. Make 2 or 3 short `web_search` queries with different words for the same topic.
2. Open the 2 or 3 most useful links with `web_fetch`. Prefer official docs and primary sources.
3. If the page is long, search inside it with `bash` (for example `curl` is not needed: save the text first if you fetched it again) or ask `web_fetch` only for the needed pages.
4. Write the answer with short sections and bullet points. Put the source link in brackets after each key fact.
5. Say clearly when sources disagree, or when you could not find an answer.

Do not invent links or numbers. If `web_search` returns nothing, say so and try different words once.
