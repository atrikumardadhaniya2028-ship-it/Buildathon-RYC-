// Firecrawl is used narrowly: one search restricted to the part manufacturer's own
// domain, for one MPN, returning that page's markdown. No site crawling.
// Docs: https://docs.firecrawl.dev/features/search (v2)

export function firecrawlConfigured() {
  return Boolean(process.env.FIRECRAWL_API_KEY);
}

const DOMAINS: [RegExp, string][] = [
  [/stmicro|^st$/i, "st.com"],
  [/texas instruments|^ti$/i, "ti.com"],
  [/murata/i, "murata.com"],
  [/yageo/i, "yageo.com"],
  [/espressif/i, "espressif.com"],
  [/nexperia/i, "nexperia.com"],
  [/global connector|^gct$/i, "gct.co"],
  [/microchip|atmel/i, "microchip.com"],
  [/analog devices|linear tech|maxim/i, "analog.com"],
  [/nxp/i, "nxp.com"],
  [/infineon|cypress/i, "infineon.com"],
  [/onsemi|on semi/i, "onsemi.com"],
  [/vishay/i, "vishay.com"],
  [/tdk/i, "tdk.com"],
  [/samsung electro/i, "samsungsem.com"],
  [/kemet/i, "kemet.com"],
  [/rohm/i, "rohm.com"],
  [/renesas/i, "renesas.com"],
  [/diodes inc/i, "diodes.com"],
  [/bourns/i, "bourns.com"],
  [/molex/i, "molex.com"],
  [/te connectivity/i, "te.com"],
  [/wurth|würth/i, "we-online.com"],
  [/silicon lab/i, "silabs.com"],
  [/nordic/i, "nordicsemi.com"],
  [/raspberry/i, "raspberrypi.com"],
];

export function manufacturerDomain(name: string | null | undefined): string | null {
  if (!name) return null;
  for (const [re, d] of DOMAINS) if (re.test(name.trim())) return d;
  return null;
}

export type DocPage = { url: string; title: string; markdown: string };

export async function findManufacturerDoc(mpn: string, domain: string): Promise<DocPage | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await fetch("https://api.firecrawl.dev/v2/search", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` },
      body: JSON.stringify({ query: `${mpn} datasheet product status`, limit: 1, includeDomains: [domain], scrapeOptions: { formats: ["markdown"], onlyMainContent: true } }),
      signal: ctl.signal,
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Firecrawl HTTP ${res.status}`);
    const j = await res.json();
    const items: { url?: string; title?: string; markdown?: string; metadata?: { title?: string; sourceURL?: string } }[] = Array.isArray(j.data) ? j.data : j.data?.web || [];
    const hit = items.find((x) => x.markdown && (x.url || x.metadata?.sourceURL));
    if (!hit) return null;
    return { url: hit.url || hit.metadata!.sourceURL!, title: hit.title || hit.metadata?.title || "", markdown: String(hit.markdown) };
  } finally {
    clearTimeout(t);
  }
}
