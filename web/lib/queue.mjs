// Vercel Queues HTTP v3, poll mode. No project token in the browser or contributor.
// Each launch gets a fresh topic. A 60 s lease outlasts the application's 12 s validity.
const base = 'https://iad1.vercel-queue.com/api/v3/topic/';
export function queue(oidc, deployment, request = fetch) {
  if (!oidc || !deployment) throw new Error('BROKER_CONFIG');
  async function invoke(topic, suffix, options = {}) {
    if (!/^oscilla-[\w-]{1,80}$/.test(topic)) throw new Error('BROKER_TOPIC');
    const response = await request(base + topic + suffix, {
      method: options.method ?? 'POST', body: options.body, signal: AbortSignal.timeout(3500),
      cache: 'no-store', redirect: 'error',
      headers: { Authorization: 'Bearer ' + oidc, 'Vqs-Deployment-Id': deployment, ...options.headers },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('BROKER_' + response.status);
    }
    return response;
  }
  return {
    async send(topic, envelope) {
      const response = await invoke(topic, '', {
        body: JSON.stringify(envelope),
        headers: { 'Content-Type': 'application/json', 'Vqs-Retention-Seconds': '60' },
      });
      await response.body?.cancel();
    },
    async take(topic) {
      const group = '/consumer/oscilla-visit';
      const response = await invoke(topic, group, {
        headers: { Accept: 'application/x-ndjson', 'Vqs-Max-Messages': '1', 'Vqs-Visibility-Timeout-Seconds': '60' },
      });
      if (response.status === 204) return null;
      const text = await response.text();
      if (text.length > 300_000) throw new Error('BROKER_SIZE');
      const { receiptHandle, body } = JSON.parse(text.trim());
      if (typeof receiptHandle !== 'string' || !receiptHandle || typeof body !== 'string') throw new Error('BROKER_FRAME');
      const ack = await invoke(topic, group + '/lease/' + encodeURIComponent(receiptHandle), { method: 'DELETE' });
      await ack.body?.cancel();
      return JSON.parse(Buffer.from(body, 'base64').toString('utf8'));
    },
  };
}
