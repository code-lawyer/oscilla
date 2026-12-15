export default function status(req, res) {
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow','GET, HEAD');
    return res.end();
  }
  const revision = process.env.VERCEL_GIT_COMMIT_SHA;
  res.end(JSON.stringify({
    service:'oscilla', mode:'sample', writable:false,
    invitationKeyConfigured:process.env.VERCEL_ENV === 'production' &&
      /^[\w-]{59}$/.test(process.env.OSCILLA_ISSUER ?? ''),
    revision:/^[a-f0-9]{40}$/.test(revision ?? '') ? revision.slice(0,12) : 'local',
  }));
}
