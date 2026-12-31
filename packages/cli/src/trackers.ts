/**
 * Companies that receive data about people from inside other products, and the names they hide
 * behind. A name such as `s-cdn.example.com` can be an alias (CNAME) of a machine of somebody else.
 *
 * An alias alone proves nothing: most companies use one for their own content network. Only a target
 * in this list counts. It is short and written by hand, so a tracker that is not in it is not seen.
 */

import { Resolver } from 'node:dns/promises';

export type Purpose = 'fraud' | 'analytics' | 'replay' | 'ads' | 'errors';

export interface Tracker {
  company: string;
  purpose: Purpose;
}

export const PURPOSES: Record<Purpose, string> = {
  fraud: 'fraud detection, which recognises a device',
  analytics: 'usage statistics',
  replay: 'recording of what people do on the screen',
  ads: 'advertising',
  errors: 'crash and performance reports',
};

/**
 * The targets of hidden names come in part from the list of AdGuard (MIT licence),
 * github.com/AdguardTeam/cname-trackers. Sift is not in it: its certificate names it as the owner
 * of both domains (read on 31 December 2026).
 */
const LIST: Record<Purpose, Record<string, string[]>> = {
  fraud: {
    Sift: ['hexagon-cdn.com', 'hexagon-analytics.com', 'siftscience.com', 'sift.com'],
    Fingerprint: ['fpjs.io', 'fpjscdn.net', 'fpjs.sh'],
    'LexisNexis ThreatMetrix': ['online-metrix.net'],
    'Arkose Labs': ['arkoselabs.com', 'funcaptcha.com'],
  },
  analytics: {
    'Google Analytics': ['google-analytics.com', 'analytics.google.com', 'googletagmanager.com'],
    'Adobe Analytics': ['omtrdc.net', '2o7.net', 'adobedc.net', 'demdex.net'],
    Segment: ['segment.io', 'segment.com'],
    Amplitude: ['amplitude.com'],
    Mixpanel: ['mixpanel.com'],
    PostHog: ['i.posthog.com', 'proxy-us.posthog.com', 'proxy-eu.posthog.com'],
    ProxyHog: ['proxyhog.com', 'europehog.com'],
    Statsig: ['statsig.com', 'statsigapi.net', 'featuregates.org'],
    Heap: ['heapanalytics.com'],
    'Piwik PRO': ['piwik.pro'],
    Plausible: ['plausible.io'],
    Fathom: ['fathomdns.com', 'usefathom.com'],
    'AT Internet': ['at-o.net', 'xiti.com'],
    Eulerian: ['eulerian.net'],
    'Commanders Act': ['tagcommander.com'],
    Webtrekk: ['webtrekk.net', 'wt-eu02.net'],
    etracker: ['etracker.com'],
    Stape: ['stape.net', 'stape.io'],
    'Parse.ly': ['parsely.com'],
  },
  replay: {
    FullStory: ['fullstory.com'],
    LogRocket: ['logrocket.io', 'lr-ingest.io', 'lr-in-prod.com'],
    Hotjar: ['hotjar.com', 'hotjar.io'],
    'Microsoft Clarity': ['clarity.ms'],
  },
  ads: {
    'Google Ads': ['doubleclick.net', 'googleadservices.com', 'googlesyndication.com'],
    Meta: ['connect.facebook.net'],
    Criteo: ['criteo.com', 'criteo.net', 'dnsdelegation.io', 'storetail.io'],
    'Act-On': ['actonservice.com', 'actonsoftware.com'],
    Branch: ['branch.io', 'thirdparty.bnc.lt'],
    AppsFlyer: ['appsflyer.com'],
    Adjust: ['adjust.com'],
    Wizaly: ['wizaly.com'],
    Keyade: ['k.keyade.com'],
    'Ingenious Technologies': ['affex.org'],
  },
  errors: {
    Sentry: ['sentry.io'],
    Bugsnag: ['bugsnag.com'],
    Datadog: [
      'browser-intake-datadoghq.com',
      'browser-intake-datadoghq.eu',
      'browser-intake-us3-datadoghq.com',
      'browser-intake-us5-datadoghq.com',
    ],
    'New Relic': ['nr-data.net'],
  },
};

const BY_DOMAIN = new Map<string, Tracker>(
  Object.entries(LIST).flatMap(([purpose, companies]) =>
    Object.entries(companies).flatMap(([company, domains]) =>
      domains.map((domain) => [domain, { company, purpose: purpose as Purpose }] as const),
    ),
  ),
);

/** The company behind a name, when the name itself says it. */
export function trackerOf(host: string): Tracker | null {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    const found = BY_DOMAIN.get(parts.slice(i).join('.'));
    if (found) return found;
  }
  return null;
}

/** Asks for one alias. Rejects with `ENODATA` or `ENOTFOUND` when there is none. */
export type AskAlias = (host: string) => Promise<string[]>;

let resolver: Resolver | null = null;
const askSystem: AskAlias = (host) =>
  (resolver ??= new Resolver({ timeout: 2000, tries: 2 })).resolveCname(host);

export interface Hidden extends Tracker {
  /** Name that belongs to the company. */
  target: string;
}

/**
 * The company behind a name that does not say it, or null. Throws when the question got no answer:
 * silence must not look like a clean result.
 */
export async function hiddenTracker(
  host: string,
  ask: AskAlias = askSystem,
): Promise<Hidden | null> {
  if (trackerOf(host)) return null;
  let name = host;
  for (let i = 0; i < 8; i++) {
    let next: string | undefined;
    try {
      [next] = await ask(name);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENODATA' || code === 'ENOTFOUND') return null;
      throw error;
    }
    if (!next) return null;
    const found = trackerOf(next);
    if (found) return { ...found, target: next.toLowerCase() };
    name = next;
  }
  return null;
}
