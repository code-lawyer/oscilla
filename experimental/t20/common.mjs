import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const site = 'https://oscilla-rho.vercel.app';
export async function checkSite() {
  const res = await fetch(site + '/api/status', { redirect:'error', signal:AbortSignal.timeout(12000) });
  if (!res.ok) throw Error('SITE');
  const s = await res.json();
  if (s.service !== 'oscilla' || s.mode !== 'sample' || s.writable !== false ||
      !s.invitationKeyConfigured || !/^[a-f0-9]{12}$/.test(s.revision)) throw Error('SITE');
  return s.revision;
}

// Reports contain counters and fixed states only. Never serialize events, arguments or exceptions.
export function report(role, metrics, root = process.env.LOCALAPPDATA) {
  const folder = join(root, 'Oscilla-T20', 'Reports');
  mkdirSync(folder, { recursive:true });
  const file = join(folder, role + '-' + Date.now() + '-' + randomUUID() + '.json');
  writeFileSync(file, JSON.stringify({ format:'oscilla-t20-1', role, time:new Date().toISOString(),
    platform:process.platform, arch:process.arch, node:process.version, ...metrics }, null, 2),
    { flag:'wx', mode:0o600 });
  console.log('本机报告（不自动上传）', file);
}
