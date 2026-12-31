import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch } from 'undici';

const special = new BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3'
]) {
  const [addr, bits] = range.split('/');
  special.addSubnet(addr, Number(bits));
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
special.addSubnet('2001::', 23, 'ipv6');
special.addSubnet('2001:db8::', 32, 'ipv6');
special.addSubnet('2002::', 16, 'ipv6');

export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !special.check(address);
  return isIP(address) === 6 && globalV6.check(address, 'ipv6') && !special.check(address, 'ipv6');
}

export async function publicTarget(raw: string) {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Unsupported download URL');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) {
    throw new Error('Only public network addresses are allowed');
  }
  return { url, addresses };
}

export async function publicFetch(raw: string, headers: (url: string) => Record<string, string>, signal: AbortSignal) {
  let next = raw;
  for (let hop = 0; hop <= 5; hop++) {
    signal.throwIfAborted();
    const { url, addresses } = await publicTarget(next);
    // Keep TLS hostname verification, but connect only to already validated addresses.
    const agent = new Agent({ connect: { timeout: 15000, lookup: (_host, options, done) => {
      const candidates = addresses.filter(a => !options.family || a.family === options.family);
      if (!candidates.length) return done(new Error('No matching address family'), '', 0);
      if (options.all) return done(null, candidates);
      done(null, candidates[0].address, candidates[0].family);
    } } });
    try {
      const response = await fetch(url, { dispatcher: agent, headers: headers(url.href), redirect: 'manual', signal });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) throw new Error('Missing redirect target');
      const target = new URL(location, url);
      if (url.protocol === 'https:' && target.protocol !== 'https:') throw new Error('Insecure redirect');
      next = target.href;
    } finally {
      void agent.close().catch(() => {});
    }
  }
  throw new Error('Too many redirects');
}
