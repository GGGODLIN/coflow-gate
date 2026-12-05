import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import type { CoFlowCertificate } from "@/core/types";

export const runtime = "nodejs";

const RECORDED_ORDER = [
  "trump-usdc-batch-collision.json",
  "pengu-jup-coliquidity.json",
  "cbbtc-usdc-liquid-control.json",
];

export async function GET() {
  const dir = path.resolve(process.cwd(), "data/recorded");
  const certificates: CoFlowCertificate[] = [];

  for (const filename of RECORDED_ORDER) {
    const filePath = path.join(dir, filename);
    try {
      const content = await fs.readFile(filePath, "utf-8");
      certificates.push(JSON.parse(content) as CoFlowCertificate);
    } catch {
      // Skip missing or unreadable fixture cleanly rather than crashing route
    }
  }

  return NextResponse.json({ certificates }, { status: 200 });
}
