/** hawkeye admission: the governor inside a Kubernetes cluster. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { isIP } from 'node:net';
import { join } from 'node:path';
import chalk from 'chalk';
import { Command } from 'commander';
import type { GuardStore } from '@mklamine/hawkeye-core/protection';
import { findProject, Guard } from '../guard.js';
import { admissionListener, admissionManifest, admissionPath } from '../governor/admission.js';
import { activePolicy } from '../governor/policy-store.js';
import { printable, refuseInsideAgent } from './control.js';
import { withGuardStore } from './governor.js';

const certificate = (home: string): { cert: string; key: string } => ({
  cert: join(home, 'admission', 'tls.crt'),
  key: join(home, 'admission', 'tls.key'),
});

const readCertificate = (store: GuardStore, file?: string): string => {
  const path = file ?? certificate(store.home).cert;
  if (!existsSync(path))
    throw new Error(`${path} does not exist: hawkeye admission cert --host <name or IP>`);
  return readFileSync(path, 'utf8');
};

const cert = new Command('cert')
  .description('make a certificate for the address the cluster will call')
  .requiredOption('--host <names...>', 'names or IP addresses of this machine')
  .action(({ host }: { host: string[] }) => {
    refuseInsideAgent();
    return withGuardStore((store) => {
      for (const name of host)
        if (!isIP(name) && !/^[a-z0-9.-]+$/i.test(name)) throw new Error(`Not a host: ${name}`);
      const { cert: out, key } = certificate(store.home);
      mkdirSync(join(store.home, 'admission'), { recursive: true, mode: 0o700 });
      const names = host.map((h) => `${isIP(h) ? 'IP' : 'DNS'}:${h}`).join(',');
      execFileSync(
        'openssl',
        // `named_curve`: the LibreSSL of macOS writes the whole curve, and Kubernetes refuses that.
        // prettier-ignore
        ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
          '-pkeyopt', 'ec_param_enc:named_curve', '-nodes',
          '-days', '365', '-subj', '/CN=hawkeye-admission', '-addext', `subjectAltName=${names}`,
          '-keyout', key, '-out', out],
        { stdio: 'pipe' },
      );
      execFileSync('chmod', ['600', key]);
      console.log(`  ${out}, valid one year`);
    });
  });

const manifest = new Command('manifest')
  .description('print what to apply to the cluster')
  .requiredOption('--url <url>', 'address of this server for the cluster, https://…')
  .option('--cluster <name>', 'name of the cluster in the policy', 'kubernetes')
  .option('--ca <file>', 'certificate to trust, the one of `admission cert` by default')
  .action(({ url, cluster, ca }: { url: string; cluster: string; ca?: string }) => {
    // The address it prints is a secret of the cluster.
    refuseInsideAgent();
    return withGuardStore(async (store) => {
      const base = new URL(url);
      if (base.protocol !== 'https:') throw new Error('Kubernetes only calls https addresses');
      const { stringify } = await import('yaml');
      const observe = activePolicy(store).policy.mode === 'observe';
      process.stdout.write(
        stringify(
          admissionManifest({
            cluster,
            url: new URL(admissionPath(store, cluster), base).href,
            ca: readCertificate(store, ca),
            observe,
          }),
        ),
      );
      if (observe)
        console.error(
          chalk.yellow(
            '  The policy only observes, so the cluster will not wait for Hawkeye. Print it again after `mode: enforce`.',
          ),
        );
    });
  });

const serve = new Command('serve')
  .description('answer the cluster. Leave it running, away from the agents')
  .option('--cluster <name>', 'name of the cluster in the policy', 'kubernetes')
  .option('--port <port>', 'port', '8443')
  .option('--host <address>', 'address to listen on', '127.0.0.1')
  .option('--cert <file>', 'certificate')
  .option('--key <file>', 'private key')
  .action(
    async (o: { cluster: string; port: string; host: string; cert?: string; key?: string }) => {
      refuseInsideAgent();
      const guard = await Guard.open(findProject(process.cwd()));
      try {
        const log = (text: string): void =>
          console.log(`  ${new Date().toISOString().slice(11, 19)}  ${printable(text)}`);
        const server = createServer(
          {
            cert: readCertificate(guard.store, o.cert),
            key: readFileSync(o.key ?? certificate(guard.store.home).key),
            minVersion: 'TLSv1.2',
          },
          admissionListener(guard, o.cluster, log),
        );
        server.requestTimeout = 15_000;
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(Number(o.port), o.host, resolve);
        });
        const address = server.address();
        const port = address && typeof address === 'object' ? address.port : o.port;
        console.log(`  Governing the cluster ${o.cluster} on https://${o.host}:${port}`);
        await new Promise<void>((resolve) => {
          for (const name of ['SIGINT', 'SIGTERM'] as const)
            process.once(name, () => server.close(() => resolve()));
        });
      } catch (error) {
        console.error(chalk.red(`  ${error instanceof Error ? error.message : String(error)}`));
        process.exitCode = 1;
      } finally {
        guard.close();
      }
    },
  );

export const admissionCommand = new Command('admission')
  .description('check every change a Kubernetes cluster receives, whatever program sends it')
  .addCommand(cert)
  .addCommand(manifest)
  .addCommand(serve);
