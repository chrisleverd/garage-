// Garage — application iPhone hors ligne.
// Les données vivent uniquement dans le téléphone (IndexedDB). Rien ne passe par Internet
// (la page l'interdit au navigateur, voir Content-Security-Policy dans index.html).
// Chaque fiche porte un identifiant unique et une date de modification : la
// synchronisation avec le PC pourra être rebranchée plus tard sans migration.
"use strict";
{
  // Numéro de version affiché dans l'appli (à changer avec VERSION dans sw.js)
  const VERSION_APPLI = "5";
  const DATE_VERSION = "06/12/2026";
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
      ${nbAValider ? `<a class="bandeau lien-bandeau" href="#valider"><b>${nbAValider} document${nbAValider > 1 ? "s" : ""} à valider</b><span>›</span></a>` : ""}
      <div class="actions trois"><a class="btn" href="#importer">Importer des documents</a>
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
      <p class="meta">Vos données restent uniquement dans ce téléphone : l'appli n'a pas le droit d'envoyer quoi que ce soit sur Internet.</p>
      <p class="meta version">Garage · version ${VERSION_APPLI} du ${DATE_VERSION}</p>`;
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
      <p id="msg" class="meta" aria-live="polite"></p>
      <p class="meta version">Garage · version ${VERSION_APPLI} du ${DATE_VERSION}</p>`;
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
  const MARQUES = ["ALFA ROMEO", "ASTON MARTIN", "AUSTIN HEALEY", "AUSTIN", "AUDI", "AUTOBIANCHI", "BENTLEY", "BMW", "BUGATTI", "CADILLAC",
    "CHEVROLET", "CHRYSLER", "CITROEN", "CITROËN", "DATSUN", "DE TOMASO", "DELAGE", "DELAHAYE", "DODGE", "FACEL VEGA", "FERRARI", "FIAT",
    "FORD", "HONDA", "HOTCHKISS", "JAGUAR", "JEEP", "LAMBORGHINI", "LANCIA", "LAND ROVER", "LOTUS", "MASERATI", "MATRA", "MAZDA",
    "MERCEDES-BENZ", "MERCEDES BENZ", "MERCEDES", "MG", "MINI", "MORGAN", "MORRIS", "NISSAN", "OPEL", "PANHARD", "PEUGEOT", "PORSCHE",
    "RENAULT", "ROLLS-ROYCE", "ROLLS ROYCE", "ROVER", "SAAB", "SIMCA", "SUNBEAM", "TALBOT", "TOYOTA", "TRIUMPH", "VOLKSWAGEN", "VW",
    "VOLVO", "ALPINE"];
  const MARQUES_ECRITURE = { CITROEN: "Citroën", "CITROËN": "Citroën", "MERCEDES-BENZ": "Mercedes-Benz", "MERCEDES BENZ": "Mercedes-Benz",
    "ROLLS ROYCE": "Rolls-Royce", "ROLLS-ROYCE": "Rolls-Royce", "ALFA ROMEO": "Alfa Romeo", "DE TOMASO": "De Tomaso" };
  const joliMarque = (m) => {
    m = String(m || "").trim().toUpperCase();
    if (!m) return "";
    if (MARQUES_ECRITURE[m]) return MARQUES_ECRITURE[m];
    if (m.length <= 3) return m;
    return m.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (a, sep, c) => sep + c.toUpperCase());
  };
  const DATE_RE = "(\\d{1,2}\\s*[\\/.\\-]\\s*\\d{1,2}\\s*[\\/.\\-]\\s*\\d{2,4})";
  const apres = (t, etiquette, valeur = "([^\\n]{2,40})") => {
    const m = t.match(new RegExp(etiquette + "\\s*[:\\-]?\\s*" + valeur, "i"));
    return m ? m[1].trim() : "";
  };
  const propre = (s, max = 24) => String(s || "").toUpperCase().replace(/[^A-Z0-9\-\/ ]/g, "").replace(/\s{2,}/g, " ").trim().slice(0, max);

  function analyserTexte(texte) {
    const t = String(texte || "");
    const T = t.toUpperCase();
    const lignes = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const r = {};

    // Type de document
    r.type_document = /CERTIFICAT D.?IMMATRICULATION|CARTE GRISE|\bD\.\s?1\b.*\n?.*\bD\.\s?3\b/.test(T) ? "carte_grise"
      : /CONTR[ÔO]LE TECHNIQUE|PROC[ÈE]S[- ]VERBAL/.test(T) ? "controle_technique"
      : /ATTESTATION D.?ASSURANCE|CARTE VERTE|CERTIFICAT D.?ASSURANCE|M[ÉE]MO V[ÉE]HICULE ASSUR/.test(T) ? "assurance"
      : "facture";

    // Numéro de châssis : VIN moderne (17 caractères) ou numéro de série ancien après son étiquette
    const vin17 = T.replace(/[ \u202f]/g, " ").match(/\b([A-HJ-NPR-Z0-9]{17})\b/);
    const vinEtiq = apres(t, "(?:\\bE\\.|\\bE\\s(?=[A-Z0-9]{5,})|n[°o]\\s*(?:de\\s*)?(?:s[ée]rie|ch[âa]ssis|d'identification)|num[ée]ro\\s+(?:de\\s+)?(?:s[ée]rie|ch[âa]ssis|d'identification)|ch[âa]ssis|\\bVIN)", "([A-Z0-9][A-Z0-9\\-\\/ ]{3,22})");
    r.vin = vin17 ? vin17[1] : propre(vinEtiq.split(/\s{2,}|\s(?=[A-Z][a-z])/)[0], 22);
    r.numero_moteur = propre(apres(t, "(?:n[°o]\\s*(?:de\\s*)?moteur|moteur\\s*n[°o]|num[ée]ro\\s+(?:de\\s+)?moteur|type\\s+moteur)", "([A-Z0-9][A-Z0-9\\-\\/ ]{2,20})"), 20);

    // Immatriculation
    const etiqA = apres(t, "\\bA\\.", "([A-Z0-9][A-Z0-9 \\-]{4,12})");
    const im = (etiqA + " " + T).match(/\b([A-Z]{2})[\s-]?(\d{3})[\s-]?([A-Z]{2})\b/) || T.match(/\b(\d{1,4})\s?([A-Z]{1,3})\s?(\d{2}|2A|2B)\b/);
    r.immatriculation = im ? im.slice(1).join("-") : "";

    // Marque, modèle (carte grise : D.1, D.3 ; sinon nom de marque connu dans le texte)
    let marque = propre(apres(t, "\\bD\\.\\s?1\\.?", "([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ \\-]{1,25})"), 25);
    if (!marque) marque = MARQUES.find((m) => new RegExp(`\\b${m}\\b`).test(T.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || new RegExp(`\\b${m}\\b`).test(T)) || "";
    r.marque = joliMarque(marque);
    let modele = apres(t, "\\bD\\.\\s?3\\.?", "([A-Za-z0-9À-ÿ][A-Za-z0-9À-ÿ \\-\\.]{0,30})")
      || apres(t, "\\bmod[èe]le\\b", "([A-Za-z0-9À-ÿ][A-Za-z0-9À-ÿ \\-\\.]{0,30})");
    if (!modele && marque) {
      const ligne = lignes.find((l) => l.toUpperCase().includes(marque));
      if (ligne) modele = (ligne.toUpperCase().split(marque)[1] || "").replace(/^[\s:\-]+/, "")
        .split(/\s{2,}|[,;]|\s\d+[,.]\d{2}|\s(?:IMMAT\w*|N°|KM|DU|LE|DE|EN)\b/)[0].split(/\s+/).slice(0, 3).join(" ");
    }
    modele = String(modele || "").replace(/\s{2,}.*$/, "");
    r.modele = String(modele || "").trim().slice(0, 30);

    // Première mise en circulation (B sur la carte grise) → année
    const b = apres(t, "(?:\\bB\\.|1(?:[èe]re|ère)\\s+(?:mise\\s+en\\s+circulation|immatriculation)|premi[èe]re\\s+(?:mise\\s+en\\s+circulation|immatriculation)|mise\\s+en\\s+circulation)", DATE_RE);
    r.date_premiere_immatriculation = lireDate(b);
    const an = r.date_premiere_immatriculation ? r.date_premiere_immatriculation.slice(0, 4) : (t.match(/(?:ann[ée]e|mod[èe]le)\s*[:\-]?\s*(19[0-9]{2}|20[0-2][0-9])/i) || [])[1];
    r.annee = an ? Number(an) : null;
    r.collection = r.type_document === "carte_grise" && /COLLECTION/.test(T);

    // Échéances
    r.prochain_ct = lireDate(apres(t, "(?:date\\s+limite[^\\n\\d]{0,40}|prochain\\s+contr[ôo]le[^\\n\\d]{0,40}|avant\\s+le)", DATE_RE));
    r.echeance_assurance = r.type_document === "assurance" ? lireDate(apres(t, "(?:\\bau\\b|jusqu'au|valable\\s+jusqu'au|fin\\s+de\\s+validit[ée])", DATE_RE)) : "";

    // Facture : date, montant, km, garage, titre
    r.date = lireDate(lignes.find((l) => /date|factur|le\s+\d/i.test(l) && lireDate(l))) || lireDate(t);
    const montants = [];
    for (const l of lignes) if (/total|ttc|net\s*à\s*payer|montant\s*d[uû]|à\s*payer/i.test(l)) {
      for (const m of l.matchAll(/(\d{1,3}(?:[ .\u202f]\d{3})*(?:[,.]\d{2})|\d+[,.]\d{2})/g)) {
        const v = lireNombre(m[1]); if (v != null && v < 500000) montants.push(v);
      }
    }
    r.montant = montants.length ? Math.max(...montants) : null;
    const k = t.match(/(\d{1,3}(?:[ .\u202f]?\d{3})+|\d{4,6})\s*km\b/i) || t.match(/kilom[ée]trage\D{0,15}(\d[\d .\u202f]{2,8})/i);
    r.km = k ? lireNombre(k[1].replace(/[ .\u202f]/g, "")) : null;
    r.garage = r.type_document === "carte_grise" ? "" : (lignes.find((l) => /[a-z]{3}/i.test(l) && !/factur|devis|date|page|tél|tel\b|siret|n°|certificat|r[ée]publique/i.test(l)) || "").slice(0, 60);
    const article = lignes.find((l) => /[a-zé]{3}.*\d+[,.]\d{2}/i.test(l) && !/total|ttc|tva|net|payer|montant|sous-total|remise/i.test(l));
    r.titre = r.type_document === "controle_technique" ? "Contrôle technique"
      : r.type_document === "carte_grise" ? "Carte grise" : r.type_document === "assurance" ? "Attestation d'assurance"
      : /vidange/i.test(t) ? "Vidange" : article ? article.replace(/\s*\d[\d\s.]*[,.]\d{2}\s*€?\s*$/, "").trim().slice(0, 60) : "";
    r.type = r.type_document === "controle_technique" ? "controle_technique" : /vidange|r[ée]vision|entretien/i.test(t) ? "entretien" : "reparation";
    if (r.type_document === "controle_technique") r.resultat_ct = /D[ÉE]FAVORABLE|CONTRE[- ]VISITE/.test(T) ? "défavorable" : /FAVORABLE/.test(T) ? "favorable" : "";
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
    const brut = String(texte || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    // 1. Numéro de châssis
    const vin = normImmat(champs.vin);
    for (const v of vs) {
      const fv = normImmat(v.vin);
      if (fv.length >= 5 && (fv === vin || brut.includes(fv))) return v.id;
    }
    // 2. Immatriculation
    const im = normImmat(champs.immatriculation);
    if (im) { const v = vs.find((x) => x.immatriculation && normImmat(x.immatriculation) === im); if (v) return v.id; }
    for (const v of vs) if (v.immatriculation && normImmat(v.immatriculation).length >= 6 && brut.includes(normImmat(v.immatriculation))) return v.id;
    // 3. Marque et modèle cités
    const T = (String(texte || "") + " " + [champs.vehicule, champs.marque, champs.modele].join(" ")).toUpperCase();
    let meilleur = null, score = 0;
    for (const v of vs) {
      let s = 0;
      for (const mot of [v.modele, v.marque, v.nom].join(" ").toUpperCase().split(/[^A-Z0-9]+/)) {
        if (mot.length >= 2 && !["LA", "LE", "LES"].includes(mot) && new RegExp(`\\b${mot}\\b`).test(T)) s += /\d/.test(mot) ? 3 : 1;
      }
      if (s > score) { score = s; meilleur = v.id; }
    }
    if (meilleur && score >= 2) return meilleur;
    if (champs.type_document === "carte_grise" && (vin || im)) return "__nouvelle";
    const identifiable = vin || im || champs.marque || champs.modele;
    return vs.length === 1 && !identifiable ? vs[0].id : "";
  }

  const TYPES_DOC = { facture: "Facture", controle_technique: "Contrôle technique", carte_grise: "Carte grise", assurance: "Assurance", autre: "Autre document" };
  function preparer(element) {
    const ia = analyserIA(element.extraction) || {};
    const bas = analyserTexte(element.texte);
    const choix = (...xs) => xs.find((x) => x !== undefined && x !== null && x !== "" && x !== "null");
    const td = String(ia.type_document || "").toLowerCase().replace(/\s+/g, "_");
    const c = {
      type_document: TYPES_DOC[td] ? td : bas.type_document,
      date: lireDate(ia.date) || bas.date || aujourdhui(),
      garage: String(choix(ia.garage, ia.fournisseur, bas.garage) || "").slice(0, 80),
      cout: lireNombre(choix(ia.montant_ttc, ia.montant, ia.total)) ?? bas.montant,
      km: lireNombre(choix(ia.kilometrage, ia.km)) ?? bas.km,
      immatriculation: String(choix(ia.immatriculation, bas.immatriculation) || ""),
      vin: propre(choix(ia.vin, ia.numero_chassis, ia.chassis, bas.vin), 22),
      numero_moteur: propre(choix(ia.numero_moteur, bas.numero_moteur), 20),
      marque: joliMarque(choix(ia.marque, bas.marque)),
      modele: String(choix(ia.modele, bas.modele) || ""),
      annee: Number(choix(ia.annee, bas.annee)) || null,
      date_premiere_immatriculation: lireDate(ia.date_premiere_immatriculation) || bas.date_premiere_immatriculation,
      prochain_ct: lireDate(ia.prochain_ct) || bas.prochain_ct,
      echeance_assurance: lireDate(ia.echeance_assurance) || bas.echeance_assurance,
      collection: ia.collection === true || bas.collection,
      vehicule: ia.vehicule || "",
      type: TYPES_IA[String(ia.type || "").toLowerCase()] || bas.type,
      titre: String(choix(ia.titre, ia.resume, bas.titre) || "").slice(0, 100),
      description: Array.isArray(ia.pieces) ? ia.pieces.join(", ") : String(choix(ia.pieces, ia.travaux) || ""),
      lu_par_ia: !!analyserIA(element.extraction),
    };
    if (!c.annee && c.date_premiere_immatriculation) c.annee = Number(c.date_premiere_immatriculation.slice(0, 4));
    if (c.type_document === "controle_technique") c.type = "controle_technique";
    if (!c.titre) c.titre = c.description ? c.description.split(/[,;\n]/)[0].slice(0, 60) : TYPES_DOC[c.type_document];
    c.vehicule_id = devinerVoiture(c, element.texte);
    return c;
  }

  // Empreinte d'un document d'après son texte : évite d'importer deux fois le même
  const empreinte = (texte, data) => {
    let t = String(texte || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (t.length < 40) t = data ? "img" + String(data).length + String(data).slice(0, 3000) : "";
    if (t.length < 40) return "";
    let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return h.toString(36) + t.length;
  };
  async function importerFichierRaccourci(fichier) {
    const brut = JSON.parse(await fichier.text());
    const liste = Array.isArray(brut) ? brut : brut.factures || [brut];
    const vus = new Set((await lire("meta", "documentsVus")) || []);
    let n = 0, doublons = 0;
    for (const el of liste) {
      if (!el || (!el.data && !el.texte)) continue;
      const e = empreinte(el.texte, el.data);
      if (e && vus.has(e)) { doublons++; continue; }
      if (e) vus.add(e);
      const type = el.type || (String(el.nom || "").toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg");
      const blob = el.data ? deBase64(String(el.data).replace(/\s/g, ""), type) : null;
      await ecrire("aimporter", { id: nouvelId(), nom: el.nom || "facture", blob, texte: el.texte || "", champs: preparer(el), recu: Date.now() });
      n++;
    }
    await ecrire("meta", [...vus], "documentsVus");
    await compterAValider();
    importerFichierRaccourci.doublons = doublons;
    return n;
  }
  // Photo ou PDF choisi directement dans l'appli (sans raccourci : champs à remplir à la main)
  async function importerFichierDirect(f) {
    const blob = await compresser(f);
    await ecrire("aimporter", { id: nouvelId(), nom: f.name, blob, texte: "", champs: preparer({ texte: "" }), recu: Date.now() });
  }

  function ecranImporter() {
    entete("Importer des documents", "#");
    vue.innerHTML = `<div class="bandeau"><b>Avec le raccourci « Factures Garage »</b> (recommandé) : lancez-le depuis l'app Raccourcis
      pour vos photos, ou depuis <b>Partager</b> sur une pièce jointe de mail. Factures, cartes grises, contrôles techniques,
      attestations d'assurance : il les lit dans l'iPhone et enregistre le fichier <b>factures-garage.json</b>. Choisissez ce fichier ci-dessous.
      Astuce : importez la <b>carte grise</b> d'une nouvelle voiture, sa fiche se remplit toute seule.</div>
      <label class="btn plein" style="position:relative">Choisir le fichier du raccourci
        <input type="file" id="fJson" accept=".json,application/json,text/plain" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <h2>Sans raccourci</h2>
      <p class="meta">Choisissez des photos ou des PDF : ils seront joints, mais vous remplirez les champs vous-même.</p>
      <label class="btn second plein" style="position:relative">Choisir des photos ou PDF
        <input type="file" id="fDirect" multiple accept="image/*,application/pdf" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <p id="msg" class="meta" aria-live="polite"></p>
      ${nbAValider ? `<div class="actions"><a class="btn plein" href="#valider">Valider les ${nbAValider} document${nbAValider > 1 ? "s" : ""} en attente</a></div>` : ""}`;
    $("#fJson").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      $("#msg").textContent = "Lecture du fichier…";
      try {
        const n = await importerFichierRaccourci(f), d = importerFichierRaccourci.doublons;
        $("#msg").textContent = `${n} document${n > 1 ? "s" : ""} prêt${n > 1 ? "s" : ""} à valider${d ? `, ${d} déjà connu${d > 1 ? "s" : ""} ignoré${d > 1 ? "s" : ""}` : ""}.`;
        if (n) location.hash = "valider";
      }
      catch (err) { $("#msg").textContent = "Ce fichier n'a pas pu être lu : " + err.message; }
    };
    $("#fDirect").onchange = async (e) => {
      const fs = [...e.target.files]; if (!fs.length) return;
      $("#msg").textContent = "Préparation…";
      for (const f of fs) await importerFichierDirect(f);
      await compterAValider(); location.hash = "valider";
    };
  }

  // Champs de la fiche que l'appli peut remplir à partir d'un document
  const CHAMPS_FICHE = [
    ["vin", "N° de châssis", "text"], ["numero_moteur", "N° moteur", "text"], ["immatriculation", "Immatriculation", "text"],
    ["marque", "Marque", "text"], ["modele", "Modèle", "text"], ["annee", "Année", "number"],
    ["ct_prochain", "Prochain contrôle technique", "date"], ["assurance_echeance", "Échéance assurance", "date"]];
  const valeursFiche = (c) => ({ vin: c.vin, numero_moteur: c.numero_moteur, immatriculation: c.immatriculation, marque: c.marque,
    modele: c.modele, annee: c.annee, ct_prochain: c.prochain_ct, assurance_echeance: c.echeance_assurance });

  function lignesFiche(c, vid) {
    const v = vid && vid !== "__nouvelle" ? etat.vehicules.get(vid) : null;
    const val = valeursFiche(c), out = [];
    for (const [k, l, t] of CHAMPS_FICHE) {
      const lu = val[k];
      if (lu === null || lu === undefined || lu === "") continue;
      const actuel = v ? v[k] : null;
      const pareil = actuel != null && actuel !== "" && normImmat(actuel) === normImmat(lu);
      if (pareil) { out.push(`<div class="meta">✓ ${l} : identique à la fiche</div>`); continue; }
      const diff = actuel != null && actuel !== "";
      out.push(`<div class="ligne-fiche"><label class="case"><input type="checkbox" name="maj_${k}" ${diff ? "" : "checked"}> ${l}</label>
        <input name="val_${k}" type="${t}" value="${esc(lu)}" aria-label="${l}">
        ${diff ? `<div class="avert">La fiche indique ${esc(t === "date" ? fr(actuel) : actuel)}${k === "vin" || k === "numero_moteur" ? " : numéro différent, à vérifier" : ""}</div>` : ""}</div>`);
    }
    if (c.collection && !(v && v.carte_grise_collection)) out.push(`<label class="case"><input type="checkbox" name="maj_collection" checked> Carte grise de collection</label>`);
    return out.join("") || `<p class="meta">Rien de nouveau pour la fiche.</p>`;
  }

  // Voitures trouvées dans les documents en attente, pas encore dans le garage
  const cleVoiture = (c) => normImmat(c.immatriculation) || normImmat(c.vin)
    || (c.marque || c.modele ? normImmat(`${c.marque || ""}${c.modele || ""}`) : "");
  function voituresTrouvees(liste) {
    const groupes = new Map();
    for (const x of liste) {
      const c = x.champs;
      if (c.vehicule_id && c.vehicule_id !== "__nouvelle") continue;
      const cle = cleVoiture(c);
      if (!cle || cle.length < 3) continue;
      if (!groupes.has(cle)) groupes.set(cle, []);
      groupes.get(cle).push(x);
    }
    // Regroupe ce qui partage un châssis ou une immatriculation sous des clés différentes
    const res = [];
    for (const docs of groupes.values()) {
      const cg = docs.find((d) => d.champs.type_document === "carte_grise") || docs[0];
      const pick = (k) => (docs.find((d) => d.champs.type_document === "carte_grise" && d.champs[k]) || docs.find((d) => d.champs[k]) || { champs: {} }).champs[k];
      const v = { marque: pick("marque"), modele: pick("modele"), annee: pick("annee"), immatriculation: pick("immatriculation"), vin: pick("vin"),
        numero_moteur: pick("numero_moteur"), collection: docs.some((d) => d.champs.collection), premiere: cg.champs.date_premiere_immatriculation, docs };
      const mm = (o) => normImmat(`${o.marque || ""}${o.modele || ""}`);
      const conflit = (r) => (v.vin && r.vin && normImmat(r.vin) !== normImmat(v.vin)) || (v.immatriculation && r.immatriculation && normImmat(r.immatriculation) !== normImmat(v.immatriculation));
      const autre = res.find((r) => (v.vin && normImmat(r.vin) === normImmat(v.vin)) || (v.immatriculation && normImmat(r.immatriculation) === normImmat(v.immatriculation))
        || (v.modele && mm(v).length > 3 && mm(r) === mm(v) && !conflit(r)));
      if (autre) { autre.docs.push(...docs); for (const k of ["marque", "modele", "annee", "immatriculation", "vin", "numero_moteur"]) autre[k] = autre[k] || v[k]; }
      else res.push(v);
    }
    return res.filter((v) => v.marque || v.modele || v.immatriculation || v.vin)
      .map((v) => ({ ...v, carteGrise: v.docs.some((d) => d.champs.type_document === "carte_grise") }))
      .sort((a, b) => (b.carteGrise - a.carteGrise) || (b.docs.length - a.docs.length));
  }
  async function creerVoitureTrouvee(v) {
    const nv = { id: nouvelId(), nom: [v.marque, v.modele].filter(Boolean).join(" ") || v.immatriculation || "Nouvelle voiture",
      marque: v.marque || null, modele: v.modele || null, annee: v.annee || null, immatriculation: v.immatriculation || null,
      vin: v.vin || null, numero_moteur: v.numero_moteur || null, moteur_origine: 1, carte_grise_collection: v.collection ? 1 : 0,
      notes: v.premiere ? `1re mise en circulation : ${fr(v.premiere)}` : null };
    await sauver("vehicules", nv);
    // Rattache à nouveau tous les documents en attente : ceux de cette voiture la trouvent maintenant
    for (const x of await req(magasin("aimporter").getAll())) {
      const id = devinerVoiture(x.champs, x.texte);
      if (id !== x.champs.vehicule_id && (!x.champs.vehicule_id || x.champs.vehicule_id === "__nouvelle")) {
        x.champs.vehicule_id = id; await ecrire("aimporter", x);
      }
    }
  }

  const urlsValider = [];
  async function ecranValider() {
    entete("Documents à valider", "#");
    urlsValider.splice(0).forEach((u) => URL.revokeObjectURL(u));
    const liste = (await req(magasin("aimporter").getAll())).sort((a, b) => a.recu - b.recu);
    if (location.hash !== "#valider") return;
    if (!liste.length) {
      vue.innerHTML = `<p class="vide">Aucun document en attente.</p><div class="actions"><a class="btn plein" href="#importer">Importer des documents</a></div>`;
      return;
    }
    const vs = actifs("vehicules");
    const opts = (choisi) => `<option value="">— Choisir la voiture —</option>` + vs.map((v) => `<option value="${v.id}" ${v.id === choisi ? "selected" : ""}>${esc(v.nom)}</option>`).join("")
      + `<option value="__nouvelle" ${choisi === "__nouvelle" ? "selected" : ""}>+ Nouvelle voiture (d'après ce document)</option>`;
    const trouvees = voituresTrouvees(liste);
    vue.innerHTML = `${trouvees.length ? `<h2>Véhicules trouvés dans vos documents (${trouvees.length})</h2>
      <p class="meta">Cochez uniquement <b>vos</b> voitures. Les plus documentées sont en haut.</p>
      <form id="fTrouvees"><div class="grille-voitures">${trouvees.map((v, i) => `<label class="carte choix-voiture">
        <input type="checkbox" name="v${i}" ${v.carteGrise && i < 8 ? "checked" : ""}>
        <span><b>${esc([v.marque, v.modele].filter(Boolean).join(" ") || "Véhicule")}</b>
        <span class="meta" style="display:block">${esc([v.annee, v.immatriculation, v.vin ? "châssis " + v.vin : ""].filter(Boolean).join(" · "))}</span>
        <span class="meta" style="display:block">${v.docs.length} document${v.docs.length > 1 ? "s" : ""}${v.carteGrise ? " · carte grise trouvée" : ""}${v.collection ? " · collection" : ""}</span></span>
      </label>`).join("")}</div>
      <label class="case"><input type="checkbox" name="ecarter" checked> Écarter les documents des véhicules non cochés</label>
      <div class="actions"><button class="btn plein" id="creerCochees">Créer les voitures cochées</button></div></form>
      <h2>Documents à valider</h2>` : ""}
      <p class="meta">${liste.length} document${liste.length > 1 ? "s" : ""} en attente. Vérifiez puis validez : les factures rejoignent la chronologie, et la fiche de la voiture est complétée avec ce que vous cochez.</p>
      <div class="grille-factures">${liste.map((x) => {
        const c = x.champs, url = x.blob ? URL.createObjectURL(x.blob) : "";
        if (url) urlsValider.push(url);
        const image = x.blob && x.blob.type.startsWith("image/");
        const avecEvt = !["carte_grise", "assurance", "autre"].includes(c.type_document);
        return `<form class="carte facture" data-id="${x.id}">
          <div class="apercu-facture">${image ? `<img src="${url}" alt="Document ${esc(x.nom)}">` : `<div class="pdf">${x.blob ? "PDF" : "—"}<br><span class="meta">${esc(x.nom)}</span></div>`}</div>
          <p class="meta">${c.lu_par_ia ? "✓ Lu par Apple Intelligence" : x.texte ? "Lu automatiquement (à vérifier)" : "À remplir"}${c.resultat_ct ? ` · CT ${c.resultat_ct}` : ""}</p>
          <div class="deux"><label>Document<select name="type_document">${Object.entries(TYPES_DOC).map(([k, l]) => `<option value="${k}" ${k === c.type_document ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <label>Voiture<select name="vehicule_id" required>${opts(c.vehicule_id)}</select></label></div>
          <fieldset class="bloc-evt" ${avecEvt ? "" : "hidden"}><legend class="meta">Intervention à ajouter à la chronologie</legend>
            <div class="deux"><label>Date<input type="date" name="date" value="${esc(c.date)}"></label>
            <label>Type<select name="type">${Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${k === c.type ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
            <label>Titre<input name="titre" value="${esc(c.titre)}"></label>
            <label>Pièces, travaux<textarea name="description">${esc(c.description)}</textarea></label>
            <div class="deux"><label>Montant TTC (€)<input name="cout" type="number" step="0.01" inputmode="decimal" value="${c.cout ?? ""}"></label>
            <label>Kilométrage<input name="km" type="number" inputmode="numeric" value="${c.km ?? ""}"></label></div>
            <label>Garage<input name="garage" value="${esc(c.garage)}"></label></fieldset>
          <fieldset><legend class="meta">Informations du véhicule trouvées</legend><div class="zone-fiche">${lignesFiche(c, c.vehicule_id)}</div></fieldset>
          ${x.texte ? `<details><summary class="meta">Texte lu sur le document</summary><pre class="texte-lu">${esc(x.texte.slice(0, 3000))}</pre></details>` : ""}
          <div class="deux"><button class="btn">Valider</button><button type="button" class="btn danger" data-ignorer>Ignorer</button></div>
        </form>`; }).join("")}</div>`;

    if (trouvees.length) $("#fTrouvees").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target), cochees = trouvees.filter((v, i) => fd.get("v" + i));
      const autres = trouvees.filter((v, i) => !fd.get("v" + i));
      if (!cochees.length && !confirm("Aucune voiture cochée. Continuer ?")) return;
      if (fd.get("ecarter") && autres.length && !confirm(`Écarter ${autres.reduce((n, v) => n + v.docs.length, 0)} document(s) de ${autres.length} véhicule(s) non coché(s) ?`)) return;
      $("#creerCochees").disabled = true;
      if (fd.get("ecarter")) for (const v of autres) for (const d of v.docs) await effacer("aimporter", d.id);
      for (const v of cochees) await creerVoitureTrouvee(v);
      await compterAValider(); ecranValider();
    };
    vue.querySelectorAll("form.facture").forEach((f) => {
      const x = liste.find((y) => y.id === f.dataset.id);
      f.querySelector("[name=vehicule_id]").onchange = (e) => { f.querySelector(".zone-fiche").innerHTML = lignesFiche(x.champs, e.target.value); };
      f.querySelector("[name=type_document]").onchange = (e) => { f.querySelector(".bloc-evt").hidden = ["carte_grise", "assurance", "autre"].includes(e.target.value); };
      f.onsubmit = async (e) => {
        e.preventDefault();
        const fd = new FormData(f), td = fd.get("type_document");
        let vid = fd.get("vehicule_id");
        if (!vid) { alert("Choisissez la voiture concernée."); return; }
        const avecEvt = !["carte_grise", "assurance", "autre"].includes(td);
        if (avecEvt && !fd.get("titre").trim()) { alert("Donnez un titre à l'intervention."); return; }
        f.querySelector("button").disabled = true;

        // 1. Fiche de la voiture : création ou complément avec les champs cochés
        const maj = {};
        for (const [k, , t] of CHAMPS_FICHE) if (fd.get("maj_" + k)) {
          const val = String(fd.get("val_" + k) || "").trim();
          if (val) maj[k] = t === "number" ? nombre(val) : val;
        }
        if (fd.get("maj_collection")) maj.carte_grise_collection = 1;
        if (vid === "__nouvelle") {
          const nv = { id: nouvelId(), nom: [maj.marque || x.champs.marque, maj.modele || x.champs.modele].filter(Boolean).join(" ") || "Nouvelle voiture",
            moteur_origine: 1, carte_grise_collection: 0, ...maj };
          if (x.champs.date_premiere_immatriculation) nv.notes = `1re mise en circulation : ${fr(x.champs.date_premiere_immatriculation)}`;
          await sauver("vehicules", nv);
          vid = nv.id;
        } else if (Object.keys(maj).length) {
          await sauver("vehicules", { ...etat.vehicules.get(vid), ...maj });
        }

        // 2. Intervention dans la chronologie (factures, contrôles techniques)
        let evt = null;
        if (avecEvt) {
          evt = { id: nouvelId(), vehicule_id: vid, date: fd.get("date") || aujourdhui(), type: fd.get("type"), titre: fd.get("titre").trim(),
            description: fd.get("description").trim() || null, cout: nombre(fd.get("cout")), km: nombre(fd.get("km")), garage: fd.get("garage").trim() || null };
          await sauver("evenements", evt);
        }

        // 3. Le document lui-même
        if (x.blob) {
          const cat = { facture: "facture", controle_technique: "doc_technique", carte_grise: "carte_grise", assurance: "assurance" }[td] || "autre";
          const d = { id: nouvelId(), vehicule_id: vid, evenement_id: evt ? evt.id : null, categorie: cat,
            titre: evt ? `${TYPES_DOC[td]} — ${evt.titre}` : TYPES_DOC[td], date: evt ? evt.date : (x.champs.date || null),
            nom_origine: x.nom, type_mime: x.blob.type || null, taille: x.blob.size };
          await ecrire("fichiers", { blob: x.blob }, d.id);
          await sauver("documents", d);
        }

        // 4. Prochain contrôle technique : date lue sur le PV, sinon calculée (5 ans en collection, 2 ans sinon)
        if (evt && evt.type === "controle_technique" && !maj.ct_prochain) {
          const v = etat.vehicules.get(vid);
          let p = x.champs.prochain_ct;
          if (!p) { const d = new Date(jour(evt.date)); d.setFullYear(d.getFullYear() + (v.carte_grise_collection ? 5 : 2));
            p = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
          if (!v.ct_prochain || v.ct_prochain < p) await sauver("vehicules", { ...v, ct_prochain: p });
        }
        await effacer("aimporter", x.id); await compterAValider(); ecranValider();
      };
      f.querySelector("[data-ignorer]").onclick = async () => {
        if (!confirm("Ignorer ce document ? Il ne sera pas enregistré.")) return;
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

  // Mises à jour : quand une nouvelle version est publiée, un bandeau propose de l'installer
  function bandeauMiseAJour() {
    if ($("#maj")) return;
    const b = document.createElement("div");
    b.id = "maj"; b.className = "bandeau-maj";
    const t = document.createElement("span"); t.textContent = "Nouvelle version de Garage prête.";
    const bt = document.createElement("button"); bt.className = "btn"; bt.textContent = "Installer";
    bt.onclick = () => location.reload();
    b.append(t, bt);
    document.body.prepend(b);
  }
  if ("serviceWorker" in navigator) {
    const deja = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js").then((reg) => {
      reg.update().catch(() => {});
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        if (w) w.addEventListener("statechange", () => { if (w.state === "activated" && deja) bandeauMiseAJour(); });
      });
    }).catch(() => {});
  }
}
