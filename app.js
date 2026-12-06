// Garage — application iPhone hors ligne.
// Les données vivent uniquement dans le téléphone (IndexedDB). Rien ne passe par Internet
// (la page l'interdit au navigateur, voir Content-Security-Policy dans index.html).
// Chaque fiche porte un identifiant unique et une date de modification : la
// synchronisation avec le PC pourra être rebranchée plus tard sans migration.
"use strict";
{
  const TABLES = ["vehicules", "evenements", "documents"];
  const TYPES = {
    entretien: "Entretien", reparation: "Réparation", restauration: "Restauration",
    controle_technique: "Contrôle technique", achat: "Achat", expertise: "Expertise",
    sortie: "Sortie / rallye", releve_km: "Relevé kilométrique", autre: "Autre",
  };
  const CATS = {
    facture: "Facture", carte_grise: "Carte grise", ffve: "Attestation FFVE", expertise: "Expertise",
    assurance: "Assurance", doc_technique: "Doc technique", photo: "Photo",
    historique: "Historique / ancien propriétaire", autre: "Autre",
  };
  const etat = { vehicules: new Map(), evenements: new Map(), documents: new Map() };
  let db = null, derniereSauvegarde = 0;
  const $ = (s) => document.querySelector(s);
  const vue = $("#vue");

  // ---------- Outils ----------
  const esc = (v) => v == null ? "" : String(v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nouvelId = () => {
    const a = new Uint8Array(16); crypto.getRandomValues(a);
    return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
  };
  const aujourdhui = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const fr = (d) => d && d.length >= 10 ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "";
  const nb = (v) => Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 0 });
  const km = (v) => v == null || v === "" ? "" : `${nb(v)} km`;
  const euros = (v) => v == null || v === "" ? "" : `${nb(v)} €`;
  const heure = (ms) => new Date(ms).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const jour = (s) => { const [a, m, j] = s.split("-").map(Number); return new Date(a, m - 1, j); };
  const joursAvant = (s) => Math.round((jour(s) - jour(aujourdhui())) / 86400000);
  const actifs = (t) => [...etat[t].values()].filter((o) => !o.supprime);
  const nombre = (v) => v === "" || v == null ? null : Number(v);

  // ---------- Stockage dans le téléphone (IndexedDB) ----------
  const req = (r) => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  function ouvrirBase() {
    return new Promise((ok, ko) => {
      const r = indexedDB.open("garage", 2);
      r.onupgradeneeded = () => {
        const d = r.result, a = (n) => d.objectStoreNames.contains(n);
        for (const t of TABLES) if (!a(t)) d.createObjectStore(t, { keyPath: "id" });
        if (!a("fichiers")) d.createObjectStore("fichiers");
        if (!a("meta")) d.createObjectStore("meta");
        if (!a("aimporter")) d.createObjectStore("aimporter", { keyPath: "id" }); // factures en attente de validation
      };
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ko(r.error);
    });
  }
  const magasin = (nom, mode = "readonly") => db.transaction(nom, mode).objectStore(nom);
  const lire = (nom, cle) => req(magasin(nom).get(cle));
  const ecrire = (nom, val, cle) => req(cle === undefined ? magasin(nom, "readwrite").put(val) : magasin(nom, "readwrite").put(val, cle));
  const effacer = (nom, cle) => req(magasin(nom, "readwrite").delete(cle));

  async function charger() {
    db = await ouvrirBase();
    for (const t of TABLES) for (const o of await req(magasin(t).getAll())) etat[t].set(o.id, o);
    derniereSauvegarde = (await lire("meta", "derniereSauvegarde")) || 0;
    await compterAValider();
    try { await navigator.storage?.persist?.(); } catch { /* facultatif */ }
  }

  // Toute modification passe par ici : horodatée (utile pour la future synchro PC).
  async function sauver(table, obj) {
    obj.maj = Math.max(Date.now(), (obj.maj || 0) + 1);
    obj._sale = 1;
    obj.supprime = obj.supprime ? 1 : 0;
    etat[table].set(obj.id, obj);
    await ecrire(table, obj);
    afficherStatut();
  }
  async function supprimer(table, id) {
    const o = etat[table].get(id);
    if (!o) return;
    await sauver(table, { ...o, supprime: 1 });
    if (table === "documents") await effacer("fichiers", id);
    if (table === "vehicules") {
      for (const e of actifs("evenements").filter((e) => e.vehicule_id === id)) await supprimer("evenements", e.id);
      for (const d of actifs("documents").filter((d) => d.vehicule_id === id)) await supprimer("documents", d.id);
    }
  }

  // ---------- Sauvegarde (fichier) ----------
  // Pas de serveur : la sauvegarde est un fichier que vous rangez où vous voulez
  // (app Fichiers « Sur mon iPhone », clé USB, AirDrop vers un ordinateur...).
  async function modifsDepuisSauvegarde() {
    let n = 0;
    for (const t of TABLES) for (const o of etat[t].values()) if (o.maj > derniereSauvegarde) n++;
    return n;
  }
  async function afficherStatut() {
    const b = $("#statut"), n = await modifsDepuisSauvegarde();
    const jours = derniereSauvegarde ? Math.floor((Date.now() - derniereSauvegarde) / 86400000) : null;
    b.className = "";
    if (!n && derniereSauvegarde) b.textContent = "✓ Sauvegardé";
    else if (!n) b.textContent = "Sauvegarde";
    else { b.textContent = `${n} non sauvegardé${n > 1 ? "s" : ""}`; b.className = jours === null || jours > 14 ? "erreur" : "attente"; }
  }
  $("#statut").addEventListener("click", () => { location.hash = "sauvegarde"; });

  const enBase64 = (blob) => new Promise((ok, ko) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",")[1] || "");
    r.onerror = () => ko(r.error);
    r.readAsDataURL(blob);
  });
  const deBase64 = (b64, type) => {
    const bin = atob(b64), a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return new Blob([a], { type: type || "application/octet-stream" });
  };

  async function exporter(bouton) {
    bouton.disabled = true; bouton.textContent = "Préparation…";
    try {
      const donnees = { format: "garage-sauvegarde", version: 1, date: Date.now(), tables: {}, fichiers: {} };
      for (const t of TABLES) donnees.tables[t] = [...etat[t].values()].map(({ _sale, ...r }) => r);
      for (const d of actifs("documents")) {
        const f = await lire("fichiers", d.id);
        if (f) donnees.fichiers[d.id] = { type: f.blob.type, data: await enBase64(f.blob) };
      }
      const nom = `garage-sauvegarde-${aujourdhui()}.json`;
      const fichier = new File([JSON.stringify(donnees)], nom, { type: "application/json" });
      if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
        try { await navigator.share({ files: [fichier], title: nom }); }
        catch (err) { if (err.name === "AbortError") return; throw err; }
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(fichier); a.download = nom; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      }
      derniereSauvegarde = Date.now();
      await ecrire("meta", derniereSauvegarde, "derniereSauvegarde");
      await afficherStatut();
      rendre();
    } catch (err) {
      alert("La sauvegarde a échoué : " + err.message);
    } finally { bouton.disabled = false; bouton.textContent = "Créer une sauvegarde"; }
  }

  // Restauration : fusionne avec ce qui existe (la version la plus récente de chaque fiche gagne)
  async function importer(fichier) {
    const donnees = JSON.parse(await fichier.text());
    if (donnees.format !== "garage-sauvegarde") throw new Error("Ce fichier n'est pas une sauvegarde du Garage.");
    let n = 0;
    for (const t of TABLES) for (const o of donnees.tables[t] || []) {
      const actuel = etat[t].get(o.id);
      if (actuel && actuel.maj >= o.maj) continue;
      etat[t].set(o.id, o); await ecrire(t, o); n++;
      if (t === "documents" && o.supprime) await effacer("fichiers", o.id);
    }
    for (const [id, f] of Object.entries(donnees.fichiers || {})) {
      if (!(await lire("fichiers", id)) && etat.documents.get(id) && !etat.documents.get(id).supprime)
        await ecrire("fichiers", { blob: deBase64(f.data, f.type) }, id);
    }
    return n;
  }

  // Règles d'entretien : au temps ET au kilométrage (les anciennes roulent peu)
  const REGLES = [
    { nom: "Vidange moteur", mot: "vidange", mois: 12, km: 5000 },
    { nom: "Liquide de frein", mot: "liquide de frein", mois: 24 },
    { nom: "Pneus (âge)", mot: "pneu", mois: 72 },
    { nom: "Liquide de refroidissement", mot: "refroidissement", mois: 36 },
  ];

  // ---------- Calculs ----------
  function evenementsDe(vid) {
    return actifs("evenements").filter((e) => e.vehicule_id === vid)
      .sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.maj - a.maj);
  }
  const documentsDe = (vid) => actifs("documents").filter((d) => d.vehicule_id === vid)
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  function chiffres(v) {
    const ev = evenementsDe(v.id);
    const kms = ev.map((e) => e.km).filter((k) => k != null && k !== "");
    const dep = ev.reduce((s, e) => s + (Number(e.cout) || 0), 0);
    return { km: kms.length ? Math.max(...kms.map(Number)) : v.km_achat, depenses: dep,
             total: (Number(v.prix_achat) || 0) + dep, nbDocs: documentsDe(v.id).length };
  }
  function alertes() {
    const sortie = [];
    for (const v of actifs("vehicules")) {
      if (v.ct_prochain) {
        const j = joursAvant(v.ct_prochain);
        if (j < 0) sortie.push({ v, n: "urgent", t: `Contrôle technique dépassé depuis ${-j} jours` });
        else if (j <= 60) sortie.push({ v, n: "bientot", t: `Contrôle technique dans ${j} jours (${fr(v.ct_prochain)})` });
      }
      if (v.assurance_echeance) {
        const j = joursAvant(v.assurance_echeance);
        if (j < 0) sortie.push({ v, n: "urgent", t: "Échéance d'assurance dépassée" });
        else if (j <= 30) sortie.push({ v, n: "bientot", t: `Échéance d'assurance dans ${j} jours` });
      }
      const ev = evenementsDe(v.id), kmActuel = chiffres(v).km;
      for (const r of REGLES) {
        const d = ev.find((e) => [e.titre, e.description].some((x) => x && x.toLocaleLowerCase("fr").includes(r.mot)));
        if (!d || !d.date) continue;
        const a = jour(d.date), auj = jour(aujourdhui());
        const mois = (auj.getFullYear() - a.getFullYear()) * 12 + auj.getMonth() - a.getMonth();
        const raisons = [];
        if (r.mois && mois >= r.mois) raisons.push(`il y a ${mois} mois`);
        if (r.km && d.km != null && kmActuel != null && kmActuel - d.km >= r.km) raisons.push(`${nb(kmActuel - d.km)} km parcourus depuis`);
        if (raisons.length) sortie.push({ v, n: "bientot", t: `${r.nom} à prévoir (dernière : ${raisons.join(", ")})` });
      }
    }
    const jours = derniereSauvegarde ? Math.floor((Date.now() - derniereSauvegarde) / 86400000) : null;
    if (actifs("vehicules").length && (jours === null || jours > 30))
      sortie.unshift({ v: { nom: "Sauvegarde" }, n: "urgent", t: jours === null ? "Aucune sauvegarde n'a encore été faite" : `Dernière sauvegarde il y a ${jours} jours` });
    return sortie.sort((a, b) => (a.n === "urgent" ? 0 : 1) - (b.n === "urgent" ? 0 : 1));
  }

  // ---------- Écrans ----------
  function entete(titre, retour) {
    $("#titre").textContent = titre;
    const b = $("#retour");
    b.hidden = !retour;
    b.onclick = () => { location.hash = retour || ""; };
  }

  function ecranAccueil() {
    entete("Mes anciennes", null);
    const vs = actifs("vehicules").sort((a, b) => (a.annee || 0) - (b.annee || 0));
    const al = alertes();
    const nR = echeances().length;
    vue.innerHTML = `<div class="accueil-haut">
      ${nbAValider ? `<a class="bandeau lien-bandeau" href="#valider"><b>${nbAValider} facture${nbAValider > 1 ? "s" : ""} à valider</b><span>›</span></a>` : ""}
      <div class="actions trois"><a class="btn" href="#importer">Importer des factures</a>
      <a class="btn second" href="#rappels">Rappels${nR ? ` (${nR})` : ""}</a></div>
      <form id="fRech"><input id="chercher" type="search" placeholder="Rechercher : embrayage, Dupont…" aria-label="Rechercher"></form>
      ${al.length ? `<h2>À surveiller</h2>${al.map((a) => `<div class="alerte ${a.n}"><b>${esc(a.v.nom)}</b> — ${esc(a.t)}</div>`).join("")}` : ""}
      </div><h2>Le garage</h2><div class="grille-voitures">
      ${vs.map((v) => { const c = chiffres(v); return `<a class="carte" href="#v/${v.id}">
        <h3>${esc(v.nom)}</h3><div class="meta">${esc([v.marque, v.modele, v.annee].filter(Boolean).join(" "))}
        ${v.immatriculation ? " · " + esc(v.immatriculation) : ""}</div>
        <div class="chiffres"><div><b>${km(c.km) || "—"}</b><span>compteur</span></div>
        <div><b>${euros(c.depenses) || "0 €"}</b><span>travaux</span></div>
        <div><b>${c.nbDocs}</b><span>documents</span></div></div></a>`; }).join("")
        || `<p class="vide">Aucune voiture pour l'instant. Ajoutez la première.</p>`}</div>
      <div class="actions"><a class="btn plein" href="#nouveau">+ Ajouter un véhicule</a>
      <a class="btn second plein" href="#sauvegarde">Sauvegarde et restauration</a></div>
      <p class="meta">Vos données restent uniquement dans ce téléphone : l'appli n'a pas le droit d'envoyer quoi que ce soit sur Internet.</p>`;
    $("#fRech").onsubmit = (e) => { e.preventDefault(); const q = $("#chercher").value.trim(); if (q) location.hash = "recherche/" + encodeURIComponent(q); };
  }

  function ecranVehicule(vid) {
    const v = etat.vehicules.get(vid);
    if (!v || v.supprime) { location.hash = ""; return; }
    entete(v.nom, "#");
    const c = chiffres(v), ev = evenementsDe(vid), docs = documentsDe(vid);
    const al = alertes().filter((a) => a.v.id === vid);
    const ident = [["Modèle", [v.marque, v.modele, v.annee].filter(Boolean).join(" ")], ["Immatriculation", v.immatriculation],
      ["Châssis", v.vin], ["Moteur", v.numero_moteur ? `${v.numero_moteur} ${v.moteur_origine ? "(d'origine)" : "(non d'origine)"}` : ""],
      ["Carte grise", v.carte_grise_collection ? "Collection" : "Normale"], ["Achetée le", fr(v.date_achat)],
      ["Km à l'achat", km(v.km_achat)], ["Prix d'achat", euros(v.prix_achat)], ["Prochain CT", fr(v.ct_prochain)],
      ["Assurance", [v.assureur, fr(v.assurance_echeance), euros(v.valeur_agreee)].filter(Boolean).join(" · ")]]
      .filter(([, x]) => x);
    vue.innerHTML = `
      <div class="chiffres"><div><b>${km(c.km) || "—"}</b><span>compteur</span></div>
      <div><b>${euros(c.depenses) || "0 €"}</b><span>travaux</span></div>
      <div><b>${euros(c.total) || "0 €"}</b><span>coût total</span></div></div>
      ${al.map((a) => `<div class="alerte ${a.n}">${esc(a.t)}</div>`).join("")}
      <div class="actions"><a class="btn" href="#v/${vid}/intervention">+ Intervention</a>
      <a class="btn second" href="#v/${vid}/document">+ Document</a></div>
      <div class="colonnes"><section><h2>Chronologie</h2>
      ${ev.length ? `<ul class="frise">${ev.map((e) => {
        const dj = docs.filter((d) => d.evenement_id === e.id);
        return `<li><span class="date">${fr(e.date)}</span><span class="tag">${esc(TYPES[e.type] || e.type)}</span>
        <div><b>${esc(e.titre)}</b></div>${e.description ? `<div>${esc(e.description)}</div>` : ""}
        <div class="meta">${[km(e.km), esc(e.garage), euros(e.cout)].filter(Boolean).join(" · ")}
        ${dj.map((d) => ` · <a href="#doc/${d.id}">${esc(d.titre)}</a>`).join("")}
        · <a href="#" data-sup-evt="${e.id}" style="color:var(--urgent)">supprimer</a></div></li>`; }).join("")}</ul>`
        : `<p class="vide">Aucune intervention enregistrée.</p>`}</section>
      <section><h2>Documents (${docs.length})</h2>
      ${docs.map((d) => `<a class="doc" href="#doc/${d.id}"><span>${esc(d.titre)}<br><span class="meta">${esc(CATS[d.categorie] || "")} ${fr(d.date)}</span></span><span class="meta">›</span></a>`).join("")
        || `<p class="vide">Aucun document.</p>`}
      <h2>Identité</h2><table>${ident.map(([k, x]) => `<tr><th>${k}</th><td>${esc(x)}</td></tr>`).join("")}</table>
      ${v.notes ? `<p>${esc(v.notes)}</p>` : ""}
      <div class="actions"><a class="btn second plein" href="#v/${vid}/dossier">Dossier d'historique (PDF)</a>
      <a class="btn second plein" href="#v/${vid}/modifier">Modifier la fiche</a></div></section></div>`;
    vue.querySelectorAll("[data-sup-evt]").forEach((a) => a.onclick = async (e) => {
      e.preventDefault();
      if (confirm("Supprimer cette intervention ?")) { await supprimer("evenements", a.dataset.supEvt); rendre(); }
    });
  }

  const CHAMPS_V = [["nom", "Nom / surnom *", "text"], ["marque", "Marque", "text"], ["modele", "Modèle", "text"],
    ["annee", "Année", "number"], ["immatriculation", "Immatriculation", "text"], ["vin", "N° de châssis", "text"],
    ["numero_moteur", "N° moteur", "text"], ["date_achat", "Date d'achat", "date"], ["km_achat", "Km à l'achat", "number"],
    ["prix_achat", "Prix d'achat (€)", "number"], ["ct_prochain", "Prochain contrôle technique", "date"],
    ["assureur", "Assureur", "text"], ["assurance_echeance", "Échéance assurance", "date"], ["valeur_agreee", "Valeur agréée (€)", "number"]];

  function ecranFormVehicule(vid) {
    const v = vid ? etat.vehicules.get(vid) : { moteur_origine: 1, carte_grise_collection: 0 };
    if (!v) { location.hash = ""; return; }
    entete(vid ? "Modifier" : "Nouveau véhicule", vid ? `#v/${vid}` : "#");
    vue.innerHTML = `<form id="f">
      ${CHAMPS_V.map(([k, l, t]) => `<label>${l}<input name="${k}" type="${t}" ${t === "number" ? 'inputmode="decimal"' : ""}
        value="${esc(v[k])}" ${k === "nom" ? "required" : ""}></label>`).join("")}
      <label class="case"><input type="checkbox" name="moteur_origine" ${v.moteur_origine ? "checked" : ""}> Moteur d'origine</label>
      <label class="case"><input type="checkbox" name="carte_grise_collection" ${v.carte_grise_collection ? "checked" : ""}> Carte grise collection</label>
      <label>Notes<textarea name="notes">${esc(v.notes)}</textarea></label>
      <button class="btn plein">Enregistrer</button>
      ${vid ? `<button type="button" class="btn danger plein" id="sup">Supprimer ce véhicule</button>` : ""}</form>`;
    $("#f").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target), o = { ...v, id: vid || nouvelId() };
      for (const [k, , t] of CHAMPS_V) { const x = fd.get(k).trim(); o[k] = t === "number" ? nombre(x) : (x || null); }
      o.moteur_origine = fd.get("moteur_origine") ? 1 : 0;
      o.carte_grise_collection = fd.get("carte_grise_collection") ? 1 : 0;
      o.notes = fd.get("notes").trim() || null;
      await sauver("vehicules", o);
      location.hash = "v/" + o.id;
    };
    if (vid) $("#sup").onclick = async () => {
      if (confirm(`Supprimer « ${v.nom} », son historique et ses documents ?`)) {
        await supprimer("vehicules", vid); location.hash = "";
      }
    };
  }

  // Les photos de l'iPhone sont réduites (2000 px, JPEG) : lisibles et légères.
  async function compresser(fichier) {
    if (!fichier.type.startsWith("image/") || fichier.type === "image/gif") return fichier;
    try {
      const img = await createImageBitmap(fichier);
      const k = Math.min(1, 2000 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const b = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.85));
      return b && b.size < fichier.size ? b : fichier;
    } catch { return fichier; }
  }
  async function ajouterFichier(vid, fichier, meta) {
    const blob = await compresser(fichier);
    const nomOrig = blob === fichier ? fichier.name : fichier.name.replace(/\.\w+$/, "") + ".jpg";
    const d = { id: nouvelId(), vehicule_id: vid, evenement_id: meta.evenement_id || null,
      categorie: meta.categorie || "facture", titre: meta.titre || nomOrig, date: meta.date || null,
      nom_origine: nomOrig, type_mime: blob.type || fichier.type || null, taille: blob.size };
    await ecrire("fichiers", { blob }, d.id);
    await sauver("documents", d);
  }

  function ecranIntervention(vid) {
    const v = etat.vehicules.get(vid);
    if (!v) { location.hash = ""; return; }
    entete("Intervention", `#v/${vid}`);
    vue.innerHTML = `<form id="f">
      <div class="deux"><label>Date *<input type="date" name="date" value="${aujourdhui()}" required></label>
      <label>Type<select name="type">${Object.entries(TYPES).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label></div>
      <label>Titre * (ex. : Vidange + filtre à huile)<input name="titre" required></label>
      <label>Détail, pièces utilisées<textarea name="description"></textarea></label>
      <div class="deux"><label>Kilométrage<input name="km" type="number" inputmode="numeric" value=""></label>
      <label>Coût (€)<input name="cout" type="number" step="0.01" inputmode="decimal"></label></div>
      <label>Garage / intervenant<input name="garage"></label>
      <label>Facture ou photo<input type="file" name="fichier" accept="image/*,application/pdf"></label>
      <button class="btn plein">Enregistrer</button></form>`;
    $("#f").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target), bouton = e.target.querySelector("button");
      bouton.disabled = true; bouton.textContent = "Enregistrement…";
      const evt = { id: nouvelId(), vehicule_id: vid, date: fd.get("date"), type: fd.get("type"),
        titre: fd.get("titre").trim(), description: fd.get("description").trim() || null,
        km: nombre(fd.get("km")), cout: nombre(fd.get("cout")), garage: fd.get("garage").trim() || null };
      await sauver("evenements", evt);
      const f = fd.get("fichier");
      if (f && f.size) await ajouterFichier(vid, f, { evenement_id: evt.id, titre: "Facture — " + evt.titre, date: evt.date });
      location.hash = "v/" + vid;
    };
  }

  function ecranDocument(vid) {
    const v = etat.vehicules.get(vid);
    if (!v) { location.hash = ""; return; }
    entete("Document", `#v/${vid}`);
    const ev = evenementsDe(vid);
    vue.innerHTML = `<form id="f">
      <label>Fichier ou photo *<input type="file" name="fichier" accept="image/*,application/pdf" required></label>
      <label>Catégorie<select name="categorie">${Object.entries(CATS).map(([k, l]) => `<option value="${k}" ${k === "doc_technique" ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label>Titre<input name="titre" placeholder="ex. : Revue technique RTA"></label>
      <label>Date<input type="date" name="date"></label>
      <label>Lier à l'intervention<select name="evenement_id"><option value="">—</option>
        ${ev.map((e) => `<option value="${e.id}">${fr(e.date)} ${esc(e.titre)}</option>`).join("")}</select></label>
      <button class="btn plein">Enregistrer</button></form>`;
    $("#f").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target), bouton = e.target.querySelector("button");
      bouton.disabled = true; bouton.textContent = "Enregistrement…";
      await ajouterFichier(vid, fd.get("fichier"), { categorie: fd.get("categorie"), titre: fd.get("titre").trim(),
        date: fd.get("date"), evenement_id: fd.get("evenement_id") });
      location.hash = "v/" + vid;
    };
  }

  let urlApercu = null;
  async function ecranApercu(did) {
    const d = etat.documents.get(did);
    if (!d || d.supprime) { location.hash = ""; return; }
    entete(d.titre, `#v/${d.vehicule_id}`);
    const f = await lire("fichiers", did);
    if (urlApercu) URL.revokeObjectURL(urlApercu);
    urlApercu = f ? URL.createObjectURL(f.blob) : null;
    const image = (d.type_mime || f?.blob.type || "").startsWith("image/");
    vue.innerHTML = `<p class="meta">${esc(CATS[d.categorie] || "")} ${fr(d.date)} ${d.taille ? "· " + Math.ceil(d.taille / 1024) + " Ko" : ""}</p>
      <div class="apercu">${!f ? `<p class="vide">Fichier absent de ce téléphone (restaurez une sauvegarde qui le contient).</p>`
        : image ? `<img src="${urlApercu}" alt="${esc(d.titre)}">` : `<iframe src="${urlApercu}" title="${esc(d.titre)}"></iframe>`}</div>
      <div class="actions">${f ? `<a class="btn second" href="${urlApercu}" target="_blank" rel="noopener">Ouvrir en plein écran</a>` : ""}
      <button class="btn danger" id="sup">Supprimer</button></div>`;
    $("#sup").onclick = async () => {
      if (confirm("Supprimer ce document ?")) { await supprimer("documents", did); location.hash = "v/" + d.vehicule_id; }
    };
  }

  function ecranRecherche(q) {
    entete(`« ${q} »`, "#");
    const t = q.toLocaleLowerCase("fr");
    const dans = (...x) => x.some((s) => s && String(s).toLocaleLowerCase("fr").includes(t));
    const ev = actifs("evenements").filter((e) => dans(e.titre, e.description, e.garage)).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    const docs = actifs("documents").filter((d) => dans(d.titre, d.nom_origine));
    const nomV = (id) => esc(etat.vehicules.get(id)?.nom || "");
    vue.innerHTML = `<h2>Interventions (${ev.length})</h2>
      ${ev.map((e) => `<a class="carte" href="#v/${e.vehicule_id}"><span class="date">${fr(e.date)}</span> · ${nomV(e.vehicule_id)}
        <div><b>${esc(e.titre)}</b></div><div class="meta">${[km(e.km), esc(e.garage), euros(e.cout)].filter(Boolean).join(" · ")}</div></a>`).join("") || `<p class="vide">Aucune.</p>`}
      <h2>Documents (${docs.length})</h2>
      ${docs.map((d) => `<a class="doc" href="#doc/${d.id}"><span>${esc(d.titre)}<br><span class="meta">${nomV(d.vehicule_id)} ${fr(d.date)}</span></span><span>›</span></a>`).join("") || `<p class="vide">Aucun.</p>`}`;
  }

  function ecranSauvegarde() {
    entete("Sauvegarde", "#");
    const nV = actifs("vehicules").length, nE = actifs("evenements").length, nD = actifs("documents").length;
    vue.innerHTML = `<div class="bandeau">Toutes vos données sont <b>uniquement dans ce téléphone</b>.
      Si l'appli est supprimée de l'écran d'accueil ou le téléphone perdu, elles disparaissent :
      faites une sauvegarde régulièrement.</div>
      <p>${nV} véhicule${nV > 1 ? "s" : ""}, ${nE} intervention${nE > 1 ? "s" : ""}, ${nD} document${nD > 1 ? "s" : ""}.<br>
      <span class="meta">${derniereSauvegarde ? "Dernière sauvegarde : " + new Date(derniereSauvegarde).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" }) : "Aucune sauvegarde pour l'instant."}</span></p>
      <h2>Créer une sauvegarde</h2>
      <p class="meta">Un seul fichier avec tout : fiches, historique, factures et photos. Dans le menu qui s'ouvre,
      choisissez <b>Enregistrer dans Fichiers → Sur mon iPhone</b> (reste dans le téléphone),
      ou AirDrop vers un ordinateur, ou une clé USB branchée à l'iPhone.</p>
      <button class="btn plein" id="exp">Créer une sauvegarde</button>
      <h2>Restaurer</h2>
      <p class="meta">Choisissez un fichier de sauvegarde. Il est fusionné avec ce qui existe déjà : rien n'est effacé,
      la version la plus récente de chaque fiche est gardée.</p>
      <label class="btn second plein" style="position:relative">Choisir un fichier de sauvegarde
        <input type="file" id="imp" accept=".json,application/json" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <p id="msg" class="meta" aria-live="polite"></p>`;
    $("#exp").onclick = (e) => exporter(e.currentTarget);
    $("#imp").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      $("#msg").textContent = "Restauration…";
      try { const n = await importer(f); $("#msg").textContent = `Restauration terminée : ${n} élément${n > 1 ? "s" : ""} ajouté${n > 1 ? "s" : ""} ou mis à jour.`; afficherStatut(); }
      catch (err) { $("#msg").textContent = "Échec : " + err.message; }
    };
  }

  function ecranDossier(vid) {
    const v = etat.vehicules.get(vid);
    if (!v || v.supprime) { location.hash = ""; return; }
    entete("Dossier", `#v/${vid}`);
    const ev = evenementsDe(vid).slice().reverse(), docs = documentsDe(vid), c = chiffres(v);
    vue.innerHTML = `<div class="actions noprint"><button class="btn plein" id="imprimer">Imprimer ou enregistrer en PDF</button></div>
      <h2 style="margin-top:0">Dossier d'historique — ${esc([v.marque, v.modele, v.annee].filter(Boolean).join(" "))}</h2>
      <p class="meta">Châssis ${esc(v.vin) || "—"} · Moteur ${esc(v.numero_moteur) || "—"}${v.moteur_origine ? " (d'origine)" : ""}
      · Immat. ${esc(v.immatriculation) || "—"} · édité le ${fr(aujourdhui())}</p>
      <table><tr><th style="width:auto">Date</th><th style="width:auto">Intervention</th><th style="width:auto">Coût</th></tr>
      ${ev.map((e) => `<tr><td>${fr(e.date)}<br><span class="meta">${km(e.km)}</span></td><td><b>${esc(e.titre)}</b>
        <br><span class="meta">${esc([e.description, e.garage].filter(Boolean).join(" — "))}</span></td><td style="white-space:nowrap">${euros(e.cout)}</td></tr>`).join("")}</table>
      <p><b>Total des travaux : ${euros(c.depenses) || "0 €"}</b></p>
      <h2>Justificatifs (${docs.length})</h2>
      <table>${docs.map((d) => `<tr><td>${fr(d.date)}</td><td>${esc(CATS[d.categorie] || "")}</td><td>${esc(d.titre)}</td></tr>`).join("")}</table>`;
    $("#imprimer").onclick = () => window.print();
  }

  // ---------- Factures : import depuis le raccourci « Factures Garage » ----------
  // Le raccourci lit chaque photo ou PDF sur l'iPhone (Texte en direct + Apple Intelligence
  // sur l'appareil) et enregistre un fichier « factures-garage.json ». L'appli le lit ici,
  // remplit les champs, devine la voiture, et attend votre validation.
  let nbAValider = 0;
  async function compterAValider() { nbAValider = (await req(magasin("aimporter").getAll())).length; }

  const MOIS = { janvier: 1, fevrier: 2, février: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7,
    aout: 8, août: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12, décembre: 12 };
  const iso = (a, m, j) => {
    a = Number(a); m = Number(m); j = Number(j);
    if (a < 100) a += a > 50 ? 1900 : 2000;
    if (!(a > 1950 && a < 2100 && m >= 1 && m <= 12 && j >= 1 && j <= 31)) return "";
    return `${a}-${String(m).padStart(2, "0")}-${String(j).padStart(2, "0")}`;
  };
  function lireDate(s) {
    if (!s) return "";
    s = String(s).trim().toLowerCase();
    let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return iso(m[1], m[2], m[3]);
    m = s.match(/\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{2,4})\b/); if (m) return iso(m[3], m[2], m[1]);
    m = s.match(/\b(\d{1,2})(?:er)?\s+([a-zéû]+)\s+(\d{4})\b/); if (m && MOIS[m[2]]) return iso(m[3], MOIS[m[2]], m[1]);
    return "";
  }
  function lireNombre(s) {
    if (s == null || s === "") return null;
    if (typeof s === "number") return s;
    const t = String(s).replace(/[^\d,.\-]/g, "");
    if (!t) return null;
    // « 1 234,56 » / « 1.234,56 » / « 1234.56 »
    const n = /,\d{1,2}$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
    const v = parseFloat(n);
    return Number.isFinite(v) ? v : null;
  }
  const normImmat = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const TYPES_IA = { entretien: "entretien", reparation: "reparation", réparation: "reparation", restauration: "restauration",
    controle_technique: "controle_technique", "contrôle technique": "controle_technique", "controle technique": "controle_technique",
    achat: "achat", expertise: "expertise", pieces: "reparation", pièces: "reparation", autre: "autre" };

  // Lecture « à l'ancienne » du texte, si l'IA n'a rien donné
  function analyserTexte(texte) {
    const t = String(texte || "");
    const lignes = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const r = {};
    r.date = lireDate(lignes.find((l) => /date|factur/i.test(l) && lireDate(l))) || lireDate(t);
    // Montant : la plus grande valeur sur une ligne « total / TTC / net à payer »
    const montants = [];
    for (const l of lignes) if (/total|ttc|net\s*à\s*payer|montant\s*d[uû]|à\s*payer/i.test(l)) {
      for (const m of l.matchAll(/(\d{1,3}(?:[ . ]\d{3})*(?:[,.]\d{2})|\d+[,.]\d{2})/g)) {
        const v = lireNombre(m[1]); if (v != null && v < 200000) montants.push(v);
      }
    }
    r.montant = montants.length ? Math.max(...montants) : null;
    const k = t.match(/(\d{1,3}(?:[ . ]?\d{3})+|\d{4,6})\s*km\b/i) || t.match(/kilom[ée]trage\D{0,12}(\d[\d . ]{2,8})/i);
    r.km = k ? lireNombre(k[1].replace(/[ . ]/g, "")) : null;
    const im = t.toUpperCase().match(/\b([A-Z]{2})[\s-]?(\d{3})[\s-]?([A-Z]{2})\b/) || t.toUpperCase().match(/\b(\d{1,4})\s?([A-Z]{1,3})\s?(\d{2}|2A|2B)\b/);
    r.immatriculation = im ? im.slice(1).join("-") : "";
    r.garage = (lignes.find((l) => /[a-z]{3}/i.test(l) && !/factur|devis|date|page|tél|tel\b|siret|n°/i.test(l)) || "").slice(0, 60);
    const article = lignes.find((l) => /[a-zé]{3}.*\d+[,.]\d{2}/i.test(l) && !/total|ttc|tva|net|payer|montant|sous-total|remise/i.test(l));
    r.titre = /contr[ôo]le\s+technique/i.test(t) ? "Contrôle technique" : /vidange/i.test(t) ? "Vidange"
      : article ? article.replace(/\s*\d[\d\s.]*[,.]\d{2}\s*€?\s*$/, "").trim().slice(0, 60) : "";
    r.type = /contr[ôo]le\s+technique/i.test(t) ? "controle_technique" : /vidange|r[ée]vision|entretien/i.test(t) ? "entretien" : "reparation";
    return r;
  }

  // Résultat d'Apple Intelligence (texte contenant un objet JSON), toléré même s'il est approximatif
  function analyserIA(sortie) {
    if (!sortie) return null;
    if (typeof sortie === "object") return sortie;
    const s = String(sortie), a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  }

  function devinerVoiture(champs, texte) {
    const vs = actifs("vehicules");
    const im = normImmat(champs.immatriculation);
    if (im) { const v = vs.find((x) => x.immatriculation && normImmat(x.immatriculation) === im); if (v) return v.id; }
    const T = (String(texte || "") + " " + (champs.vehicule || "")).toUpperCase();
    const imTexte = T.replace(/[^A-Z0-9]/g, "");
    for (const v of vs) if (v.immatriculation && normImmat(v.immatriculation).length >= 6 && imTexte.includes(normImmat(v.immatriculation))) return v.id;
    let meilleur = null, score = 0;
    for (const v of vs) {
      let s = 0;
      for (const mot of [v.modele, v.marque, v.nom].join(" ").toUpperCase().split(/[^A-Z0-9]+/)) {
        if (mot.length >= 2 && !["LA", "LE", "LES"].includes(mot) && new RegExp(`\\b${mot}\\b`).test(T)) s += /\d/.test(mot) ? 3 : 1;
      }
      if (s > score) { score = s; meilleur = v.id; }
    }
    if (meilleur && score >= 2) return meilleur;
    return vs.length === 1 ? vs[0].id : "";
  }

  function preparer(element) {
    const ia = analyserIA(element.extraction) || {};
    const bas = analyserTexte(element.texte);
    const c = {
      date: lireDate(ia.date) || bas.date || aujourdhui(),
      garage: (ia.garage || ia.fournisseur || bas.garage || "").toString().slice(0, 80),
      cout: lireNombre(ia.montant_ttc ?? ia.montant ?? ia.total) ?? bas.montant,
      km: lireNombre(ia.kilometrage ?? ia.km) ?? bas.km,
      immatriculation: ia.immatriculation || bas.immatriculation || "",
      vehicule: ia.vehicule || "",
      type: TYPES_IA[String(ia.type || "").toLowerCase()] || bas.type,
      titre: (ia.titre || ia.resume || bas.titre || "").toString().slice(0, 100),
      description: Array.isArray(ia.pieces) ? ia.pieces.join(", ") : (ia.pieces || ia.travaux || "").toString(),
      lu_par_ia: !!element.extraction && !!analyserIA(element.extraction),
    };
    if (!c.titre) c.titre = c.description ? c.description.split(/[,;\n]/)[0].slice(0, 60) : "Facture";
    c.vehicule_id = devinerVoiture(c, element.texte);
    return c;
  }

  async function importerFichierRaccourci(fichier) {
    const brut = JSON.parse(await fichier.text());
    const liste = Array.isArray(brut) ? brut : brut.factures || [brut];
    let n = 0;
    for (const el of liste) {
      if (!el || (!el.data && !el.texte)) continue;
      const type = el.type || (String(el.nom || "").toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
      const blob = el.data ? deBase64(String(el.data).replace(/\s/g, ""), type) : null;
      await ecrire("aimporter", { id: nouvelId(), nom: el.nom || "facture", blob, texte: el.texte || "", champs: preparer(el), recu: Date.now() });
      n++;
    }
    await compterAValider();
    return n;
  }
  // Photo ou PDF choisi directement dans l'appli (sans raccourci : champs à remplir à la main)
  async function importerFichierDirect(f) {
    const blob = await compresser(f);
    await ecrire("aimporter", { id: nouvelId(), nom: f.name, blob, texte: "", champs: preparer({ texte: "" }), recu: Date.now() });
  }

  function ecranImporter() {
    entete("Importer des factures", "#");
    vue.innerHTML = `<div class="bandeau"><b>Avec le raccourci « Factures Garage »</b> (recommandé) : lancez-le depuis l'app Raccourcis
      pour vos photos, ou depuis <b>Partager</b> sur une pièce jointe de mail. Il lit les factures dans l'iPhone et enregistre
      le fichier <b>factures-garage.json</b>. Choisissez ce fichier ci-dessous.</div>
      <label class="btn plein" style="position:relative">Choisir le fichier du raccourci
        <input type="file" id="fJson" accept=".json,application/json,text/plain" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <h2>Sans raccourci</h2>
      <p class="meta">Choisissez des photos ou des PDF : ils seront joints, mais vous remplirez les champs vous-même.</p>
      <label class="btn second plein" style="position:relative">Choisir des photos ou PDF
        <input type="file" id="fDirect" multiple accept="image/*,application/pdf" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <p id="msg" class="meta" aria-live="polite"></p>
      ${nbAValider ? `<div class="actions"><a class="btn plein" href="#valider">Valider les ${nbAValider} facture${nbAValider > 1 ? "s" : ""} en attente</a></div>` : ""}`;
    $("#fJson").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      $("#msg").textContent = "Lecture du fichier…";
      try { const n = await importerFichierRaccourci(f); $("#msg").textContent = `${n} facture${n > 1 ? "s" : ""} prête${n > 1 ? "s" : ""} à valider.`; if (n) location.hash = "valider"; }
      catch (err) { $("#msg").textContent = "Ce fichier n'a pas pu être lu : " + err.message; }
    };
    $("#fDirect").onchange = async (e) => {
      const fs = [...e.target.files]; if (!fs.length) return;
      $("#msg").textContent = "Préparation…";
      for (const f of fs) await importerFichierDirect(f);
      await compterAValider(); location.hash = "valider";
    };
  }

  const urlsValider = [];
  async function ecranValider() {
    entete("Factures à valider", "#");
    urlsValider.splice(0).forEach((u) => URL.revokeObjectURL(u));
    const liste = (await req(magasin("aimporter").getAll())).sort((a, b) => a.recu - b.recu);
    if (location.hash !== "#valider") return;
    if (!liste.length) {
      vue.innerHTML = `<p class="vide">Aucune facture en attente.</p><div class="actions"><a class="btn plein" href="#importer">Importer des factures</a></div>`;
      return;
    }
    const vs = actifs("vehicules");
    const opts = (choisi) => `<option value="">— Choisir la voiture —</option>` + vs.map((v) => `<option value="${v.id}" ${v.id === choisi ? "selected" : ""}>${esc(v.nom)}</option>`).join("");
    vue.innerHTML = `<p class="meta">${liste.length} facture${liste.length > 1 ? "s" : ""} en attente. Vérifiez puis validez : elles rejoignent la chronologie de la voiture, avec la facture jointe.</p>
      <div class="grille-factures">${liste.map((x) => {
        const c = x.champs, url = x.blob ? URL.createObjectURL(x.blob) : "";
        if (url) urlsValider.push(url);
        const image = x.blob && x.blob.type.startsWith("image/");
        return `<form class="carte facture" data-id="${x.id}">
          <div class="apercu-facture">${image ? `<img src="${url}" alt="Facture ${esc(x.nom)}">` : `<div class="pdf">${x.blob ? "PDF" : "—"}<br><span class="meta">${esc(x.nom)}</span></div>`}</div>
          <p class="meta">${c.lu_par_ia ? "✓ Lue par Apple Intelligence" : x.texte ? "Lue automatiquement (à vérifier)" : "À remplir"}</p>
          <label>Voiture<select name="vehicule_id" required>${opts(c.vehicule_id)}</select></label>
          <div class="deux"><label>Date<input type="date" name="date" value="${esc(c.date)}" required></label>
          <label>Type<select name="type">${Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${k === c.type ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
          <label>Titre<input name="titre" value="${esc(c.titre)}" required></label>
          <label>Pièces, travaux<textarea name="description">${esc(c.description)}</textarea></label>
          <div class="deux"><label>Montant TTC (€)<input name="cout" type="number" step="0.01" inputmode="decimal" value="${c.cout ?? ""}"></label>
          <label>Kilométrage<input name="km" type="number" inputmode="numeric" value="${c.km ?? ""}"></label></div>
          <label>Garage<input name="garage" value="${esc(c.garage)}"></label>
          ${x.texte ? `<details><summary class="meta">Texte lu sur la facture</summary><pre class="texte-lu">${esc(x.texte.slice(0, 3000))}</pre></details>` : ""}
          <div class="deux"><button class="btn">Valider</button><button type="button" class="btn danger" data-ignorer>Ignorer</button></div>
        </form>`; }).join("")}</div>`;
    vue.querySelectorAll("form.facture").forEach((f) => {
      f.onsubmit = async (e) => {
        e.preventDefault();
        const x = liste.find((y) => y.id === f.dataset.id), fd = new FormData(f);
        if (!fd.get("vehicule_id")) { alert("Choisissez la voiture concernée."); return; }
        f.querySelector("button").disabled = true;
        const vid = fd.get("vehicule_id");
        const evt = { id: nouvelId(), vehicule_id: vid, date: fd.get("date"), type: fd.get("type"), titre: fd.get("titre").trim(),
          description: fd.get("description").trim() || null, cout: nombre(fd.get("cout")), km: nombre(fd.get("km")), garage: fd.get("garage").trim() || null };
        await sauver("evenements", evt);
        if (x.blob) {
          const d = { id: nouvelId(), vehicule_id: vid, evenement_id: evt.id, categorie: evt.type === "controle_technique" ? "doc_technique" : "facture",
            titre: `Facture — ${evt.titre}`, date: evt.date, nom_origine: x.nom, type_mime: x.blob.type || null, taille: x.blob.size };
          await ecrire("fichiers", { blob: x.blob }, d.id);
          await sauver("documents", d);
        }
        if (evt.type === "controle_technique") {
          const v = etat.vehicules.get(vid), prochain = new Date(jour(evt.date)); prochain.setFullYear(prochain.getFullYear() + (v.carte_grise_collection ? 5 : 2));
          const p = `${prochain.getFullYear()}-${String(prochain.getMonth() + 1).padStart(2, "0")}-${String(prochain.getDate()).padStart(2, "0")}`;
          if (!v.ct_prochain || v.ct_prochain < p) await sauver("vehicules", { ...v, ct_prochain: p });
        }
        await effacer("aimporter", x.id); await compterAValider(); ecranValider();
      };
      f.querySelector("[data-ignorer]").onclick = async () => {
        if (!confirm("Ignorer cette facture ? Elle ne sera pas enregistrée.")) return;
        await effacer("aimporter", f.dataset.id); await compterAValider(); ecranValider();
      };
    });
  }

  // ---------- Rappels : envoi vers l'app Rappels via le raccourci « Rappels Garage » ----------
  const plusMois = (s, n) => { const d = jour(s); d.setMonth(d.getMonth() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const moinsJours = (s, n) => { const d = jour(s); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  function echeances() {
    const out = [], auj = aujourdhui();
    for (const v of actifs("vehicules")) {
      if (v.ct_prochain) out.push({ cle: `ct-${v.id}-${v.ct_prochain}`, titre: `${v.nom} : contrôle technique avant le ${fr(v.ct_prochain)}`, date: moinsJours(v.ct_prochain, 30) });
      if (v.assurance_echeance) out.push({ cle: `as-${v.id}-${v.assurance_echeance}`, titre: `${v.nom} : échéance d'assurance le ${fr(v.assurance_echeance)}`, date: moinsJours(v.assurance_echeance, 15) });
      const ev = evenementsDe(v.id);
      for (const r of REGLES) {
        const d = ev.find((e) => [e.titre, e.description].some((x) => x && x.toLocaleLowerCase("fr").includes(r.mot)));
        if (d && d.date) { const p = plusMois(d.date, r.mois); out.push({ cle: `${r.mot}-${v.id}-${p}`, titre: `${v.nom} : ${r.nom.toLowerCase()} à prévoir`, date: p }); }
      }
    }
    return out.map((e) => ({ ...e, date: e.date < auj ? auj : e.date })).sort((a, b) => a.date.localeCompare(b.date));
  }
  async function ecranRappels() {
    entete("Rappels", "#");
    const envoyes = new Set((await lire("meta", "rappelsEnvoyes")) || []);
    const tous = echeances(), nouveaux = tous.filter((e) => !envoyes.has(e.cle));
    vue.innerHTML = `<div class="bandeau">L'appli prépare les échéances, et le raccourci <b>« Rappels Garage »</b> les ajoute à l'app
      <b>Rappels</b> de l'iPhone, qui vous prévient même appli fermée.</div>
      <h2>À envoyer (${nouveaux.length})</h2>
      ${nouveaux.map((e) => `<div class="alerte bientot"><b>${fr(e.date)}</b> — ${esc(e.titre)}</div>`).join("") || `<p class="vide">Tous les rappels sont déjà dans l'app Rappels.</p>`}
      ${nouveaux.length ? `<div class="actions"><button class="btn plein" id="envoyer">Envoyer à l'app Rappels</button></div>
      <p class="meta">Dans le menu qui s'ouvre, choisissez <b>Rappels Garage</b>.</p>` : ""}
      <p id="msg" class="meta" aria-live="polite"></p>
      <details><summary class="meta">Déjà envoyés (${tous.length - nouveaux.length})</summary>
      ${tous.filter((e) => envoyes.has(e.cle)).map((e) => `<div class="meta">${fr(e.date)} — ${esc(e.titre)}</div>`).join("")}
      <button class="btn second" id="raz" style="margin-top:8px">Tout renvoyer la prochaine fois</button></details>`;
    if (nouveaux.length) $("#envoyer").onclick = async () => {
      const texte = JSON.stringify({ rappels: nouveaux.map((e) => ({ titre: e.titre, date: e.date + " 09:00" })) });
      try {
        if (navigator.share) await navigator.share({ text: texte });
        else { await navigator.clipboard.writeText(texte); $("#msg").textContent = "Copié : lancez le raccourci Rappels Garage."; }
        await ecrire("meta", [...envoyes, ...nouveaux.map((e) => e.cle)], "rappelsEnvoyes");
        ecranRappels();
      } catch (err) { if (err.name !== "AbortError") $("#msg").textContent = "Envoi impossible : " + err.message; }
    };
    $("#raz").onclick = async () => { await ecrire("meta", [], "rappelsEnvoyes"); ecranRappels(); };
  }

  function rendre() {
    const h = decodeURIComponent(location.hash.replace(/^#/, ""));
    let m;
    if (h === "nouveau") ecranFormVehicule(null);
    else if (h === "sauvegarde") ecranSauvegarde();
    else if (h === "importer") ecranImporter();
    else if (h === "valider") ecranValider();
    else if (h === "rappels") ecranRappels();
    else if ((m = h.match(/^v\/([\w-]+)\/dossier$/))) ecranDossier(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/modifier$/))) ecranFormVehicule(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/intervention$/))) ecranIntervention(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/document$/))) ecranDocument(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)$/))) ecranVehicule(m[1]);
    else if ((m = h.match(/^doc\/([\w-]+)$/))) ecranApercu(m[1]);
    else if ((m = h.match(/^recherche\/(.+)$/))) ecranRecherche(m[1]);
    else ecranAccueil();
  }

  // ---------- Démarrage ----------
  addEventListener("hashchange", () => { rendre(); scrollTo(0, 0); });
  charger().then(() => { rendre(); afficherStatut(); })
    .catch((err) => { vue.innerHTML = `<p class="alerte urgent">Stockage indisponible sur ce téléphone : ${esc(err.message)}</p>`; });

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
