import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const notifyApp = (frame: unknown): void => {
  process.stdout.write(JSON.stringify(frame) + '\n');
};

/** Only the inherited pipes carry frames. No listening socket, URL credentials or web-provided headers. */
export function nativeChannel(
  cookie: string,
  answer: (req: IncomingMessage, res: ServerResponse) => void,
  stop: () => void,
): void {
  const input = createInterface({ input: process.stdin, terminal: false });
  input.once('close', stop);
  input.on('line', (line) => {
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      return stop();
    }
    const { id, path, method, project, body } = frame ?? {};
    if (
      !Number.isSafeInteger(id) ||
      typeof path !== 'string' ||
      !/^\/(?!\/)/.test(path) ||
      /[\r\n\\]/.test(path) ||
      path.startsWith('/login') ||
      (method !== 'GET' && !(method === 'POST' && path.startsWith('/api/'))) ||
      typeof body !== 'string' ||
      typeof project !== 'string'
    )
      return stop();
    const req = Object.assign(Readable.from([Buffer.from(body)]), {
      url: path,
      method,
      headers: { cookie, 'content-type': 'application/json', 'x-hawkeye-project': project },
    });
    // The same handlers also produce binary PDF exports and asynchronously completed replies.
    let status = 200;
    let type = 'application/octet-stream';
    const response = {
      headersSent: false,
      setHeader(key: string, value: string) {
        if (key.toLowerCase() === 'content-type') type = value;
      },
      writeHead(code: number, headers: Record<string, string> = {}) {
        status = code;
        this.headersSent = true;
        for (const [key, value] of Object.entries(headers)) this.setHeader(key, value);
        return this;
      },
      end(data: string | Buffer = '') {
        notifyApp({ id, status, type, data: Buffer.from(data).toString('base64') });
      },
    };
    answer(req as unknown as IncomingMessage, response as unknown as ServerResponse);
  });
}
