import { readFileSync, writeFileSync } from 'node:fs';

const contentPath = new URL('../mobile/keynivo-app/src/legal/policies.json', import.meta.url);
const publicDir = new URL('../frontend/public/', import.meta.url);
const policies = JSON.parse(readFileSync(contentPath, 'utf8'));
const filenames = {
  privacy: 'keynivo-privacy-policy.html',
  terms: 'keynivo-terms-and-conditions.html',
};

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function render({ title, sections }) {
  const body = sections.map(({ heading, paragraphs }) => `    <section>
      <h2>${escapeHtml(heading)}</h2>
${paragraphs.map((paragraph) => `      <p>${escapeHtml(paragraph)}</p>`).join('\n')}
    </section>`).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="referrer" content="no-referrer">
  <title>Keynivo Authenticator | ${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: light dark; --bg: #f4f6f8; --card: #fff; --ink: #17191c; --accent: #087451; --border: #d6dce2; }
    @media (prefers-color-scheme: dark) {
      :root { --bg: #050709; --card: #11191a; --ink: #f3f7f5; --accent: #65d9a8; --border: #354544; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--ink); font: 1rem/1.65 system-ui, sans-serif; }
    main { max-width: 50rem; margin: clamp(1rem, 6vw, 5rem) auto; padding: 0 1rem; }
    article { background: var(--card); border: 1px solid var(--border); border-radius: 1rem; padding: clamp(1.25rem, 5vw, 3rem); }
    header { border-bottom: 1px solid var(--border); padding-bottom: 1.25rem; }
    header p { color: var(--accent); font-weight: 700; margin: 0 0 .5rem; }
    h1 { font-size: clamp(1.8rem, 6vw, 2.8rem); line-height: 1.16; margin: 0; }
    h2 { font-size: 1.15rem; line-height: 1.35; margin: 1.8rem 0 .5rem; }
    section p { margin: 0 0 .85rem; overflow-wrap: anywhere; }
  </style>
</head>
<body>
  <main>
  <article>
    <header>
      <p>Keynivo Authenticator</p>
      <h1>${escapeHtml(title)}</h1>
    </header>
${body}
  </article>
  </main>
</body>
</html>
`;
}

for (const [policy, filename] of Object.entries(filenames)) {
  writeFileSync(new URL(filename, publicDir), render(policies[policy]));
}
