// Uploads a file to /api/samvad in 4 MB pieces. Calls onProgress(0..1). Returns { fid, token }.
window.uploadFile = async function (file, kind, onProgress = () => {}) {
  const post = async (a, data) => {
    const r = await fetch(`/api/samvad?a=${a}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || "Upload failed");
    return j;
  };
  const type = file.type || (kind === "video" ? "video/mp4" : "image/jpeg");
  const init = await post("init", { kind, size: file.size, type });
  const { fid, token, chunk } = init;
  const n = Math.ceil(file.size / chunk);
  for (let i = 0; i < n; i++) {
    const piece = file.slice(i * chunk, Math.min(file.size, (i + 1) * chunk));
    let tries = 0;
    for (;;) {
      try {
        const r = await fetch(`/api/samvad?a=chunk&fid=${fid}&i=${i}&t=${token}`, { method: "PUT", body: piece });
        if (!r.ok) throw new Error("piece failed");
        break;
      } catch (e) {
        if (++tries >= 4) throw new Error("Upload interrupted. Please check your internet and try again.");
        await new Promise(r => setTimeout(r, 1200 * tries));
      }
    }
    onProgress((i + 1) / n);
  }
  await post("finish", { fid, token });
  return { fid, token };
};

// Shrinks a photo in the browser so uploads are quick (max 1400px, JPEG).
window.shrinkPhoto = function (file, max = 1400) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => resolve(b ? new File([b], "photo.jpg", { type: "image/jpeg" }) : file), "image/jpeg", 0.86);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = () => resolve(file);
    img.src = URL.createObjectURL(file);
  });
};

window.DISTRICTS = {
  "Jammu Division": ["Jammu", "Samba", "Kathua", "Udhampur", "Reasi", "Doda", "Kishtwar", "Ramban", "Rajouri", "Poonch"],
  "Kashmir Division": ["Srinagar", "Budgam", "Ganderbal", "Anantnag", "Kulgam", "Pulwama", "Shopian", "Baramulla", "Bandipora", "Kupwara"],
};
window.fillDistricts = function (sel) {
  for (const [g, list] of Object.entries(DISTRICTS)) {
    const og = document.createElement("optgroup"); og.label = g;
    for (const d of list) { const o = document.createElement("option"); o.textContent = d; og.appendChild(o); }
    sel.appendChild(og);
  }
};
window.esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
window.fileUrl = (fid) => `/api/samvad?a=file&fid=${fid}`;
window.videoUrl = (fid) => fileUrl(fid) + "#t=0.5";
