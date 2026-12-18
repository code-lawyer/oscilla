import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { checkSite, report, site } from './common.mjs';

const dir = dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2];
if (!['check','read','write','offline'].includes(mode) || process.argv.length !== 3) process.exit(2);
const metrics = { mode, state:'SITE_UNAVAILABLE' };
try {
  metrics.revision = await checkSite();
  console.log('站点版本', metrics.revision);
  if (mode === 'check') {
    metrics.state = 'site-only';
    console.log('站点正常，尚未访问贡献设备。');
  } else {
    metrics.state = mode === 'write' ? 'CHECK_RESULT' : 'VISIT_FAILED';
    const ticket = role => join(dir, 'Tickets', role + '-1.oscilla-space.json');
    const args = [join(dir, 'online_remote.mjs'), '--accept', '--site', site, '--read', ticket('read')];
    if (mode === 'write') args.push('--write', ticket('write'));
    if (mode === 'offline') args.push('--expect-offline');
    console.log('正在检查，请勿重复启动。');
    const result = JSON.parse(execFileSync(process.execPath, args,
      { encoding:'utf8', windowsHide:true, timeout:360000, stdio:'pipe' }));
    const { state, durations, payloadSent, payloadReceived, cpuMs, peakRssKiB } = result;
    Object.assign(metrics, { state, durations, payloadSent, payloadReceived, cpuMs, peakRssKiB });
    console.log({read:'两处空间只读访问通过。', write:'合成留文、独立回读和空间隔离通过。',
      offline:'本次发现返回 OFFLINE。请结合接待端状态判断原因。'}[mode]);
  }
} catch {
  process.exitCode = 1;
  console.error(metrics.state, metrics.state === 'CHECK_RESULT' ?
    '不能确认是否写入，请先核对原稿，切勿自动重投。' : '请核对联网、票据角色与有效期、接待状态。');
} finally { report('visitor', metrics); }
