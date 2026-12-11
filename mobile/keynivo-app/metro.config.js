const { getDefaultConfig } = require('expo/metro-config');
const { readFileSync } = require('node:fs');
const { request } = require('node:http');
const { BlockList } = require('node:net');
const { networkInterfaces } = require('node:os');
const { join } = require('node:path');

const config = getDefaultConfig(__dirname);
const relayPath = '/__keynivo_test/lan-account';

function readPublicPin() {
  try {
    const { publicKey } = JSON.parse(readFileSync(join(__dirname, '.expo', 'keynivo-lan-test.json'), 'utf8'));
    return /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(publicKey) ? publicKey : undefined;
  } catch {
    return undefined;
  }
}

const publicPin = process.env.NODE_ENV === 'development' && process.env.EAS_BUILD !== 'true' && readPublicPin();

if (publicPin) {
  // Keep the pin in the development bundle as well as the manifest Expo Go may cache.
  process.env.EXPO_PUBLIC_KEYNIVO_METRO_TEST_PIN = publicPin;
  const privateAddresses = new BlockList();
  privateAddresses.addSubnet('10.0.0.0', 8);
  privateAddresses.addSubnet('172.16.0.0', 12);
  privateAddresses.addSubnet('192.168.0.0', 16);
  const subnets = new Map();
  for (const addresses of Object.values(networkInterfaces())) {
    for (const entry of addresses) {
      if (entry.family !== 'IPv4' || !entry.cidr || !privateAddresses.check(entry.address)) continue;
      const subnet = new BlockList();
      subnet.addSubnet(entry.address, Number(entry.cidr.split('/')[1]));
      subnets.set(entry.address, subnet);
    }
  }

  config.server.enhanceMiddleware = (metro) => (incoming, outgoing, next) => {
    if (incoming.url !== relayPath) return metro(incoming, outgoing, next);
    const host = incoming.socket.localAddress?.replace(/^::ffff:/, '');
    const sender = incoming.socket.remoteAddress?.replace(/^::ffff:/, '');
    const { authorization, cookie, origin, 'content-type': contentType, 'content-length': length } = incoming.headers;
    const responseHeaders = { 'Cache-Control': 'no-store' };
    if (incoming.method !== 'POST' || !sender || !privateAddresses.check(sender) || !subnets.get(host)?.check(sender) ||
        authorization || cookie || origin || contentType !== 'application/json' || Number(length) > 16 * 1024) {
      outgoing.writeHead(404, responseHeaders).end();
      return;
    }

    // Forward only the already-encrypted envelope to the guarded Nexera Test relay.
    const upstream = request({ hostname: host, port: 5005, path: relayPath, method: 'POST',
      headers: { 'Content-Type': contentType, ...(length && { 'Content-Length': length }) },
    }, (result) => {
      outgoing.writeHead(result.statusCode ?? 502, { ...responseHeaders, 'Content-Type': 'application/json' });
      result.pipe(outgoing);
    });
    upstream.setTimeout(31_000, () => upstream.destroy());
    upstream.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502, responseHeaders);
      outgoing.end();
    });
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  };
}

module.exports = config;
