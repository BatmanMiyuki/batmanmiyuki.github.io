import { useState } from "react";
import { TrophyCup } from "../lib/icons";
import { METAL_LABEL, useStore, type Metal } from "../lib/store";
import { Card, ProgressBar } from "../components/ui";
import { btnPrimary } from "../components/controls";
import { useSheet } from "../components/Sheet";

const METALS: Metal[] = ["plat", "gold", "silver", "bronze"];

export function Wrap2026Sheet() {
  const { state } = useStore();
  const trophies = state.games.flatMap(game => game.trophies ?? []);
  const inYear = trophies.filter(t => t.earned && typeof t.at === "number" && Number.isFinite(t.at) && new Date(t.at).getFullYear() === 2026);
  const undated = trophies.filter(t => t.earned && (typeof t.at !== "number" || !Number.isFinite(t.at))).length;
  const unavailableGames = state.games.filter(game => !game.trophies?.length).length;
  return <div className="space-y-5 pb-4">
    <div className="overflow-hidden rounded-2xl border border-brand/25 bg-gradient-to-br from-brand/20 via-white/[0.04] to-transparent p-5">
      <p className="text-[10px] font-bold tracking-[0.22em] text-brand-2 uppercase">Ton année PlayStation</p>
      <h2 className="mt-1 text-3xl font-black tracking-tight text-white">Wrap-up 2026</h2>
      <p className="mt-3 text-sm text-mut-2">Les trophées débloqués en 2026, jeu de base et DLC compris.</p>
      <div className="mt-6 text-5xl font-black tabular-nums text-white">{inYear.length.toLocaleString("fr-FR")}</div>
      <p className="mt-1 text-xs text-mut-2">trophées obtenus</p>
    </div>
    <div className="grid grid-cols-2 gap-3">
      {METALS.map(metal => <Card key={metal} className="flex items-center gap-3 p-4">
        <TrophyCup tone={metal} className="h-9 w-9 shrink-0" />
        <div><div className="text-xl font-bold tabular-nums text-white">{inYear.filter(t => t.metal === metal).length}</div><div className="text-xs text-mut-2">{METAL_LABEL[metal]}</div></div>
      </Card>)}
    </div>
    {inYear.length === 0 && <p className="text-sm text-mut-2">Aucun trophée daté de 2026 dans les données actuellement importées.</p>}
    <p className="text-xs leading-relaxed text-mut-2">Calculé à partir des dates enregistrées dans ta bibliothèque, selon le fuseau horaire de ton appareil. Importe les dernières données GitHub pour mettre le bilan à jour.</p>
    {(undated > 0 || unavailableGames > 0) && <p className="rounded-xl border border-amber-400/20 bg-amber-400/[0.07] p-3 text-xs leading-relaxed text-amber-100">Bilan potentiellement incomplet : {undated} trophée(s) obtenu(s) sans date et {unavailableGames} jeu(x) sans liste détaillée. Ils ne peuvent pas être attribués à 2026.</p>}
  </div>;
}

function localDateString(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function dateDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const [y, m, d] = value.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const parsed = new Date(ms);
  return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d ? ms : NaN;
}

export function NpssoReminderSheet() {
  const { state, dispatch } = useStore();
  const { toast } = useSheet();
  const [date, setDate] = useState(state.settings.npssoIssuedDate ?? "");
  const today = localDateString(new Date());
  const saved = state.settings.npssoIssuedDate;
  const issued = saved ? dateDay(saved) : NaN;
  const validSaved = Number.isFinite(issued) && issued <= dateDay(today);
  const expires = validSaved ? issued + 60 * 86400000 : NaN;
  const days = validSaved ? Math.max(0, Math.ceil((expires - dateDay(today)) / 86400000)) : null;
  const expirationLabel = validSaved ? new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(expires)) : null;
  const validInput = Number.isFinite(dateDay(date)) && dateDay(date) <= dateDay(today);

  return <div className="space-y-5 pb-4">
    <Card className="p-5">
      <p className="text-xs font-semibold tracking-wide text-mut-2 uppercase">Rappel estimatif NPSSO</p>
      {days === null ? <p className="mt-3 text-sm text-white">Renseigne la date d'obtention du jeton pour démarrer le décompte.</p> : <>
        <p className="mt-3 text-3xl font-bold tabular-nums text-white">{days > 0 ? `${days} jour${days > 1 ? "s" : ""}` : "Renouvellement à vérifier"}</p>
        <p className="mt-1 text-xs text-mut-2">Échéance indicative : {expirationLabel}</p>
        <ProgressBar className="mt-4" value={Math.max(0, Math.min(100, (60 - days) / 60 * 100))} height={6} />
      </>}
    </Card>
    <p className="text-xs leading-relaxed text-mut-2">Estimation basée sur environ 60 jours après l'obtention du NPSSO. Sony peut l'invalider plus tôt ou plus tard : ce n'est pas une vérification de sa validité. Le rappel est visible uniquement dans l'application, sans notification automatique.</p>
    <div>
      <label htmlFor="npsso-date" className="mb-2 block text-xs font-semibold text-white">Date d'obtention du NPSSO actuel</label>
      <input id="npsso-date" type="date" className="field" max={today} value={date} onChange={e => setDate(e.target.value)} />
      <button type="button" disabled={!validInput} className={`${btnPrimary} mt-3`} onClick={() => { dispatch({ type: "settings", fn: settings => ({ ...settings, npssoIssuedDate: date }) }); toast("Date enregistrée sur cet appareil"); }}>Enregistrer la date</button>
      {saved && <button type="button" className="mt-3 text-xs text-mut-2 underline" onClick={() => { dispatch({ type: "settings", fn: settings => ({ ...settings, npssoIssuedDate: undefined }) }); setDate(""); toast("Rappel effacé"); }}>Effacer le rappel</button>}
    </div>
    <p className="text-xs leading-relaxed text-mut-2">La date est enregistrée avec tes paramètres sur cet appareil. Ne saisis jamais ton NPSSO dans Platina ni dans une conversation. Lorsque tu dois le renouveler, récupère-le auprès de Sony, mets à jour le secret <strong>PSN_NPSSO</strong> dans GitHub Actions, puis relance le workflow. Générer un nouveau jeton peut invalider le précédent.</p>
    <a href="https://ca.account.sony.com/api/v1/ssocookie" target="_blank" rel="noopener noreferrer" className="inline-block text-xs font-semibold text-brand-2 underline">Ouvrir la page officielle Sony ↗</a>
  </div>;
}
