/** The part of the broker that runs inside the sandbox. Loaded before every tool call: keep it small. */

import { connect } from 'node:net';

/** Changes where a tool acts. Ignoring them in silence could reach production by mistake. */
export const PLACE = /^(AWS_PROFILE|AWS_DEFAULT_PROFILE|AWS_REGION|AWS_DEFAULT_REGION)$/;
export const FORBIDDEN =
  /^(KUBECONFIG|AWS_(CONFIG_FILE|SHARED_CREDENTIALS_FILE|ENDPOINT_URL\w*|CA_BUNDLE|WEB_IDENTITY_TOKEN_FILE|ROLE_ARN|ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN))$/;

export interface BrokerRequest {
  token: string;
  kind: 'hook' | 'shim' | 'passport';
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

/** Sends this command to the broker and behaves like it. Gives its exit code. */
export function askBroker(
  kind: BrokerRequest['kind'],
  args: string[],
  failure: number,
): Promise<number> {
  const { HAWKEYE_BROKER: path = '', HAWKEYE_BROKER_TOKEN: token = '' } = process.env;
  return new Promise((resolve) => {
    let code: number | null = null;
    let rest = '';
    const socket = connect({ path, allowHalfOpen: true });
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          PLACE.test(name) || FORBIDDEN.test(name) || /^HAWKEYE_(INTENT|PASSPORT)$/.test(name),
      ),
    );
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ token, kind, args, cwd: process.cwd(), env })}\n`);
      if (process.stdin.isTTY) socket.end();
      else process.stdin.pipe(socket);
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        const message = JSON.parse(line) as { out?: string; err?: string; exit?: number };
        if (message.out) process.stdout.write(Buffer.from(message.out, 'base64'));
        if (message.err) process.stderr.write(Buffer.from(message.err, 'base64'));
        if (typeof message.exit === 'number') code = message.exit;
      }
    });
    socket.on('error', (error) => {
      process.stderr.write(`hawkeye: refused, the broker does not answer (${error.message})\n`);
    });
    socket.on('close', () => resolve(code ?? failure));
  });
}
