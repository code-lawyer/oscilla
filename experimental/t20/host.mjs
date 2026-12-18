import { join } from 'node:path';
import { readdirSync, lstatSync } from 'node:fs';
import { loadPilot } from '../online/identity.ts';
import { host } from '../online/host.ts';
import { checkSite, report, site } from './common.mjs';

const mode = process.argv[2];
if (!['check','read','write'].includes(mode) || process.argv.length !== 3) process.exit(2);
const home = join(process.env.LOCALAPPDATA,'Oscilla-Online-Pilot');
function bytes() {
  return ['a','b'].map(room => {
    const dir = join(home,room);
    if (!lstatSync(dir).isDirectory()) throw Error('HOME');
    return readdirSync(dir).filter(n => /\.sqlite(-wal|-shm)?$/.test(n))
      .reduce((total,n) => total + lstatSync(join(dir,n)).size,0);
  });
}
const metrics = { mode, state:'SITE_UNAVAILABLE' };
try {
  metrics.revision = await checkSite();
  metrics.state = 'PROFILE_UNAVAILABLE';
  const pilot = loadPilot(home, site);
  metrics.sqliteFileBytesBefore = bytes();
  console.log('站点版本', metrics.revision, '两库文件字节', metrics.sqliteFileBytesBefore);
  if (mode === 'check') {
    metrics.state = 'profile-only';
    console.log('本机测试身份已加载，未启动接待，尚未远端验签。');
  } else {
    metrics.state = 'HOST_FAILED';
    await host(pilot, mode === 'write', (event, hint) => {
      console.log(hint);
      if (event.state === 'online' || event.state === 'status') {
        console.log('仅私下传递所需访客文件，勿发送整个目录。');
        for (const g of event.guests) console.log(g.slot, g.file);
        for (const r of event.spaces) console.log(r.slot, r.online ? [r.used,r.quota].join('/') + ' 字节' : '已停接');
        if (event.expires) console.log('截止', new Date(event.expires).toLocaleString());
        console.log('status 查看状态，revoke write 撤销写入，stop 停止。');
      } else if (event.state === 'metrics') {
        const { requests, emptyPolls, replies, discarded, sent, received, elapsedMs, stopMs, cpuMs, peakRssKiB } = event;
        metrics.process = { requests, emptyPolls, replies, discarded, sent, received, elapsedMs, stopMs, cpuMs, peakRssKiB };
        console.log(metrics.process);
      }
    });
    metrics.sqliteFileBytesAfter = bytes();
    metrics.state = metrics.process ? 'closed' : 'cancelled';
  }
} catch (e) {
  process.exitCode = 1;
  console.error(metrics.state, e.code === 'DENIED' ? '授权未通过，请核对站点与签发身份。' : '请核对网络及原测试目录，勿重建密钥。');
} finally { report('host', metrics); }
