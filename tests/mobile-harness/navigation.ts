export const usePathname = () => `/dashboard/${new URLSearchParams(location.search).get("screen") || "dialer"}`;
export const useRouter = () => ({
  push: (href: string) => {
    const target = new URL(href, location.origin);
    const callLead = target.pathname.match(/^\/dashboard\/call\/([^/]+)$/);
    const next = new URL(location.href);
    if (callLead) {
      next.searchParams.set("screen", "call");
      next.searchParams.set("lead", decodeURIComponent(callLead[1]));
      next.searchParams.delete("leadId");
    } else if (target.pathname === "/dashboard/dialer") {
      next.searchParams.set("screen", "dialer");
      next.searchParams.delete("lead");
    } else return;
    location.assign(`${next.pathname}${next.search}`);
  },
  refresh: () => location.reload(),
}); export function redirect() { throw Error("Harness redirect"); } export function notFound() { throw Error("Harness not found"); }