/** Windows WebView2 and browser platform strings; never infer the OS from window width. */
export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return /^win/i.test(data?.platform || navigator.platform || navigator.userAgent || "")
    || /Windows/i.test(navigator.userAgent ?? "");
}
