import { NextResponse } from "next/server";
import { isValidSolanaAddress, isValidSolanaSignature } from "@/server/presets";
import { extractClientIp, perIpLiveLimiter } from "@/server/rate-limit";
import { verifySolanaTradeTransaction } from "@/server/solana-rpc";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const ip = extractClientIp(request.headers);
  const ipCheck = perIpLiveLimiter.tryConsume(`tx:${ip}`, 1);
  if (!ipCheck.allowed) {
    return NextResponse.json(
      { error: "RPC_RATE_LIMITED", retryAfterSec: ipCheck.retryAfterSec },
      { status: 429 }
    );
  }

  const url = new URL(request.url);
  const tx = url.searchParams.get("tx")?.trim() ?? "";
  const mintParam = url.searchParams.get("mint");

  if (!isValidSolanaSignature(tx)) {
    return NextResponse.json(
      { error: "INVALID_SIGNATURE", message: "Invalid 64-byte Solana transaction signature." },
      { status: 400 }
    );
  }

  let expectedMint: string | undefined;
  if (mintParam !== null && mintParam.trim() !== "") {
    if (!isValidSolanaAddress(mintParam.trim())) {
      return NextResponse.json(
        { error: "INVALID_MINT", message: "Invalid 32-byte Solana mint address." },
        { status: 400 }
      );
    }
    expectedMint = mintParam.trim();
  }

  const receipt = await verifySolanaTradeTransaction(tx, expectedMint);
  return NextResponse.json(receipt, { status: 200 });
}
