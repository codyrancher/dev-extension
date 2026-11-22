// Structured test & presentation report writer (JSON + Markdown).
import fs from 'node:fs';
import path from 'node:path';

export function writeReport(outDir, { target, channel, results, startedAt }) {
  fs.mkdirSync(outDir, { recursive: true });
  const finishedAt = new Date().toISOString();
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  const summary = {
    target,
    channel,
    startedAt,
    finishedAt,
    total: results.length,
    passed,
    failed,
    results,
  };

  fs.writeFileSync(path.join(outDir, 'report.json'), `${ JSON.stringify(summary, null, 2) }\n`);

  const lines = [
    '# Dev Extension E2E Report',
    '',
    `- **Target**: \`${ target }\``,
    `- **Channel**: \`${ channel || 'release' }\``,
    `- **Passed**: ${ passed } / ${ results.length }`,
    `- **Started**: ${ startedAt }`,
    `- **Finished**: ${ finishedAt }`,
    '',
    '| Spec | Status | Duration | Artifacts | Notes |',
    '| --- | --- | --- | --- | --- |',
  ];

  for (const r of results) {
    const status = r.ok ? 'PASS' : 'FAIL';
    const dur = `${ (r.durationMs / 1000).toFixed(1) }s`;
    const arts = [...(r.screenshots || []), ...(r.videos || [])].map((p) => path.basename(p)).join(', ') || '—';
    const notes = r.error ? r.error.replace(/\n/g, ' ').slice(0, 140) : (r.notes || '—');

    lines.push(`| ${ r.name } | ${ status } | ${ dur } | ${ arts } | ${ notes } |`);
  }

  fs.writeFileSync(path.join(outDir, 'report.md'), `${ lines.join('\n') }\n`);

  return summary;
}
