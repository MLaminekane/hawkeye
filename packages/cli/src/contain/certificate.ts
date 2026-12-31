/**
 * The certificate that lets the gateway read the connections of a contained session. It exists for
 * one run, its key never leaves the memory, and it is only valid for the hosts of the policy.
 *
 * Node can sign but cannot write a certificate, so the few fields needed are written here (DER).
 */

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { createSecureContext, type SecureContext } from 'node:tls';

const DAY = 24 * 60 * 60_000;

function tlv(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const size: number[] = [];
  for (let n = body.length; n > 0; n = Math.floor(n / 256)) size.unshift(n % 256);
  const head = body.length < 128 ? [tag, body.length] : [tag, 0x80 + size.length, ...size];
  return Buffer.concat([Buffer.from(head), body]);
}
const seq = (...parts: Buffer[]): Buffer => tlv(0x30, ...parts);
const octets = (value: Buffer): Buffer => tlv(0x04, value);
const bits = (value: Buffer, unused = 0): Buffer => tlv(0x03, Buffer.from([unused]), value);
const YES = tlv(0x01, Buffer.from([0xff]));

function oid(text: string): Buffer {
  const [a = 0, b = 0, ...rest] = text.split('.').map(Number);
  const out = [a * 40 + b];
  for (const n of rest) {
    const part = [n % 128];
    for (let left = Math.floor(n / 128); left > 0; left = Math.floor(left / 128))
      part.unshift((left % 128) + 128);
    out.push(...part);
  }
  return tlv(0x06, Buffer.from(out));
}

const named = (name: string): Buffer =>
  seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(name)))));
const time = (at: number): Buffer =>
  tlv(0x17, Buffer.from(`${new Date(at).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const extension = (id: string, critical: boolean, value: Buffer): Buffer =>
  seq(oid(id), ...(critical ? [YES] : []), octets(value));

const ECDSA = seq(oid('1.2.840.10045.4.3.2'));
const pem = (der: Buffer): string =>
  `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/.{64}(?=.)/g, '$&\n')}\n-----END CERTIFICATE-----\n`;

const newKeys = (): { publicKey: KeyObject; privateKey: KeyObject } =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' });
const spki = (key: KeyObject): Buffer => key.export({ type: 'spki', format: 'der' });
const idOf = (key: KeyObject): Buffer => createHash('sha1').update(spki(key)).digest();

function certificate(
  subject: string,
  issuer: string,
  publicKey: KeyObject,
  signer: KeyObject,
  extensions: Buffer[],
): string {
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x40;
  const body = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    ECDSA,
    named(issuer),
    seq(time(Date.now() - DAY), time(Date.now() + 7 * DAY)),
    named(subject),
    spki(publicKey),
    tlv(0xa3, seq(...extensions)),
  );
  return pem(seq(body, ECDSA, bits(sign('sha256', body, signer))));
}

const NAME = 'Hawkeye, this session only';

export class Authority {
  /** What the programs of the session have to trust. */
  readonly certificate: string;
  private readonly keys = newKeys();
  private readonly contexts = new Map<string, SecureContext>();

  /** `*.example.com` covers every name under example.com. */
  constructor(hosts: string[]) {
    const names = [
      ...new Set(hosts.map((h) => h.toLowerCase().replace(/:\d+$/, '').replace(/^\*\./, ''))),
    ];
    if (names.length === 0) throw new Error('A certificate needs at least one host');
    const only = names.map((n) => seq(tlv(0x82, Buffer.from(n))));
    this.certificate = certificate(NAME, NAME, this.keys.publicKey, this.keys.privateKey, [
      extension('2.5.29.19', true, seq(YES)),
      extension('2.5.29.15', true, bits(Buffer.from([0x06]), 1)),
      extension('2.5.29.14', false, octets(idOf(this.keys.publicKey))),
      extension('2.5.29.30', true, seq(tlv(0xa0, ...only))),
    ]);
  }

  /** What the gateway shows in place of this host. */
  contextFor(host: string): SecureContext {
    let context = this.contexts.get(host);
    if (!context) {
      const { publicKey, privateKey } = newKeys();
      const cert = certificate(host.slice(0, 64), NAME, publicKey, this.keys.privateKey, [
        extension('2.5.29.17', false, seq(tlv(0x82, Buffer.from(host)))),
        extension('2.5.29.19', true, seq()),
        extension('2.5.29.15', true, bits(Buffer.from([0x80]), 7)),
        extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),
        extension('2.5.29.14', false, octets(idOf(publicKey))),
        extension('2.5.29.35', false, seq(tlv(0x80, idOf(this.keys.publicKey)))),
      ]);
      const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
      context = createSecureContext({ key, cert: cert + this.certificate });
      this.contexts.set(host, context);
    }
    return context;
  }
}
