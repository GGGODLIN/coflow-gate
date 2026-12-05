import fs from "node:fs";
import path from "node:path";
import type { CoFlowCertificate } from "@/core/types";
import { CoFlowWorkbench } from "@/components/CoFlowWorkbench";

const RECORDED_ORDER = [
  "trump-usdc-batch-collision.json",
  "pengu-jup-coliquidity.json",
  "cbbtc-usdc-liquid-control.json",
];

function loadRecordedCertificates(): CoFlowCertificate[] {
  const dir = path.resolve(process.cwd(), "data/recorded");
  const out: CoFlowCertificate[] = [];
  for (const file of RECORDED_ORDER) {
    const abs = path.join(dir, file);
    if (!fs.existsSync(abs)) continue;
    out.push(JSON.parse(fs.readFileSync(abs, "utf-8")) as CoFlowCertificate);
  }
  return out;
}

export default function HomePage() {
  const recordedCertificates = loadRecordedCertificates();
  return <CoFlowWorkbench recordedCertificates={recordedCertificates} />;
}
