/**
 * Prints the Homebrew formula of a version already published on npm.
 *
 *   node scripts/homebrew-formula.mjs [version] > Formula/hawkeye-ai.rb
 *
 * The file goes in a repository named `homebrew-<something>` (a tap). It publishes nothing.
 */

import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const NAME = 'hawkeye-ai';

export function formula({ url, sha256, description, homepage, license, node }) {
  const text = (value) => JSON.stringify(value).replace(/#\{/g, '\\#{');
  return `class HawkeyeAi < Formula
  desc ${text(description)}
  homepage ${text(homepage)}
  url ${text(url)}
  sha256 ${text(sha256)}
  license ${text(license)}

  depends_on "node" # ${node}

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec/"bin/hawkeye"
  end

  test do
    ENV["HAWKEYE_HOME"] = testpath/".hawkeye"
    assert_match version.to_s, shell_output("#{bin}/hawkeye --version")
  end
end
`;
}

async function main(wanted = 'latest') {
  const reply = await fetch(`https://registry.npmjs.org/${NAME}/${wanted}`);
  if (!reply.ok) throw new Error(`${NAME}@${wanted} is not published (${reply.status})`);
  const { version, homepage, license, engines, dist } = await reply.json();
  // Homebrew runs no install script, and SQLite needed one until then.
  if (/^0\.[0-3]\./.test(version))
    throw new Error(`The last published version is ${version}: publish 0.4.0 first`);
  const file = Buffer.from(await (await fetch(dist.tarball)).arrayBuffer());
  // The registry signs this value: the file must be the one it describes.
  const integrity = `sha512-${createHash('sha512').update(file).digest('base64')}`;
  if (integrity !== dist.integrity)
    throw new Error(`${version}: the file is not the published one`);
  process.stdout.write(
    formula({
      url: dist.tarball,
      sha256: createHash('sha256').update(file).digest('hex'),
      description: 'Guardrails and flight recorder for AI agents',
      homepage: (homepage ?? 'https://github.com/MLaminekane/hawkeye').split('#')[0],
      license,
      node: engines?.node ?? 'any version',
    }),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv[2]).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
