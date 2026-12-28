import { isNativeSqliteBindingError, printNativeSqliteHelp } from '../node-version.js';

/** Never returns. Anything unexpected refuses the command. */
export async function startShim(args: string[]): Promise<never> {
  try {
    const { runShim } = await import('./shim.js');
    process.exit(await runShim(args));
  } catch (error) {
    if (isNativeSqliteBindingError(error)) printNativeSqliteHelp();
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`hawkeye: refused, Hawkeye does not work (${reason.slice(0, 300)})\n`);
    process.exit(77);
  }
}
