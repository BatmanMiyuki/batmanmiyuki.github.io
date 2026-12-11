import { useState } from "react";
import {
  METALS,
  METAL_LABEL,
  XP,
  earnedOf,
  progressOf,
  pointsFromCounts,
  useStore,
  type Metal,
  type Platform,
} from "../lib/store";
import { fmtDate } from "../lib/util";
import { useSheet } from "../components/Sheet";
import { ProgressBar } from "../components/ui";
import { Cover } from "../components/Cover";
import { Label, btnDanger, btnGhost, btnPrimary } from "../components/controls";
import { ClockIcon, TrashIcon } from "../lib/icons2";
import { TrophyCup } from "../lib/icons";
import { SessionSheet } from "./PlaySheets";
import { TrophyImage } from "../components/TrophyImage";
import { levelFromPoints } from "../lib/levels";
import { cn } from "../utils/cn";

export function GameSheet({ gameId, onRemoved }: { gameId: string; onRemoved?: () => void }) {
  const { state, dispatch } = useStore();
  const { close, open, toast } = useSheet();
  const [confirm, setConfirm] = useState(false);
  const [statusFilter, setStatusFilter] = useState<"all" | "earned" | "missing">("all");
  const [metalFilter, setMetalFilter] = useState<"all" | Metal>("all");
  const [trophySort, setTrophySort] = useState<"original" | "earned" | "recent" | "name">("original");
  const g = state.games.find((x) => x.id === gameId);
  if (!g) return null;

  const earned = earnedOf(g);
  const progress = progressOf(g);
  const hasPlat = g.counts[0] > 0;
  const base = (g.trophies ?? []).filter(t => t.group === "default");
  const baseEarned = base.filter(t => t.earned).length;
  const groups = new Map<string, { name: string; trophies: typeof base }>();
  for (const t of g.trophies ?? []) {
    if (t.group === "default") continue;
    if (!groups.has(t.group)) groups.set(t.group, { name: t.groupName || `DLC ${t.group}`, trophies: [] });
    groups.get(t.group)!.trophies.push(t);
  }
  const filterTrophies = (list: typeof base) => {
    const filtered = list.filter(t => (statusFilter === "all" || (statusFilter === "earned" ? t.earned : !t.earned)) && (metalFilter === "all" || t.metal === metalFilter));
    if (trophySort === "earned") filtered.sort((a, b) => Number(b.earned) - Number(a.earned));
    if (trophySort === "recent") filtered.sort((a, b) => (b.at || 0) - (a.at || 0));
    if (trophySort === "name") filtered.sort((a, b) => a.name.localeCompare(b.name));
    return filtered;
  };
  const trophyList = (list: typeof base) => {
    const visible = filterTrophies(list);
    if (!visible.length) return <p className="rounded-xl border border-dashed border-white/10 p-4 text-xs text-mut-2">Aucun trophée ne correspond à ces filtres.</p>;
    return <ul className="space-y-2">{visible.map(t => <li key={`${t.group}-${t.id}`} className={cn("flex items-center gap-3 rounded-xl border p-3 transition-colors", t.earned ? "border-[#3ddc97]/35 bg-[#3ddc97]/[0.09]" : "border-white/[0.06] bg-white/[0.025]")}>
      <TrophyImage url={t.iconUrl} className="h-14 w-14 sm:h-16 sm:w-16" />
      <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="text-[13px] font-semibold text-white">{t.name}</span>
        <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", t.earned ? "bg-[#3ddc97]/20 text-[#83f5bd]" : "bg-white/[0.07] text-mut-2")}>{t.earned ? "✓ Obtenu" : "Non obtenu"}</span></div>
        {t.desc && <p className="mt-1 text-[11px] text-mut-2">{t.desc}</p>}
        <p className="mt-1 text-[10px] text-mut">{METAL_LABEL[t.metal]}{t.earned && (t.at ? ` · Obtenu le ${fmtDate(t.at)}` : " · date indisponible")}</p>
      </div><TrophyCup tone={t.metal} className="h-7 w-7 shrink-0" />
    </li>)}</ul>;
  };

  const can = (m: Metal) =>
    m === "plat" ? !hasPlat && earned >= g.total - 1 : !hasPlat && earned < g.total - 1;

  const unlock = (m: Metal) => {
    if (!can(m)) return;
    const before = levelFromPoints(pointsFromCounts(state.account)).level;
    const after = levelFromPoints(pointsFromCounts(state.account) + XP[m]).level;
    dispatch({ type: "unlock", gameId: g.id, metal: m });
    toast(
      after > before
        ? `Niveau ${after} atteint !`
        : m === "plat"
          ? `Platine obtenu · +${XP[m]} XP`
          : `Trophée ${METAL_LABEL[m].toLowerCase()} · +${XP[m]} XP`,
    );
  };

  const order: Metal[] = ["bronze", "silver", "gold", "plat"];

  return (
    <div className="pt-[2px]">
      <div className="flex items-center gap-[14px]">
        <Cover game={g} className="h-[84px] w-[84px] rounded-[14px]" />
        <div className="min-w-0 flex-1">
          <div className="text-[17px] leading-tight font-bold tracking-[-0.01em] text-white">{g.title}</div>
          <div className="mt-[7px] flex items-center gap-[8px]">
            <span className="rounded-[4px] border border-white/[0.09] bg-white/[0.04] px-[5px] py-[2px] text-[9.5px] font-medium tracking-[0.04em] text-mut-2">
              {g.platform}
            </span>
            {g.platDate && (
              <span className="tnum text-[11px] text-mut-2">Platiné le {fmtDate(g.platDate)}</span>
            )}
          </div>
        </div>
      </div>

      <div className="mt-[18px]">
        <div className="mb-[8px] flex items-baseline justify-between">
          <span className="tnum text-[12px] text-mut-2">
            {earned} / {g.total} trophées · progression globale (DLC inclus)
          </span>
          <span className="tnum text-[20px] font-bold text-white">{progress}%</span>
        </div>
        <ProgressBar value={progress} tone={progress === 100 ? "violet" : "blue"} height={7} />
      </div>

      {!g.trophies?.length && <div className="mt-[22px]">
        <Label>Débloquer un trophée</Label>
        <div className="grid grid-cols-4 gap-[8px]">
          {order.map((m) => {
            const ok = can(m);
            return (
              <button
                key={m}
                type="button"
                disabled={!ok}
                onClick={() => unlock(m)}
                className={cn(
                  "group flex flex-col items-center gap-[6px] rounded-[14px] border py-[12px] transition-all duration-200",
                  ok
                    ? "border-white/10 bg-white/[0.04] hover:-translate-y-[2px] hover:border-brand/60 hover:bg-brand/[0.1] active:scale-95"
                    : "cursor-not-allowed border-white/[0.05] bg-white/[0.02] opacity-45",
                )}
              >
                <TrophyCup tone={m} className="h-[28px] w-[28px]" />
                <span className="tnum text-[16px] leading-none font-bold text-white">
                  {g.counts[METALS.indexOf(m)]}
                </span>
                <span className="text-[10px] leading-none text-mut-2">{METAL_LABEL[m]}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-[10px] text-[11.5px] leading-snug text-mut">
          {hasPlat
            ? "Ce jeu est platiné. Bravo !"
            : earned >= g.total - 1
              ? "Il ne reste que la platine : débloque-la pour finir à 100 %."
              : `La platine se débloque quand il ne reste qu'un trophée (${g.total - 1 - earned} à obtenir avant).`}
        </p>
      </div>}
      {g.trophies?.length ? <div className="mt-6">
        <div className="mb-5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-sm font-bold text-white">Filtrer les trophées</h2><span className="text-xs text-mut-2">{filterTrophies(g.trophies).length} / {g.trophies.length} affichés</span></div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs text-mut-2">Statut<select className="field mt-1 w-full" value={statusFilter} onChange={e => setStatusFilter(e.target.value as typeof statusFilter)}><option value="all">Tous</option><option value="earned">Obtenus</option><option value="missing">Non obtenus</option></select></label>
            <label className="text-xs text-mut-2">Type<select className="field mt-1 w-full" value={metalFilter} onChange={e => setMetalFilter(e.target.value as typeof metalFilter)}><option value="all">Tous les types</option><option value="plat">Platine</option><option value="gold">Or</option><option value="silver">Argent</option><option value="bronze">Bronze</option></select></label>
            <label className="text-xs text-mut-2">Trier par<select className="field mt-1 w-full" value={trophySort} onChange={e => setTrophySort(e.target.value as typeof trophySort)}><option value="original">Ordre du jeu</option><option value="earned">Obtenus d'abord</option><option value="recent">Date d'obtention</option><option value="name">Nom A à Z</option></select></label>
          </div>
        </div>
        <div className="mb-3 rounded-xl border border-brand/20 bg-brand/[0.06] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-bold text-white">Jeu de base</h2><span className="text-xs text-mut-2">{baseEarned} / {base.length} trophées</span></div>
          <p className="mt-1 text-xs text-mut-2">{base.some(t => t.metal === "plat") ? (hasPlat ? "Platine obtenu" : "Le platine dépend du jeu de base, pas des DLC.") : "Aucun platine dans cette liste."}</p>
        </div>
        {base.length ? trophyList(base) : <p className="text-xs text-mut-2">Liste du jeu de base indisponible.</p>}
        {Array.from(groups, ([id, group]) => <section key={id} className="mt-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-bold text-white">{group.name}</h2><span className="text-xs text-mut-2">{group.trophies.filter(t => t.earned).length} / {group.trophies.length} trophées</span></div>
          {trophyList(group.trophies)}
        </section>)}
      </div> : <p className="mt-4 text-[11px] text-mut-2">Liste officielle indisponible. Importe les données depuis GitHub pour la consulter.</p>}
      <div className="mt-[20px] space-y-[10px]">
        <button
          type="button"
          className={btnGhost}
          onClick={() => open("Enregistrer une session", <SessionSheet gameId={g.id} />)}
        >
          <ClockIcon className="h-[17px] w-[17px]" />
          Enregistrer une session
        </button>
        <button
          type="button"
          className={confirm ? btnDanger : "flex h-[40px] w-full items-center justify-center gap-[7px] text-[12.5px] font-medium text-mut-2 transition-colors hover:text-[#ff6166]"}
          onClick={() => {
            if (!confirm) {
              setConfirm(true);
              return;
            }
            dispatch({ type: "removeGame", gameId: g.id });
            toast("Jeu retiré de la bibliothèque");
            if (onRemoved) onRemoved(); else close();
          }}
        >
          <TrashIcon className="h-[15px] w-[15px]" />
          {confirm ? "Confirmer la suppression" : "Retirer de ma bibliothèque"}
        </button>
      </div>
    </div>
  );
}

export function AddGameSheet() {
  const { dispatch } = useStore();
  const { close, toast } = useSheet();
  const [title, setTitle] = useState("");
  const [platform, setPlatform] = useState<Platform>("PS5");
  const [total, setTotal] = useState("40");

  const n = Math.round(Number(total));
  const valid = title.trim().length > 1 && Number.isFinite(n) && n >= 5 && n <= 200;

  return (
    <form
      className="pt-[4px]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        dispatch({ type: "addGame", title: title.trim(), platform, total: n });
        toast("Jeu ajouté à ta bibliothèque");
        close();
      }}
    >
      <Label>Titre du jeu</Label>
      <input
        className="field"
        autoFocus
        placeholder="Ex : Astro Bot"
        maxLength={60}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />

      <div className="mt-[16px]">
        <Label>Plateforme</Label>
        <div className="grid grid-cols-2 gap-[9px]">
          {(["PS5", "PS4"] as Platform[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPlatform(p)}
              aria-pressed={platform === p}
              className={cn(
                "h-[44px] rounded-[12px] border text-[14px] font-semibold transition-all",
                platform === p
                  ? "border-brand/70 bg-brand/[0.15] text-white"
                  : "border-white/10 bg-white/[0.03] text-mut-2 hover:border-white/25 hover:text-white",
              )}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-[16px]">
        <Label>Nombre de trophées (5 – 200)</Label>
        <input
          className="field tnum"
          inputMode="numeric"
          value={total}
          onChange={(e) => setTotal(e.target.value.replace(/[^\d]/g, ""))}
        />
      </div>

      <button type="submit" disabled={!valid} className={`${btnPrimary} mt-[22px]`}>
        Ajouter le jeu
      </button>
    </form>
  );
}
