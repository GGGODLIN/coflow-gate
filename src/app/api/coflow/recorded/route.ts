import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import type { CoFlowCertificate } from "@/core/types";
import { verifyCertificate } from "@/core/verifier";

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
      const parsed = JSON.parse(content) as unknown;
      const check = verifyCertificate(parsed);
      if (!check.ok) {
        return NextResponse.json(
          {
            error: "RECORDED_FIXTURE_CORRUPTED",
            message: `Recorded fixture ${filename} failed schema/arithmetic verification.`,
          },
          { status: 500 }
        );
      }
      certificates.push(parsed as CoFlowCertificate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        continue;
      }
      return NextResponse.json(
        {
          error: "RECORDED_FIXTURE_CORRUPTED",
          message: `Recorded fixture ${filename} could not be read or parsed.`,
        },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({ certificates }, { status: 200 });
}
