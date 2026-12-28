/**
 * Loads the hook. When even that fails, for example because the native SQLite module was built
 * for another Node version, actions are refused instead of running unchecked.
 */
export async function startHook(args: string[]): Promise<void> {
  try {
    const { runHook } = await import('./index.js');
    await runHook(args);
  } catch (error) {
    const before = args.includes('PreToolUse') || args.includes('PermissionRequest');
    process.stderr.write(
      `Hawkeye could not start (${error instanceof Error ? error.message : String(error)}). ${
        before ? 'The action is blocked. Run `hawkeye doctor` in a terminal.' : ''
      }\n`,
    );
    process.exit(before ? 2 : 0);
  }
}
