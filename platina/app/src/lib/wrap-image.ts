type Counts = { plat: number; gold: number; silver: number; bronze: number; total: number };

/** Dessine le bilan localement : aucune donnée ni image n'est envoyée à un serveur. */
export async function downloadWrap2026(counts: Counts) {
  const names = ["plat", "gold", "silver", "bronze"] as const;
  const images = await Promise.all(names.map(name => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Image de trophée indisponible"));
    image.src = new URL(`images/wrap/${name}.png`, document.baseURI).href;
  })));
  const canvas = document.createElement("canvas");
  canvas.width = 1080; canvas.height = 1400;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas indisponible");
  const gradient = ctx.createLinearGradient(0, 0, 1080, 1400);
  gradient.addColorStop(0, "#192845"); gradient.addColorStop(0.5, "#101523"); gradient.addColorStop(1, "#080b13");
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, 1080, 1400);
  const glow = ctx.createRadialGradient(430, 460, 20, 430, 460, 430);
  glow.addColorStop(0, "rgba(68,126,255,.25)"); glow.addColorStop(1, "rgba(68,126,255,0)");
  ctx.fillStyle = glow; ctx.fillRect(0, 0, 1080, 1000);
  ctx.save(); ctx.translate(65, 55); ctx.scale(1.7, 1.7);
  ctx.fillStyle = "#3b7bff"; ctx.fill(new Path2D("M4 4h15l8.5 15.5L19 34 4 4Z"));
  ctx.fillStyle = "#92bdff"; ctx.fill(new Path2D("M24.5 4H40L25 34l-4-7.6L28.6 12 24.5 4Z"));
  ctx.fillStyle = "#c9dcff"; ctx.fill(new Path2D("M19.6 14.6h4.8L22 22.6l-2.4-8Z")); ctx.restore();
  ctx.textAlign = "left"; ctx.fillStyle = "#f6f8ff"; ctx.font = "bold 39px sans-serif"; ctx.fillText("PLATINA", 145, 106);
  ctx.textAlign = "center"; ctx.fillStyle = "#a6c6ff"; ctx.font = "bold 25px sans-serif"; ctx.fillText("TON ANNÉE PLAYSTATION", 540, 220);
  ctx.fillStyle = "#fff"; ctx.font = "900 68px sans-serif"; ctx.fillText("WRAP-UP 2026", 540, 305);
  ctx.fillStyle = "#aab6ca"; ctx.font = "30px sans-serif"; ctx.fillText("TU LES AS GAGNÉS", 540, 355);
  ctx.drawImage(images[0], 190, 400, 310, 460);
  ctx.textAlign = "left"; ctx.fillStyle = "#fff"; ctx.font = "900 110px sans-serif"; ctx.fillText(`+${counts.plat}`, 555, 625);
  ctx.fillStyle = "#d0e2ff"; ctx.font = "bold 36px sans-serif"; ctx.fillText("Platine", 560, 685);
  const positions = [220, 540, 860], labels = ["Or", "Argent", "Bronze"], values = [counts.gold, counts.silver, counts.bronze];
  for (let i = 0; i < 3; i++) {
    ctx.drawImage(images[i + 1], positions[i] - 100, 895, 200, 220);
    ctx.textAlign = "center"; ctx.fillStyle = "#fff"; ctx.font = "900 58px sans-serif"; ctx.fillText(`+${values[i]}`, positions[i], 1180);
    ctx.fillStyle = "#aebdd5"; ctx.font = "bold 28px sans-serif"; ctx.fillText(labels[i], positions[i], 1220);
  }
  ctx.fillStyle = "#81b2ff"; ctx.font = "bold 34px sans-serif"; ctx.textAlign = "center";
  ctx.fillText(`${counts.total.toLocaleString("fr-FR")} trophées obtenus en 2026`, 540, 1320);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("Export impossible")), "image/png"));
  const url = URL.createObjectURL(blob); const link = document.createElement("a");
  link.href = url; link.download = "platina-wrap-up-2026.png"; document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}
