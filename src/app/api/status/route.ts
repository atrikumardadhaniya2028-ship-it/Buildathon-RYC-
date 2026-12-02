import { NextResponse } from "next/server";
import { mouserConfigured } from "@/lib/sources/mouser";
import { nexarConfigured } from "@/lib/sources/nexar";
import { claudeConfigured } from "@/lib/claude";
import { firecrawlConfigured } from "@/lib/sources/firecrawl";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({
    mouser: mouserConfigured(),
    nexar: nexarConfigured(),
    claude: claudeConfigured(),
    firecrawl: firecrawlConfigured(),
    vars: {
      MOUSER_API_KEY: Boolean(process.env.MOUSER_API_KEY),
      NEXAR_CLIENT_ID: Boolean(process.env.NEXAR_CLIENT_ID),
      NEXAR_CLIENT_SECRET: Boolean(process.env.NEXAR_CLIENT_SECRET),
      ANTHROPIC_API_KEY: Boolean(process.env.ANTHROPIC_API_KEY),
      FIRECRAWL_API_KEY: Boolean(process.env.FIRECRAWL_API_KEY),
    },
  });
}
