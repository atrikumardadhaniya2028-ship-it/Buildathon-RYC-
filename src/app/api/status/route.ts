import { NextResponse } from "next/server";
import { mouserConfigured } from "@/lib/sources/mouser";
import { nexarConfigured } from "@/lib/sources/nexar";
import { claudeConfigured } from "@/lib/claude";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ mouser: mouserConfigured(), nexar: nexarConfigured(), claude: claudeConfigured() });
}
