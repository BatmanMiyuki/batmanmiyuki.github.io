import { useState } from "react";
export function TrophyImage({ url, className = "" }: { url?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  return <span className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/[0.05] ${className}`}>
    {url && !failed ? <img src={url} alt="" loading="lazy" className="h-full w-full object-cover" onError={() => setFailed(true)} /> : <span aria-label="Image indisponible" className="text-[9px] text-mut-2">—</span>}
  </span>;
}
