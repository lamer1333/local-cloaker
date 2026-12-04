/**
 * Bot detection logic for Meta/Facebook traffic.
 * Sources:
 *   UA patterns: https://developers.facebook.com/docs/sharing/webmasters/crawler/
 *   IPv4/IPv6 CIDR: bgp.he.net/AS32934, bgp.he.net/AS63293, bgp.he.net/AS54115 (2024-12)
 *   IPv4/IPv6 CIDR: ipinfo.io/AS32934, ipinfo.io/AS63293, ipinfo.io/AS54115 (2024-12)
 */

// Meta/Facebook crawler UA patterns
// Source: https://developers.facebook.com/docs/sharing/webmasters/crawler/
const BOT_UA_PATTERNS: RegExp[] = [
  /facebookexternalhit/i,     // shared-link fetcher
  /facebookcatalog/i,
  /adsbot-facebook/i,
  /facebookbot/i,
  /meta-externalagent/i,      // AI model training / content indexing
  /meta-externalads/i,        // advertising and business products (added 2024)
  /meta-webindexer/i,         // Meta AI search indexer (added 2024)
  /meta-externalfetcher/i,    // agentic AI link fetcher (added 2024)
  /linkedinbot/i,
  /twitterbot/i,
  /googlebot/i,
  /bingbot/i,
  /ahrefsbot/i,
  /semrushbot/i,
  /mj12bot/i,
  /python-requests/i,
  /go-http-client/i,
  /curl\//i,
  /wget\//i,
  /headlesschrome/i,
  /phantomjs/i,
];

// Meta/Facebook IPv4 CIDR ranges
// Sources: bgp.he.net/AS32934, bgp.he.net/AS63293, bgp.he.net/AS54115
//          ipinfo.io/AS32934, ipinfo.io/AS63293, ipinfo.io/AS54115
// Updated: 2024-12 from live BGP data
const META_CIDRS_V4: Array<[string, number]> = [
  // AS32934 (Facebook, Inc.) — core network
  ["31.13.24.0", 21],
  ["31.13.64.0", 18],
  ["45.64.40.0", 22],
  ["57.141.0.0", 19],     // 2024: new Meta allocation (57.141.0–31.255)
  ["57.144.0.0", 14],     // 2024: large Meta block (57.144.0.0–57.147.255.255)
  ["66.220.144.0", 20],
  ["69.63.176.0", 20],
  ["69.171.224.0", 19],
  ["74.119.76.0", 22],
  ["102.132.96.0", 19],   // covers AS32934 /20 and AS63293 /24 subnets
  ["103.4.96.0", 22],
  ["129.134.0.0", 16],    // covers AS32934 /17 and AS63293 upper /17 subnets
  ["157.240.0.0", 16],    // covers AS32934 /17 and AS63293 /18 subnets
  ["163.70.128.0", 17],   // 2024: new Meta range
  ["163.77.132.0", 23],   // 2024: new Meta range
  ["163.77.136.0", 23],   // 2024: new Meta range
  ["163.77.160.0", 20],   // 2024: new Meta range
  ["173.252.64.0", 18],
  ["179.60.192.0", 22],
  ["185.60.216.0", 22],   // 2024: new Meta range
  ["185.89.216.0", 22],
  ["204.15.20.0", 22],
  // AS63293 (FACEBOOK-OFFNET) — off-net African subnets
  ["102.221.188.0", 22],
  // AS54115 (Facebook Inc. — corp network)
  ["163.114.128.0", 20],
  ["199.201.64.0", 22],
];

// Meta/Facebook IPv6 CIDR ranges (aggregate supernets)
// Sources: bgp.he.net/AS32934, bgp.he.net/AS63293, bgp.he.net/AS54115
const META_CIDRS_V6: Array<[string, number]> = [
  // AS32934
  ["2620:0:1c00::", 40],
  ["2a03:2880::", 32],    // main Meta/Facebook IPv6 allocation
  // AS63293 (off-net)
  ["2a03:2887::", 32],
  ["2c0f:ef78::", 32],    // African Meta IPv6
  // AS54115 (corp)
  ["2620:10d:c090::", 44],
];

function ip2int(ip: string): number {
  return ip.split(".").reduce((acc, oct) => (acc << 8) | parseInt(oct, 10), 0) >>> 0;
}

function cidrToRange(ip: string, prefix: number): [number, number] {
  const base = ip2int(ip);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return [(base & mask) >>> 0, (base | (~mask >>> 0)) >>> 0];
}

const META_V4_RANGES: [number, number][] = META_CIDRS_V4.map(([ip, prefix]) =>
  cidrToRange(ip, prefix)
);

function ipv6ToBigInt(addr: string): bigint {
  if (addr.includes("::")) {
    const [left, right] = addr.split("::");
    const leftParts = left ? left.split(":") : [];
    const rightParts = right ? right.split(":") : [];
    const missing = 8 - leftParts.length - rightParts.length;
    addr = [...leftParts, ...Array(missing).fill("0"), ...rightParts].join(":");
  }
  return addr.split(":").reduce(
    (acc, group) => (acc << 16n) | BigInt(parseInt(group || "0", 16)),
    0n
  );
}

function isMetaIPv6(addr: string): boolean {
  let n: bigint;
  try {
    n = ipv6ToBigInt(addr);
  } catch {
    return false;
  }
  for (const [cidr, prefix] of META_CIDRS_V6) {
    const base = ipv6ToBigInt(cidr);
    const mask =
      prefix === 0
        ? 0n
        : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - prefix)) - 1n);
    if ((n & mask) === (base & mask)) return true;
  }
  return false;
}

function isMetaIP(ip: string): boolean {
  if (
    !ip ||
    ip === "::1" ||
    ip.startsWith("127.") ||
    ip.startsWith("10.") ||
    ip.startsWith("192.168.") ||
    ip.startsWith("172.")
  )
    return false;

  // Strip IPv6-mapped IPv4 prefix (::ffff:1.2.3.4)
  const stripped = ip.replace(/^::ffff:/i, "");

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(stripped)) {
    const n = ip2int(stripped);
    return META_V4_RANGES.some(([lo, hi]) => n >= lo && n <= hi);
  }

  if (stripped.includes(":")) {
    return isMetaIPv6(stripped);
  }

  return false;
}

export type BotReason = "ua" | "ip" | "clean";

export interface DetectionResult {
  isBot: boolean;
  reason: BotReason;
  score: number; // 0-100
}

export function detectBot(ua: string, ip: string): DetectionResult {
  if (isMetaIP(ip)) {
    return { isBot: true, reason: "ip", score: 100 };
  }

  if (BOT_UA_PATTERNS.some((re) => re.test(ua))) {
    return { isBot: true, reason: "ua", score: 100 };
  }

  return { isBot: false, reason: "clean", score: 0 };
}
