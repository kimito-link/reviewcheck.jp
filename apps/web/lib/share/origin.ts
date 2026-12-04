import { headers } from "next/headers";
import { originFromHost } from "./url";

/** 共有URLと og:image を、今開いているホストに合わせる。www は付けない。 */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  return originFromHost(
    h.get("x-forwarded-host") ?? h.get("host"),
    h.get("x-forwarded-proto"),
  );
}
