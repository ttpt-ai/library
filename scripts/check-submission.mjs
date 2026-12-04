#!/usr/bin/env node
// Check a change to the library repository against the submission rules
// (src/submission.mjs): store/ is append-only, new documents are not
// lookalikes, and one account cannot flood the library.
//
// Usage:
//   node scripts/check-submission.mjs --repo <checkout> --from <commit>
//        [--library <store dir>] [--event <pull_request event JSON>]
//
// --repo     the checkout being judged; its HEAD is compared with --from
// --library  the documents already in the library (default: the checkout's
//            store/ less the files this change adds)
// --event    for a pull request: the author and their recent pull requests
//            are looked up through the GitHub API (GITHUB_TOKEN, GITHUB_REPOSITORY)
//
// For a pull request, run this file from the base branch's checkout, so a
// pull request cannot change the rules it is judged by. Its files are only
// read as data.
//
// Exit 0 if the change is accepted, 1 if not.

import { execFileSync } from 'node:child_process';
import { readFile, readdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkSubmission } from '../src/submission.mjs';

const { values: opt } = parseArgs({ options: { repo: { type: 'string' }, from: { type: 'string' }, library: { type: 'string' }, event: { type: 'string' } } });
if (!opt.repo || !opt.from) {
  console.error('usage: check-submission.mjs --repo <checkout> --from <commit> [--library <dir>] [--event <file>]');
  process.exit(4);
}

const STATUS = { A: 'added', M: 'modified', D: 'removed', T: 'modified' };
const out = execFileSync('git', ['-C', opt.repo, 'diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', opt.from, 'HEAD'], { encoding: 'utf8' });
const parts = out.split('\0').filter(Boolean);
const changes = [];
for (let i = 0; i < parts.length; i += 2) changes.push({ path: parts[i + 1], status: STATUS[parts[i][0]] ?? 'modified' });

const added = new Map();
for (const c of changes) {
  if (c.status === 'added' && c.path.startsWith('store/')) {
    try { added.set(c.path, await readFile(join(opt.repo, c.path))); } catch { /* reported as unreadable */ }
  }
}

async function readStore(dir, skip = new Set()) {
  const lib = new Map();
  let names = [];
  try { names = await readdir(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const n of names) {
    if (!/^[0-9a-f]{64}\.md$/.test(n) || skip.has(`store/${n}`)) continue;
    lib.set(n.slice(0, 64), await readFile(join(dir, n), 'utf8'));
  }
  return lib;
}
const library = opt.library ? await readStore(opt.library) : await readStore(join(opt.repo, 'store'), new Set(added.keys()));

let author = null;
let history = [];
const problems = [];
if (opt.event) {
  const pr = JSON.parse(await readFile(opt.event, 'utf8')).pull_request;
  const repo = process.env.GITHUB_REPOSITORY;
  const api = async (path) => {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'ttpt-library-check',
        ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
      },
    });
    if (!res.ok) throw new Error(`GitHub API ${path}: HTTP ${res.status}`);
    return res.json();
  };
  author = { login: pr.user.login, association: pr.author_association, createdAt: null };
  const addsDocuments = changes.some((c) => c.status === 'added' && c.path.startsWith('store/'));
  if (addsDocuments && !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(author.association)) {
    try {
      author.createdAt = (await api(`/users/${encodeURIComponent(author.login)}`)).created_at;
      const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      const q = encodeURIComponent(`repo:${repo} is:pr author:${author.login} created:>=${since}`);
      const found = await api(`/search/issues?q=${q}&per_page=100`);
      for (const item of found.items.slice(0, 50)) {
        if (item.number === pr.number) continue;
        if (item.state !== 'open' && !item.pull_request?.merged_at) continue; // closed unmerged: not counted
        const files = await api(`/repos/${repo}/pulls/${item.number}/files?per_page=100`);
        const documents = files.filter((f) => f.status === 'added' && /^store\/[0-9a-f]{64}\.md$/.test(f.filename)).length;
        history.push({ number: item.number, createdAt: item.created_at, documents });
      }
    } catch (e) {
      problems.push(`The submission limits could not be checked (${e.message}). Re-run this check.`);
      author.createdAt = '1970-01-01T00:00:00Z'; // report only the failure above, not a guessed limit
      history = [];
    }
  }
}

const r = checkSubmission({ changes, library, added, author, history });
problems.push(...r.problems);

const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const ci = !!process.env.GITHUB_ACTIONS;
for (const d of r.documents) console.log(`new document: ttpt:sha256:${d.hex}  ${d.title}`);
for (const n of r.notes) console.log(ci ? `::notice::${esc(n)}` : `note: ${n}`);
for (const p of problems) console.log(ci ? `::error::${esc(p)}` : `refused: ${p}`);
console.log(problems.length
  ? `${problems.length} problem(s); this change is not accepted as it stands.`
  : `Accepted: ${changes.length} changed path(s), ${r.documents.length} new document(s), nothing in store/ changed or removed.`);

if (process.env.GITHUB_STEP_SUMMARY) {
  const md = [
    '## Library submission check',
    '',
    ...r.documents.map((d) => `- new: \`ttpt:sha256:${d.hex}\` ${d.title}`),
    ...r.notes.map((n) => `- note: ${n}`),
    ...problems.map((p) => `- **refused:** ${p}`),
    '',
    problems.length ? 'Not accepted as it stands. Each item above says what to change.' : 'Accepted.',
    '',
  ];
  await appendFile(process.env.GITHUB_STEP_SUMMARY, md.join('\n'));
}
process.exitCode = problems.length ? 1 : 0;
