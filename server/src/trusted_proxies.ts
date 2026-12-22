import { AsyncLocalStorage } from "node:async_hooks";
import { BlockList, isIP } from "node:net";

export const peerAddress = new AsyncLocalStorage<string | undefined>();

export function parseTrustedProxies(input = "") {
  const list = new BlockList();
  if (!input.trim()) return list;
  for (const entry of input.split(",")) {
    const [address, prefix, ...extra] = entry.trim().split("/");
    const family = isIP(address);
    if (
      !family ||
      extra.length ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128)))
    )
      throw new Error("Invalid PA_TRUSTED_PROXIES address or CIDR");
    const type = family === 4 ? "ipv4" : "ipv6";
    if (prefix === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(prefix), type);
  }
  return list;
}
export function clientIp(
  peer: string | undefined,
  forwarded: string | undefined,
  trusted: BlockList,
) {
  if (!peer || !forwarded) return peer;
  let address = peer;
  for (const hop of forwarded.split(",").reverse()) {
    const family = isIP(address);
    if (!family) return peer;
    if (!trusted.check(address, family === 6 ? "ipv6" : "ipv4")) break;
    const next = hop.trim();
    if (!isIP(next)) return peer;
    address = next;
  }
  return address;
}
