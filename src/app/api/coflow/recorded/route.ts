import fs from "node:fs";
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
    if (!fs.existsSync(filePath)) continue;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as CoFlowCertificate;
    certificates.push(raw);
  }

  return NextResponse.json({ certificates }, { status: 200 });
}
