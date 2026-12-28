/** A self-signed certificate. Who calls this machine receives it, or its fingerprint, from a person. */

import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname } from 'node:path';

/** Valid one year. */
export function makeCertificate(cert: string, key: string, hosts: string[]): void {
  for (const name of hosts)
    if (!isIP(name) && !/^[a-z0-9.-]+$/i.test(name)) throw new Error(`Not a host: ${name}`);
  mkdirSync(dirname(key), { recursive: true, mode: 0o700 });
  const names = hosts.map((h) => `${isIP(h) ? 'IP' : 'DNS'}:${h}`).join(',');
  execFileSync(
    'openssl',
    // `named_curve`: the LibreSSL of macOS writes the whole curve, and Kubernetes refuses that.
    // prettier-ignore
    ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-pkeyopt', 'ec_param_enc:named_curve', '-nodes',
      '-days', '365', '-subj', '/CN=hawkeye', '-addext', `subjectAltName=${names}`,
      '-keyout', key, '-out', cert],
    { stdio: 'pipe' },
  );
  chmodSync(key, 0o600);
}
