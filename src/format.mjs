// Text output shared by the CLI and the MCP server.

const clip = (s, full, n = 160) => (full || s.length <= n ? s : s.slice(0, n - 3) + '…');

export function formatPath(tree, { full = false } = {}) {
  const lines = [];
  const walk = (node, depth) => {
    const pad = '  '.repeat(depth);
    lines.push(`${pad}${depth ? '← ' : ''}${node.id}#${node.anchor}  ${node.title}${node.seen ? '  (shown above)' : ''}`);
    if (node.seen) return;
    lines.push(`${pad}  "${clip(node.text, full)}"`);
    if (node.how) lines.push(`${pad}  rests on these because: ${node.how}`);
    for (const f of node.from) walk(f, depth + 1);
  };
  walk(tree, 0);
  return lines.join('\n');
}

export function formatClauseDiff(d, { full = false } = {}) {
  const lines = [];
  const none = !d.removed.length && !d.added.length && !d.changed.length && !d.headingsRemoved.length && !d.headingsAdded.length;
  if (none) return 'No clause or heading differs.';
  for (const h of d.headingsRemoved) lines.push(`heading removed: ${h}`);
  for (const h of d.headingsAdded) lines.push(`heading added:   ${h}`);
  for (const c of d.removed) lines.push(`REMOVED #${c.anchor}: "${clip(c.text, full)}"`);
  for (const c of d.changed) lines.push(`changed #${c.anchor}:\n  was: "${clip(c.before, full)}"\n  now: "${clip(c.after, full)}"`);
  for (const c of d.added) lines.push(`added #${c.anchor}: "${clip(c.text, full)}"`);
  return lines.join('\n');
}

export function formatLineDiff(ops) {
  return ops.filter((o) => o.op !== ' ').map((o) => `${o.op} ${o.line}`).join('\n') || 'No line differs.';
}

export function formatAdoptions(state) {
  if (!state.size) return 'Nothing adopted or deployed. Documents you have fetched are held as information only.';
  const out = [];
  for (const r of state.values()) {
    out.push(`${r.status.padEnd(11)} ${r.title}  ttpt:sha256:${r.root}`);
    out.push(`            since ${r.since}; covers ${r.closure.length} document(s)`);
    if (r.declaration) {
      out.push(`            expects:   ${r.declaration.expects}`);
      out.push(`            drop if:   ${r.declaration.dropIf}`);
    }
    if (r.confirmedBy) out.push(`            confirmed: ${r.confirmedBy}`);
  }
  return out.join('\n');
}
