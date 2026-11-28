/** Make a relative Vynl stream path fetchable by a Sonos speaker; absolute URIs pass through. */
export function toSonosUri(uri: string, base: string): string {
  return uri.startsWith("/") ? base.replace(/\/$/, "") + uri : uri;
}
