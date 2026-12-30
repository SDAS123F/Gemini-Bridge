export function compareReleaseVersions(a, b) {
  const parse = (raw) => {
    const cleaned = String(raw ?? "").trim().replace(/^v/i, "");
    const m = cleaned.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/);
    if (!m) return null;
    const pre = m[4] || "";
    const parts = pre ? pre.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s.toLowerCase())) : [];
    const tier = !pre ? 0 : parts[0] === "plus" ? 1 : -1;
    return {
      major: Number(m[1] || 0),
      minor: Number(m[2] || 0),
      patch: Number(m[3] || 0),
      tier,
      parts: tier === 1 ? parts.slice(1) : parts,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  for (const key of ["major", "minor", "patch", "tier"]) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const va = pa.parts[i];
    const vb = pb.parts[i];
    if (va === vb) continue;
    if (va === undefined) return -1;
    if (vb === undefined) return 1;
    if (typeof va !== typeof vb) return typeof va === "number" ? -1 : 1;
    if (typeof va === "number") return va > vb ? 1 : -1;
    return String(va) > String(vb) ? 1 : -1;
  }
  return 0;
}
