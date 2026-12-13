// Garage — application iPhone hors ligne.
// Les données vivent uniquement dans le téléphone (IndexedDB). Rien ne passe par Internet
// (la page l'interdit au navigateur, voir Content-Security-Policy dans index.html).
// Chaque fiche porte un identifiant unique et une date de modification : la
// synchronisation avec le PC pourra être rebranchée plus tard sans migration.
"use strict";
{
  // Numéro de version affiché dans l'appli (à changer avec VERSION dans sw.js)
  const VERSION_APPLI = "19";
  const DATE_VERSION = "13/12/2026 (v19)";
  const TABLES = ["vehicules", "evenements", "documents"];
  const TYPES = {
    entretien: "Entretien", reparation: "Réparation", restauration: "Restauration",
    controle_technique: "Contrôle technique", achat: "Achat", expertise: "Expertise",
    sortie: "Sortie / rallye", releve_km: "Relevé kilométrique", autre: "Autre",
  };
  const CATS = {
    facture: "Facture", ct: "PV de contrôle technique", carte_grise: "Carte grise", ffve: "Attestation FFVE", expertise: "Expertise",
    assurance: "Assurance", doc_technique: "Doc technique", photo: "Photo",
    historique: "Historique / ancien propriétaire", autre: "Autre",
  };
  const etat = { vehicules: new Map(), evenements: new Map(), documents: new Map() };
  let db = null, derniereSauvegarde = 0;
  const $ = (s) => document.querySelector(s);
  let vue = $("#vue");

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
  // Centimes affichés quand il y en a (29,40 €), sinon montant rond (313 €)
  const euros = (v) => { if (v == null || v === "") return ""; const n = Number(v);
    return Math.abs(n) >= 1000 || Number.isInteger(Math.round(n * 100) / 100) && Math.round(n * 100) % 100 === 0 ? `${nb(n)} €`
      : `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`; };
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
    contacts = (await lire("meta", "contacts")) || [];
    garagesConnus = (await lire("meta", "garagesConnus")) || {};
    reglagesSurv = fusionSurv(await lire("meta", "surveillance"));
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
    planifierSynchro();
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
    if (!n && derniereSauvegarde) b.textContent = synchroDispo ? "✓ Copié sur le PC" : "✓ Sauvegardé";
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
      donnees.contacts = contacts; donnees.garagesConnus = garagesConnus; donnees.surveillance = reglagesSurv;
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
    if (Array.isArray(donnees.contacts)) {
      const ids = new Set(contacts.map((c) => c.id));
      contacts = [...contacts, ...donnees.contacts.filter((c) => !ids.has(c.id))]; await enregistrerContacts();
    }
    if (donnees.surveillance && (donnees.surveillance.maj || 0) > (reglagesSurv.maj || 0)) { reglagesSurv = fusionSurv(donnees.surveillance); await ecrire("meta", reglagesSurv, "surveillance"); }
    if (donnees.garagesConnus) { garagesConnus = { ...donnees.garagesConnus, ...garagesConnus }; await ecrire("meta", garagesConnus, "garagesConnus"); }
    for (const [id, f] of Object.entries(donnees.fichiers || {})) {
      if (!(await lire("fichiers", id)) && etat.documents.get(id) && !etat.documents.get(id).supprime)
        await ecrire("fichiers", { blob: deBase64(f.data, f.type) }, id);
    }
    planifierSynchro();
    return n;
  }

  // ---------- Synchronisation avec l'assistant du PC (version 19) ----------
  // Seulement quand l'appli est ouverte depuis l'assistant (même adresse que lui) :
  // les données vont dans le PC de la maison, jamais ailleurs (la page l'interdit toujours).
  // Chaque fiche garde sa date de modification : la plus récente gagne, sur le PC comme ici.
  let synchroDispo = null, synchroMinuteur = null, synchroEnCours = false;
  async function assistantPresent() {
    if (synchroDispo) return true;
    try { const r = await fetch("../api/garage/ping", { cache: "no-store" }); synchroDispo = r.ok && (await r.json()).assistant === true; }
    catch { synchroDispo = false; }
    return synchroDispo;
  }
  function planifierSynchro() { clearTimeout(synchroMinuteur); synchroMinuteur = setTimeout(synchroniser, 2500); }
  async function synchroniser() {
    if (synchroEnCours || !(await assistantPresent())) return;
    synchroEnCours = true;
    try {
      const envoi = { format: "garage-synchro", version: 1, date: Date.now(), tables: {}, contacts, garagesConnus, surveillance: reglagesSurv,
        alertes: alertes().filter((a) => a.cle !== "sauvegarde").map((a) => ({ vehicule: a.v.nom || "", vehicule_id: a.v.id || "", niveau: a.n, texte: a.t })) };
      for (const t of TABLES) envoi.tables[t] = [...etat[t].values()].map(({ _sale, ...r }) => r);
      const r = await fetch("../api/garage/synchro", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(envoi) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const rep = await r.json();
      let recu = 0;
      for (const t of TABLES) for (const o of (rep.tables || {})[t] || []) {
        const actuel = etat[t].get(o.id);
        if (actuel && actuel.maj >= o.maj) continue;
        etat[t].set(o.id, o); await ecrire(t, o); recu++;
        if (t === "documents" && o.supprime) await effacer("fichiers", o.id);
      }
      if (Array.isArray(rep.contacts)) {
        const ids = new Set(contacts.map((c) => c.id)), nv = rep.contacts.filter((c) => !ids.has(c.id));
        if (nv.length) { contacts = [...contacts, ...nv]; await ecrire("meta", contacts, "contacts"); recu++; }
      }
      if (rep.surveillance && (rep.surveillance.maj || 0) > (reglagesSurv.maj || 0)) { reglagesSurv = fusionSurv(rep.surveillance); await ecrire("meta", reglagesSurv, "surveillance"); recu++; }
      if (rep.garagesConnus) { garagesConnus = { ...rep.garagesConnus, ...garagesConnus }; await ecrire("meta", garagesConnus, "garagesConnus"); }
      // Fichiers (factures, photos) : envoie ceux que le PC n'a pas, récupère ceux qui manquent ici
      const surPC = new Set(rep.fichiers || []);
      for (const d of actifs("documents")) {
        const f = await lire("fichiers", d.id);
        if (f && !surPC.has(d.id)) {
          await fetch(`../api/garage/fichier/${d.id}`, { method: "POST", headers: { "Content-Type": f.blob.type || "application/octet-stream" }, body: f.blob });
        } else if (!f && surPC.has(d.id)) {
          const rf = await fetch(`../api/garage/fichier/${d.id}`);
          if (rf.ok) await ecrire("fichiers", { blob: await rf.blob() }, d.id);
        }
      }
      derniereSauvegarde = Date.now();
      await ecrire("meta", derniereSauvegarde, "derniereSauvegarde");
      await afficherStatut();
      if (recu && !/nouveau|modifier|intervention|document|valider/.test(location.hash)) rendre();
    } catch { /* PC éteint ou injoignable : on réessaiera à la prochaine modification ou ouverture */ }
    finally { synchroEnCours = false; }
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") planifierSynchro(); });

  // ---------- Calculs ----------
  function evenementsDe(vid) {
    return actifs("evenements").filter((e) => e.vehicule_id === vid)
      .sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.maj - a.maj);
  }
  const documentsDe = (vid) => actifs("documents").filter((d) => d.vehicule_id === vid)
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  function chiffres(v) {
    const ev = evenementsDe(v.id);
    const kms = [...ev.map((e) => e.km), ...(v.pleins || []).map((p) => p.km)].filter((k) => k != null && k !== "");
    const dep = ev.reduce((s, e) => s + (Number(e.cout) || 0), 0);
    return { km: kms.length ? Math.max(...kms.map(Number)) : v.km_achat, depenses: dep,
             total: (Number(v.prix_achat) || 0) + dep, nbDocs: documentsDe(v.id).length };
  }
  // ---------- « À surveiller » : réglages, éléments masqués, éléments personnels ----------
  // Réglages communs (seuils, types suivis, alertes masquées) dans meta ; éléments personnels
  // rangés sur chaque voiture (v.surveillance) : ils partent donc dans la sauvegarde.
  const SURV_DEFAUT = { ct: { on: true, jours: 60 }, assurance: { on: true, jours: 30 }, entretien: { on: true },
    km: { on: true, pct: 80 }, hivernage: { on: true }, sauvegarde: { on: true, jours: 14 }, masques: {} };
  let reglagesSurv = structuredClone(SURV_DEFAUT);
  const fusionSurv = (r) => { const o = structuredClone(SURV_DEFAUT);
    for (const k of Object.keys(r || {})) o[k] = k === "masques" ? { ...(r.masques || {}) } : { ...o[k], ...r[k] }; return o; };
  async function enregistrerSurv() { reglagesSurv.maj = Date.now(); await ecrire("meta", reglagesSurv, "surveillance"); planifierSynchro(); }
  const estMasque = (cle) => { const m = reglagesSurv.masques[cle]; return !!m && (m === "toujours" || m > aujourdhui()); };
  // Élément personnel : prochaine date, en tenant compte de la répétition (« tous les … mois »)
  function etatPerso(v, it) {
    const kmAct = chiffres(v).km, auj = aujourdhui(), rappel = Number(it.rappel_jours ?? 30);
    let n = null, t = it.nom;
    if (it.date) {
      const j = joursAvant(it.date);
      if (j < 0) { n = "urgent"; t += ` : dépassé depuis le ${fr(it.date)}`; }
      else if (j <= rappel) { n = "bientot"; t += j === 0 ? " : aujourd'hui" : ` : dans ${j} jour${j > 1 ? "s" : ""} (${fr(it.date)})`; }
    }
    if (it.km && kmAct != null) {
      const reste = Number(it.km) - kmAct;
      if (reste <= 0) { n = "urgent"; t = `${it.nom} : ${nb(it.km)} km atteints`; }
      else if (reste <= 500 && n !== "urgent") { n = "bientot"; t = `${it.nom} : dans ${nb(reste)} km`; }
    }
    if (!it.date && !it.km) n = "bientot"; // simple note à garder sous les yeux
    if (n && it.note) t += ` — ${it.note}`;
    return n ? { n, t, auj } : null;
  }

  function alertes(tout = false) {
    const R = reglagesSurv, sortie = [];
    const ajout = (v, n, t, cle, lien) => sortie.push({ v, n, t, cle, lien, masque: estMasque(cle) });
    for (const v of actifs("vehicules")) {
      const fiche = `#v/${v.id}/modifier`;
      if (R.ct.on && v.ct_prochain) {
        const j = joursAvant(v.ct_prochain), cle = `ct:${v.id}:${v.ct_prochain}`;
        if (j < 0) ajout(v, "urgent", `Contrôle technique dépassé depuis ${-j} jours`, cle, fiche);
        else if (j <= R.ct.jours) ajout(v, "bientot", `Contrôle technique dans ${j} jours (${fr(v.ct_prochain)})`, cle, fiche);
      }
      if (R.assurance.on && v.assurance_echeance) {
        const j = joursAvant(v.assurance_echeance), cle = `as:${v.id}:${v.assurance_echeance}`;
        if (j < 0) ajout(v, "urgent", "Échéance d'assurance dépassée", cle, fiche);
        else if (j <= R.assurance.jours) ajout(v, "bientot", `Échéance d'assurance dans ${j} jours`, cle, fiche);
      }
      if (R.entretien.on) for (const op of suiviEntretien(v)) {
        if (op.etat === "a_faire") ajout(v, "bientot", `${op.nom} à faire${op.prochaineDate ? ` (prévue le ${fr(op.prochaineDate)})` : ""}`,
          `op:${v.id}:${op.nom}:${op.prochaineDate || op.prochainKm || ""}`, `#v/${v.id}/plan`);
      }
      if (R.km.on && v.km_max_annuel) {
        const fait = kmCetteAnnee(v), lim = Number(v.km_max_annuel), cle = `km:${v.id}:${aujourdhui().slice(0, 4)}`;
        if (fait >= lim) ajout(v, "urgent", `Assurance : ${nb(fait)} km cette année, plafond de ${nb(lim)} km dépassé`, cle + ":plein", fiche);
        else if (fait >= lim * R.km.pct / 100) ajout(v, "bientot", `Assurance : ${nb(fait)} km cette année sur ${nb(lim)} autorisés`, cle, fiche);
      }
      const h = etatHivernage(v);
      if (R.hivernage.on && h && aujourdhui().slice(5) >= "03-15" && aujourdhui().slice(5) <= "06-30")
        ajout(v, "bientot", "En hivernage : c'est la saison de la remise en route", `hiv:${v.id}:${aujourdhui().slice(0, 4)}`, `#v/${v.id}/hivernage`);
      for (const it of v.surveillance || []) {
        const e = etatPerso(v, it);
        if (e) ajout(v, e.n, e.t, `perso:${it.id}:${it.date || ""}:${it.km || ""}`, `#surveillance/${v.id}/${it.id}`);
      }
    }
    const jours = derniereSauvegarde ? Math.floor((Date.now() - derniereSauvegarde) / 86400000) : null;
    if (R.sauvegarde.on && actifs("vehicules").length && (jours === null || jours > R.sauvegarde.jours))
      sortie.unshift({ v: { nom: "Sauvegarde" }, n: "urgent", t: jours === null ? "Aucune sauvegarde n'a encore été faite" : `Dernière sauvegarde il y a ${jours} jours`,
        cle: "sauvegarde", lien: "#sauvegarde", masque: false });
    return sortie.filter((a) => tout || !a.masque).sort((a, b) => (a.n === "urgent" ? 0 : 1) - (b.n === "urgent" ? 0 : 1));
  }
  const ligneAlerte = (a, avecNom = true) => `<a class="alerte ${a.n} lien-alerte" href="${a.lien}"><span>${avecNom ? `<b>${esc(a.v.nom)}</b> — ` : ""}${esc(a.t)}</span><span>›</span></a>`;

  // ---------- Écran « À surveiller » : quoi surveiller, quand prévenir, masquer, éléments personnels ----------
  const IDEES_SURV = ["Charger la batterie", "Pression des pneus", "Âge des pneus", "Fuite d'huile", "Liquide de frein", "Niveau de liquide de refroidissement",
    "Rouille sous la voiture", "Graissage", "Cotisation au club", "Vignette Crit'Air", "Faire rouler la voiture"];
  function ecranSurveillance(vid) {
    const v = vid ? etat.vehicules.get(vid) : null;
    if (vid && (!v || v.supprime)) { location.hash = "surveillance"; return; }
    entete("À surveiller", vid ? `#v/${vid}` : "#");
    const R = reglagesSurv, voitures = vid ? [v] : actifs("vehicules");
    const al = alertes(true).filter((a) => !vid || a.v.id === vid);
    const caseR = (k, txt, champ) => `<div class="carte op"><label class="case"><input type="checkbox" name="${k}" ${R[k].on ? "checked" : ""}> ${txt}</label>${champ || ""}</div>`;
    vue.innerHTML = `<p class="meta">Touchez une alerte pour corriger ce qu'elle concerne. Vous pouvez aussi la repousser, la masquer,
      choisir ce que l'appli surveille et ajouter vos propres éléments (batterie, pneus, petite fuite…).</p>
      <h2>Alertes en cours (${al.length})</h2>
      ${al.map((a) => `<div class="carte op ${a.masque ? "masquee" : ""}">${ligneAlerte(a, !vid)}
        ${a.cle === "sauvegarde" ? `<p class="meta">Pour ne plus la voir : faites une sauvegarde, ou réglez le délai plus bas.</p>`
        : a.masque ? `<p class="meta">Masquée ${reglagesSurv.masques[a.cle] === "toujours" ? "définitivement" : `jusqu'au ${fr(reglagesSurv.masques[a.cle])}`}</p>
          <button type="button" class="btn second petit" data-masque="${esc(a.cle)}" data-duree="0">Réafficher</button>`
        : `<div class="boutons-petits"><button type="button" class="btn second petit" data-masque="${esc(a.cle)}" data-duree="7">Dans 1 semaine</button>
          <button type="button" class="btn second petit" data-masque="${esc(a.cle)}" data-duree="30">Dans 1 mois</button>
          <button type="button" class="btn second petit" data-masque="${esc(a.cle)}" data-duree="toujours">Ne plus afficher</button></div>`}</div>`).join("")
        || `<p class="vide">Aucune alerte pour l'instant.</p>`}
      <h2>Mes éléments à surveiller</h2>
      ${voitures.map((x) => `${voitures.length > 1 ? `<h3>${esc(x.nom)}</h3>` : ""}
        ${(x.surveillance || []).map((it) => `<a class="carte lien-alerte" href="#surveillance/${x.id}/${it.id}"><span><b>${esc(it.nom)}</b>
          <span class="meta" style="display:block">${esc([it.date ? fr(it.date) : "", it.km ? km(it.km) : "", it.repeter_mois ? (Number(it.repeter_mois) === 1 ? "tous les mois" : `tous les ${it.repeter_mois} mois`) : "", it.note].filter(Boolean).join(" · ")) || "Sans date"}</span></span><span>›</span></a>`).join("")}
        <a class="btn second petit" href="#surveillance/${x.id}/nouveau">+ Ajouter${voitures.length > 1 ? ` pour ${esc(x.nom)}` : ""}</a>`).join("")
        || `<p class="vide">Ajoutez d'abord une voiture.</p>`}
      ${vid ? `<p><a class="lien-petit" href="#surveillance">Régler ce que l'appli surveille pour toutes les voitures</a></p>` : `
      <h2>Ce que l'appli surveille</h2>
      <form id="fR">
        ${caseR("ct", "Contrôle technique", `<label>Prévenir … jours avant<input name="ct_jours" type="number" inputmode="numeric" min="0" value="${R.ct.jours}"></label>`)}
        ${caseR("assurance", "Échéance d'assurance", `<label>Prévenir … jours avant<input name="assurance_jours" type="number" inputmode="numeric" min="0" value="${R.assurance.jours}"></label>`)}
        ${caseR("entretien", "Carnet d'entretien (vidange, courroie…)", `<a class="lien-petit" href="#">Les intervalles se règlent sur chaque voiture : « Personnaliser le carnet ».</a>`)}
        ${caseR("km", "Plafond de kilomètres de l'assurance", `<label>Prévenir à … % du plafond<input name="km_pct" type="number" inputmode="numeric" min="1" max="100" value="${R.km.pct}"></label>`)}
        ${caseR("hivernage", "Remise en route après l'hivernage (15 mars – 30 juin)")}
        ${caseR("sauvegarde", "Sauvegarde des données", `<label>Prévenir après … jours sans sauvegarde<input name="sauvegarde_jours" type="number" inputmode="numeric" min="1" value="${R.sauvegarde.jours}"></label>`)}
        <button class="btn plein">Enregistrer les réglages</button>
        ${Object.keys(R.masques).length ? `<button type="button" class="btn second plein" id="toutReafficher">${Object.keys(R.masques).length > 1 ? `Réafficher les ${Object.keys(R.masques).length} alertes masquées` : "Réafficher l'alerte masquée"}</button>` : ""}
        <button type="button" class="btn second plein" id="defautR">Revenir aux réglages d'origine</button>
      </form>`}`;
    vue.querySelectorAll("[data-masque]").forEach((b) => b.onclick = async () => {
      const d = b.dataset.duree;
      if (d === "0") delete reglagesSurv.masques[b.dataset.masque];
      else reglagesSurv.masques[b.dataset.masque] = d === "toujours" ? "toujours" : isoDe(new Date(Date.now() + Number(d) * 86400000));
      await enregistrerSurv(); ecranSurveillance(vid);
    });
    const f = $("#fR");
    if (f) {
      f.querySelector("a[href='#']").onclick = (e) => { e.preventDefault(); location.hash = actifs("vehicules")[0] ? `v/${actifs("vehicules")[0].id}/plan` : ""; };
      f.onsubmit = async (e) => {
        e.preventDefault(); const fd = new FormData(f), n = (k, def) => { const x = nombre(fd.get(k)); return x == null ? def : x; };
        for (const k of ["ct", "assurance", "entretien", "km", "hivernage", "sauvegarde"]) reglagesSurv[k].on = fd.get(k) === "on";
        reglagesSurv.ct.jours = n("ct_jours", 60); reglagesSurv.assurance.jours = n("assurance_jours", 30);
        reglagesSurv.km.pct = Math.min(100, Math.max(1, n("km_pct", 80))); reglagesSurv.sauvegarde.jours = Math.max(1, n("sauvegarde_jours", 14));
        await enregistrerSurv(); afficherStatut(); location.hash = "";
      };
      const t = $("#toutReafficher"); if (t) t.onclick = async () => { reglagesSurv.masques = {}; await enregistrerSurv(); ecranSurveillance(null); };
      $("#defautR").onclick = async () => { if (!confirm("Revenir aux réglages d'origine ? Vos éléments personnels sont conservés.")) return;
        reglagesSurv = structuredClone(SURV_DEFAUT); await enregistrerSurv(); ecranSurveillance(null); };
    }
  }
  function ecranElementSurv(vid, iid) {
    const v = etat.vehicules.get(vid);
    if (!v || v.supprime) { location.hash = "surveillance"; return; }
    const it = iid === "nouveau" ? { id: nouvelId(), rappel_jours: 30 } : (v.surveillance || []).find((x) => x.id === iid);
    if (!it) { location.hash = `surveillance/${vid}`; return; }
    entete(iid === "nouveau" ? "Nouvel élément" : "Élément à surveiller", `#surveillance/${vid}`);
    vue.innerHTML = `<p class="meta">${esc(v.nom)} · Sans date ni kilométrage, l'élément reste affiché comme pense-bête.</p>
      <form id="f"><label>Quoi surveiller *<input name="nom" list="idees" required value="${esc(it.nom || "")}" placeholder="ex. : Charger la batterie"></label>
      <datalist id="idees">${IDEES_SURV.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <div class="deux"><label>Pour le (date)<input type="date" name="date" value="${it.date || ""}"></label>
      <label>ou à (km au compteur)<input name="km" type="number" inputmode="numeric" value="${it.km ?? ""}"></label></div>
      <div class="deux"><label>Prévenir … jours avant<input name="rappel" type="number" inputmode="numeric" min="0" value="${it.rappel_jours ?? 30}"></label>
      <label>Répéter tous les … mois<input name="repeter" type="number" inputmode="numeric" min="0" value="${it.repeter_mois ?? ""}" placeholder="non"></label></div>
      <label>Note<textarea name="note" rows="2">${esc(it.note || "")}</textarea></label>
      <button class="btn plein">Enregistrer</button></form>
      ${iid !== "nouveau" ? `<div class="carte op"><b>C'est fait</b>
        <p class="meta">${it.repeter_mois ? `La prochaine date sera reportée de ${it.repeter_mois} mois.` : "L'élément sera retiré de la liste."}</p>
        <label class="case"><input type="checkbox" id="noter" checked> Noter dans la chronologie de la voiture</label>
        <button type="button" class="btn second plein" id="fait">C'est fait aujourd'hui</button></div>
        <button type="button" class="btn danger plein" id="sup">Supprimer cet élément</button>` : ""}`;
    const enregistrer = async (n) => {
      const vv = etat.vehicules.get(vid), liste = (vv.surveillance || []).filter((x) => x.id !== it.id);
      await sauver("vehicules", { ...vv, surveillance: n ? [...liste, n] : liste });
    };
    $("#f").onsubmit = async (e) => {
      e.preventDefault(); const fd = new FormData(e.target);
      await enregistrer({ ...it, nom: fd.get("nom").trim(), date: fd.get("date") || null, km: nombre(fd.get("km")),
        rappel_jours: nombre(fd.get("rappel")) ?? 30, repeter_mois: nombre(fd.get("repeter")) || null, note: fd.get("note").trim() || null });
      history.length > 1 ? history.back() : (location.hash = `surveillance/${vid}`);
    };
    if (iid === "nouveau") return;
    $("#fait").onclick = async () => {
      if ($("#noter").checked) await sauver("evenements", { id: nouvelId(), vehicule_id: vid, date: aujourdhui(), type: "entretien",
        titre: it.nom, description: it.note || "", km: chiffres(v).km ?? null, cout: null, garage: null });
      await enregistrer(it.repeter_mois ? { ...it, date: plusMois(aujourdhui(), Number(it.repeter_mois)) } : null);
      location.hash = `surveillance/${vid}`;
    };
    $("#sup").onclick = async () => { if (!confirm(`Supprimer « ${it.nom} » ?`)) return; await enregistrer(null); location.hash = `surveillance/${vid}`; };
  }

  // =====================================================================
  //  Version 18 : carnet de bord (pleins, consommation, sorties), mémo technique,
  //  check-list avant de partir, bon de travaux, annonce de vente, export tableur.
  // =====================================================================
  const vehiculeOuAccueil = (vid) => { const v = etat.vehicules.get(vid); if (!v || v.supprime) { location.hash = ""; return null; } return v; };
  const majVehicule = (vid, champs) => sauver("vehicules", { ...etat.vehicules.get(vid), ...champs });
  const n2 = (x, d = 1) => Number(x).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
  async function partagerTexte(texte, titre, bouton) {
    try { if (navigator.share) { await navigator.share({ title: titre, text: texte }); return; } } catch (e) { if (e.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(texte); if (bouton) { const t = bouton.textContent; bouton.textContent = "✓ Copié"; setTimeout(() => (bouton.textContent = t), 1800); } }
    catch { alert("Sélectionnez le texte et copiez-le."); }
  }
  async function copierTexte(texte, bouton) {
    try { await navigator.clipboard.writeText(texte); const t = bouton.textContent; bouton.textContent = "✓ Copié"; setTimeout(() => (bouton.textContent = t), 1800); }
    catch { alert("Sélectionnez le texte et copiez-le."); }
  }

  // ---------- Carnet de bord : pleins et consommation ----------
  function statsCarburant(v) {
    const p = (v.pleins || []).filter((x) => x.date).slice().sort((a, b) => a.date.localeCompare(b.date) || (a.km || 0) - (b.km || 0));
    const an = aujourdhui().slice(0, 4), cetteAnnee = p.filter((x) => x.date.startsWith(an));
    // Consommation « de plein complet à plein complet » : la seule méthode fiable
    let litres = 0, kmParcourus = 0, depuis = null, cumul = 0;
    for (const x of p) {
      if (x.km == null) continue;
      if (depuis != null) cumul += Number(x.litres) || 0;
      if (x.complet !== false) {
        if (depuis != null && x.km > depuis) { litres += cumul; kmParcourus += x.km - depuis; }
        depuis = x.km; cumul = 0;
      }
    }
    const totLitres = p.reduce((s, x) => s + (Number(x.litres) || 0), 0), totPrix = p.reduce((s, x) => s + (Number(x.prix) || 0), 0);
    const conso = kmParcourus > 0 ? litres / kmParcourus * 100 : null;
    return { pleins: p, conso, prixLitre: totLitres ? totPrix / totLitres : null, coutKm: conso && totLitres ? conso / 100 * totPrix / totLitres : null,
      anneeEuros: cetteAnnee.reduce((s, x) => s + (Number(x.prix) || 0), 0), anneeLitres: cetteAnnee.reduce((s, x) => s + (Number(x.litres) || 0), 0), totPrix };
  }
  function ecranBord(vid) {
    const v = vehiculeOuAccueil(vid); if (!v) return;
    entete("Carnet de bord", `#v/${vid}`);
    const s = statsCarburant(v), an = aujourdhui().slice(0, 4), c = chiffres(v);
    const sorties = evenementsDe(vid).filter((e) => e.type === "sortie");
    const sortiesAn = sorties.filter((e) => (e.date || "").startsWith(an));
    vue.innerHTML = `<div class="chiffres carte">
        <div><b>${km(c.km) || "—"}</b><span>compteur</span></div>
        <div><b>${nb(kmCetteAnnee(v))} km</b><span>en ${an}${v.km_max_annuel ? ` / ${nb(v.km_max_annuel)}` : ""}</span></div>
        <div><b>${s.conso ? n2(s.conso) + " L" : "—"}</b><span>aux 100 km</span></div>
        <div><b>${s.prixLitre ? n2(s.prixLitre, 2) + " €" : "—"}</b><span>le litre en moyenne</span></div>
        <div><b>${s.coutKm ? n2(s.coutKm * 100, 0) + " €" : "—"}</b><span>de carburant aux 100 km</span></div>
        <div><b>${euros(s.anneeEuros) || "0 €"}</b><span>de carburant en ${an}</span></div>
        <div><b>${sortiesAn.length}</b><span>sortie${sortiesAn.length > 1 ? "s" : ""} en ${an}</span></div></div>
      ${!s.conso && s.pleins.length < 2 ? `<p class="meta">La consommation apparaît après deux pleins complets avec le kilométrage.</p>` : ""}
      <h2>Noter un plein</h2>
      <form id="fPlein" class="carte"><div class="deux"><label>Date<input type="date" name="date" value="${aujourdhui()}" required></label>
        <label>Compteur (km)<input name="km" type="number" inputmode="numeric" placeholder="${c.km ?? ""}"></label></div>
        <div class="deux"><label>Litres<input name="litres" type="number" step="0.01" inputmode="decimal" required></label>
        <label>Prix payé (€)<input name="prix" type="number" step="0.01" inputmode="decimal"></label></div>
        <div class="deux"><label>Carburant<input name="carburant" list="carbus" value="${esc(s.pleins.at(-1)?.carburant || (v.memo || {}).carburant || "")}"></label>
        <label>Station<input name="station"></label></div>
        <datalist id="carbus"><option value="SP98"><option value="SP95"><option value="SP95-E10"><option value="SP98 + additif"><option value="Gazole"><option value="E85"></datalist>
        <label class="case"><input type="checkbox" name="complet" checked> Plein complet (réservoir rempli)</label>
        <button class="btn plein">Enregistrer le plein</button></form>
      <h2>Noter une sortie</h2>
      <form id="fSortie" class="carte"><div class="deux"><label>Date<input type="date" name="date" value="${aujourdhui()}" required></label>
        <label>Compteur au retour (km)<input name="km" type="number" inputmode="numeric"></label></div>
        <label>Sortie<input name="titre" placeholder="ex. : Balade du club, Route des Crêtes" required></label>
        <div class="deux"><label>Distance (km)<input name="distance" type="number" inputmode="numeric"></label>
        <label>Météo<select name="meteo"><option value="">—</option><option>☀️ Beau</option><option>⛅ Nuageux</option><option>🌧️ Pluie</option><option>❄️ Froid</option></select></label></div>
        <label>Souvenirs, remarques sur la voiture<textarea name="note" rows="2" placeholder="ex. : chauffe un peu en côte, bruit à l'arrière"></textarea></label>
        <button class="btn plein">Enregistrer la sortie</button></form>
      <h2>Derniers pleins</h2>
      ${s.pleins.slice().reverse().slice(0, 30).map((x) => `<div class="ligne-fiche"><span>${fr(x.date)} · ${n2(x.litres, 2)} L${x.prix ? " · " + euros(x.prix) : ""}
        <span class="meta" style="display:block">${esc([x.km != null ? km(x.km) : "", x.carburant, x.station, x.complet === false ? "partiel" : ""].filter(Boolean).join(" · "))}</span></span>
        <button type="button" class="btn danger petit" data-sup-plein="${x.id}">×</button></div>`).join("") || `<p class="vide">Aucun plein noté.</p>`}
      <h2>Sorties</h2>
      ${sorties.slice(0, 30).map((e) => `<div class="ligne-fiche"><span><b>${esc(e.titre)}</b><span class="meta" style="display:block">${fr(e.date)}${e.km != null ? " · " + km(e.km) : ""}${e.description ? " · " + esc(e.description) : ""}</span></span></div>`).join("") || `<p class="vide">Aucune sortie notée.</p>`}`;
    $("#fPlein").onsubmit = async (e) => {
      e.preventDefault(); const fd = new FormData(e.target);
      const p = { id: nouvelId(), date: fd.get("date"), km: nombre(fd.get("km")), litres: nombre(fd.get("litres")), prix: nombre(fd.get("prix")),
        carburant: fd.get("carburant").trim() || null, station: fd.get("station").trim() || null, complet: fd.get("complet") === "on" };
      await majVehicule(vid, { pleins: [...(etat.vehicules.get(vid).pleins || []), p] }); ecranBord(vid);
    };
    $("#fSortie").onsubmit = async (e) => {
      e.preventDefault(); const fd = new FormData(e.target);
      const desc = [fd.get("distance") ? `${fd.get("distance")} km` : "", fd.get("meteo"), fd.get("note").trim()].filter(Boolean).join(" · ");
      await sauver("evenements", { id: nouvelId(), vehicule_id: vid, date: fd.get("date"), type: "sortie", titre: fd.get("titre").trim(),
        description: desc, km: nombre(fd.get("km")), cout: null, garage: null });
      ecranBord(vid);
    };
    vue.querySelectorAll("[data-sup-plein]").forEach((b) => b.onclick = async () => {
      if (!confirm("Supprimer ce plein ?")) return;
      await majVehicule(vid, { pleins: (etat.vehicules.get(vid).pleins || []).filter((x) => x.id !== b.dataset.supPlein) }); ecranBord(vid);
    });
  }

  // ---------- Mémo technique ----------
  const MEMO = [["Pneus", [["pneus_dim", "Dimension des pneus", "ex. : 125 R 15"], ["pneus_av", "Pression avant (bar)", "1,4"], ["pneus_ar", "Pression arrière (bar)", "1,8"],
      ["pneus_date", "Date des pneus (DOT)", "ex. : 2321 = semaine 23 de 2021"]]],
    ["Moteur", [["huile_moteur", "Huile moteur", "ex. : 20W50 minérale"], ["huile_qte", "Quantité d'huile (L)", "ex. : 2,2"], ["filtre_huile", "Filtre à huile (réf.)"],
      ["filtre_air", "Filtre à air (réf.)"], ["bougies", "Bougies (réf. et écartement)"], ["allumage", "Allumage (vis platinées, avance)"], ["courroie", "Courroie (réf.)"],
      ["refroidissement", "Liquide de refroidissement"]]],
    ["Transmission et freins", [["huile_boite", "Huile de boîte / pont"], ["liquide_frein", "Liquide de frein", "ex. : DOT 4, LHM"]]],
    ["Électricité", [["batterie", "Batterie", "ex. : 6 V 60 Ah"], ["ampoules", "Ampoules"], ["fusibles", "Fusibles"]]],
    ["Carburant", [["carburant", "Carburant", "ex. : SP98 + additif"], ["reservoir", "Réservoir (L)"]]],
    ["Divers", [["cles", "Clés, codes, astuces"], ["autres", "Autres notes"]]]];
  function ecranMemo(vid, edition) {
    const v = vehiculeOuAccueil(vid); if (!v) return;
    const m = v.memo || {}, rempli = MEMO.some(([, cs]) => cs.some(([k]) => m[k]));
    entete("Mémo technique", `#v/${vid}`);
    if (edition || !rempli) {
      vue.innerHTML = `<p class="meta">Tout ce qu'on cherche au mauvais moment : pression des pneus, huile, références… Remplissez ce que vous savez.</p>
        <form id="f">${MEMO.map(([t, cs]) => `<h2>${t}</h2>${cs.map(([k, l, ph]) => `<label>${l}<input name="${k}" value="${esc(m[k] || "")}" placeholder="${esc(ph || "")}"></label>`).join("")}`).join("")}
        <button class="btn plein">Enregistrer</button></form>`;
      $("#f").onsubmit = async (e) => {
        e.preventDefault(); const fd = new FormData(e.target), memo = {};
        for (const [, cs] of MEMO) for (const [k] of cs) { const x = fd.get(k).trim(); if (x) memo[k] = x; }
        await majVehicule(vid, { memo }); location.hash = `v/${vid}/memo`; ecranMemo(vid);
      };
      return;
    }
    const texte = MEMO.map(([t, cs]) => { const l = cs.filter(([k]) => m[k]).map(([k, lib]) => `${lib} : ${m[k]}`); return l.length ? `${t}\n${l.join("\n")}` : ""; }).filter(Boolean).join("\n\n");
    vue.innerHTML = `${MEMO.map(([t, cs]) => { const l = cs.filter(([k]) => m[k]); return l.length ? `<h2>${t}</h2><div class="carte">${l.map(([k, lib]) =>
        `<div class="ligne-fiche"><span class="meta">${lib}</span><b>${esc(m[k])}</b></div>`).join("")}</div>` : ""; }).join("")}
      <div class="actions"><button class="btn" id="modif">Modifier</button><button class="btn second" id="partager">Partager</button></div>`;
    $("#modif").onclick = () => ecranMemo(vid, true);
    $("#partager").onclick = (e) => partagerTexte(`${v.nom} — mémo technique\n\n${texte}`, "Mémo technique", e.target);
  }

  // ---------- Check-list avant de partir ----------
  const DEPART = ["Niveau d'huile", "Niveau de liquide de refroidissement", "Niveau de liquide de frein", "Pression des pneus", "Éclairage, clignotants, stop",
    "Essuie-glaces et lave-glace", "Carburant suffisant", "Papiers à bord (carte grise, assurance, CT)", "Gilet, triangle, extincteur",
    "Petite trousse : bougies, courroie, fusibles, outils", "Téléphone de l'assistance noté"];
  function ecranDepart(vid, edition) {
    const v = vehiculeOuAccueil(vid); if (!v) return;
    const liste = v.checklist || DEPART;
    entete("Avant de partir", `#v/${vid}`);
    if (edition) {
      vue.innerHTML = `<p class="meta">Un élément par ligne. Adaptez la liste à votre voiture.</p><form id="f">
        <textarea name="l" rows="14">${esc(liste.join("\n"))}</textarea><button class="btn plein">Enregistrer</button>
        <button type="button" class="btn second plein" id="defaut">Revenir à la liste d'origine</button></form>`;
      $("#f").onsubmit = async (e) => { e.preventDefault();
        await majVehicule(vid, { checklist: new FormData(e.target).get("l").split("\n").map((x) => x.trim()).filter(Boolean) }); ecranDepart(vid); };
      $("#defaut").onclick = async () => { await majVehicule(vid, { checklist: null }); ecranDepart(vid); };
      return;
    }
    vue.innerHTML = `<p class="meta">Cochez au fur et à mesure. ${(v.memo || {}).pneus_av ? `Pneus : ${esc(v.memo.pneus_av)} bar à l'avant, ${esc(v.memo.pneus_ar || "?")} à l'arrière.` : ""}</p>
      <div class="carte">${liste.map((x, i) => `<label class="case ligne-fiche"><input type="checkbox" data-i="${i}"> ${esc(x)}</label>`).join("")}</div>
      <p class="meta" id="compte" aria-live="polite">0 sur ${liste.length}</p>
      <div class="actions"><a class="btn plein" href="#v/${vid}/bord" id="ok" hidden>✓ Tout est bon : noter la sortie</a>
      <button type="button" class="btn second" id="modif">Modifier la liste</button></div>`;
    const cases = [...vue.querySelectorAll("[data-i]")];
    cases.forEach((c) => c.onchange = () => { const n = cases.filter((x) => x.checked).length;
      $("#compte").textContent = `${n} sur ${liste.length}`; $("#ok").hidden = n < liste.length; });
    $("#modif").onclick = () => ecranDepart(vid, true);
  }

  // ---------- Bon de travaux pour le garagiste ----------
  function ecranBon(vid) {
    const v = vehiculeOuAccueil(vid); if (!v) return;
    entete("Bon pour le garage", `#v/${vid}`);
    const c = chiffres(v), m = v.memo || {};
    const demandes = [...suiviEntretien(v).filter((o) => o.etat === "a_faire" || o.etat === "bientot").map((o) => o.nom),
      ...(v.surveillance || []).map((it) => it.nom + (it.note ? ` (${it.note})` : "")),
      ...(v.courses || []).map((x) => `Fournir / poser : ${x.nom}${x.reference ? " (réf. " + x.reference + ")" : ""}`)];
    const derniers = evenementsDe(vid).filter((e) => e.type !== "sortie" && e.type !== "releve_km").slice(0, 6);
    vue.innerHTML = `<p class="meta noprint">Préparez votre passage au garage : modifiez la liste, puis imprimez ou partagez la fiche.</p>
      <div class="carte"><h2 style="margin-top:0">${esc([v.marque, v.modele, v.annee].filter(Boolean).join(" ") || v.nom)}</h2>
      <p class="meta">Immat. ${esc(v.immatriculation || "—")} · Châssis ${esc(v.vin || "—")} · Compteur ${km(c.km) || "—"} · ${fr(aujourdhui())}</p>
      <label>Travaux demandés (un par ligne)<textarea id="demandes" rows="7">${esc(demandes.map((x) => "- " + x).join("\n"))}</textarea></label>
      <label>Remarques<textarea id="remarques" rows="3" placeholder="ex. : bruit au freinage, me rappeler avant tout dépassement de devis"></textarea></label>
      ${Object.keys(m).length ? `<h3>À savoir sur la voiture</h3><p class="meta">${MEMO.flatMap(([, cs]) => cs).filter(([k]) => m[k] && k !== "cles").map(([k, l]) => `${l} : ${esc(m[k])}`).join(" · ")}</p>` : ""}
      ${derniers.length ? `<h3>Derniers travaux</h3>${derniers.map((e) => `<div class="meta">${fr(e.date)} · ${esc(e.titre)}${e.km != null ? " · " + km(e.km) : ""}${e.garage ? " · " + esc(e.garage) : ""}</div>`).join("")}` : ""}
      </div><div class="actions noprint"><button class="btn" id="imprimer">Imprimer / PDF</button><button class="btn second" id="partager">Partager le texte</button></div>`;
    const texte = () => [`${[v.marque, v.modele, v.annee].filter(Boolean).join(" ") || v.nom} — ${v.immatriculation || ""}`, `Compteur : ${km(c.km) || "—"}`, "",
      "Travaux demandés :", $("#demandes").value, $("#remarques").value ? `\nRemarques : ${$("#remarques").value}` : "",
      Object.keys(m).length ? "\nÀ savoir : " + MEMO.flatMap(([, cs]) => cs).filter(([k]) => m[k] && k !== "cles").map(([k, l]) => `${l} : ${m[k]}`).join(" ; ") : ""].join("\n").trim();
    $("#imprimer").onclick = () => window.print();
    $("#partager").onclick = (e) => partagerTexte(texte(), "Travaux à faire", e.target);
  }

  // ---------- Annonce de vente ----------
  function texteAnnonce(v) {
    const c = chiffres(v), ev = evenementsDe(v.id), docs = documentsDe(v.id);
    const gros = ev.filter((e) => ["restauration", "reparation", "entretien"].includes(e.type) && e.titre)
      .sort((a, b) => (Number(b.cout) || 0) - (Number(a.cout) || 0)).slice(0, 8).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    const ffve = docs.some((d) => d.categorie === "ffve"), factures = docs.filter((d) => d.categorie === "facture").length;
    const titre = [v.marque, v.modele, v.annee].filter(Boolean).join(" ") || v.nom;
    return [`${titre}${c.km ? ` — ${nb(c.km)} km` : ""}`, "",
      `À vendre : ${titre}${v.couleur ? `, ${v.couleur}` : ""}${v.puissance_fiscale ? `, ${v.puissance_fiscale} CV` : ""}${v.date_mec ? `, mise en circulation le ${fr(v.date_mec)}` : ""}.`,
      [v.carte_grise_collection ? "Carte grise de collection." : "", v.ct_prochain && v.ct_prochain > aujourdhui() ? `Contrôle technique valable jusqu'au ${fr(v.ct_prochain)}.` : "",
        v.moteur_origine ? "Moteur d'origine (numéros concordants)." : "", ffve ? "Attestation FFVE." : ""].filter(Boolean).join(" "),
      v.date_achat ? `Dans mes mains depuis ${v.date_achat.slice(0, 4)}, entretenue régulièrement.` : "",
      "", gros.length ? "Principaux travaux :" : "", ...gros.map((e) => `- ${e.date ? e.date.slice(0, 4) + " : " : ""}${e.titre}${e.garage ? ` (${e.garage})` : ""}`),
      "", c.depenses ? `Plus de ${nb(Math.floor(c.depenses / 100) * 100)} € de travaux justifiés.` : "",
      factures ? `Dossier complet : ${factures} facture${factures > 1 ? "s" : ""}${docs.length > factures ? " et documents" : ""}, historique à disposition.` : "",
      "", "Prix : … €", "Visible à … ; essai possible pour acheteur sérieux."].filter((x, i, a) => x !== "" || a[i - 1] !== "").join("\n").trim();
  }
  function ecranAnnonce(vid) {
    const v = vehiculeOuAccueil(vid); if (!v) return;
    entete("Annonce de vente", `#v/${vid}`);
    vue.innerHTML = `<p class="meta">Un premier jet rédigé d'après la fiche, les travaux et les documents. Complétez le prix et le lieu, relisez, puis copiez-le dans votre annonce.
      Pour les acheteurs, le <a href="#v/${vid}/dossier">dossier de vente</a> regroupe l'historique et les factures.</p>
      <textarea id="annonce" rows="22">${esc(texteAnnonce(v))}</textarea>
      <div class="actions"><button class="btn" id="copier">Copier</button><button class="btn second" id="partager">Partager</button>
      <button class="btn second" id="refaire">Recommencer</button></div>`;
    $("#copier").onclick = (e) => copierTexte($("#annonce").value, e.target);
    $("#partager").onclick = (e) => partagerTexte($("#annonce").value, "Annonce", e.target);
    $("#refaire").onclick = () => { $("#annonce").value = texteAnnonce(etat.vehicules.get(vid)); };
  }

  // ---------- Pièces à acheter (liste de courses) ----------
  function ecranCourses(vid) {
    const v = vehiculeOuAccueil(vid); if (!v) return;
    entete("À acheter · " + v.nom, `#v/${vid}`);
    const l = v.courses || [], total = l.reduce((s, x) => s + (Number(x.prix) || 0), 0);
    vue.innerHTML = `<p class="meta">Notez les pièces à commander. Touchez « Acheté » : la pièce passe dans « Pièces » avec la date du jour.</p>
      ${l.map((x) => `<div class="carte"><div class="titre-garage"><span><b>${esc(x.nom)}</b><span class="meta" style="display:block">${esc([x.reference ? "Réf. " + x.reference : "", x.fournisseur, x.prix ? "≈ " + euros(x.prix) : ""].filter(Boolean).join(" · "))}</span></span>
        <span class="boutons-petits"><button type="button" class="btn petit" data-achete="${x.id}">Acheté</button><button type="button" class="btn danger petit" data-sup="${x.id}">×</button></span></div></div>`).join("")
        || `<p class="vide">Rien à acheter pour l'instant.</p>`}
      ${total ? `<p><b>Budget estimé : ${euros(total)}</b></p>` : ""}
      <form id="f" class="carte"><label>Pièce *<input name="nom" required placeholder="ex. : Kit d'embrayage"></label>
        <div class="deux"><label>Référence<input name="reference"></label><label>Prix estimé (€)<input name="prix" type="number" step="0.01" inputmode="decimal"></label></div>
        <label>Où l'acheter<input name="fournisseur" list="fourn"></label>
        <datalist id="fourn">${contacts.filter((c) => c.type === "fournisseur" || c.type === "garage").map((c) => `<option value="${esc(c.nom)}">`).join("")}</datalist>
        <button class="btn plein">Ajouter à la liste</button></form>
      ${l.length ? `<div class="actions"><button class="btn second plein" id="partager">Partager la liste</button></div>` : ""}`;
    const enr = (courses) => majVehicule(vid, { courses });
    $("#f").onsubmit = async (e) => { e.preventDefault(); const fd = new FormData(e.target);
      await enr([...l, { id: nouvelId(), nom: fd.get("nom").trim(), reference: fd.get("reference").trim(), prix: nombre(fd.get("prix")), fournisseur: fd.get("fournisseur").trim() }]); ecranCourses(vid); };
    vue.querySelectorAll("[data-sup]").forEach((b) => b.onclick = async () => { await enr(l.filter((x) => x.id !== b.dataset.sup)); ecranCourses(vid); });
    vue.querySelectorAll("[data-achete]").forEach((b) => b.onclick = async () => {
      const x = l.find((y) => y.id === b.dataset.achete), prix = prompt(`Prix payé pour « ${x.nom} » (€) :`, x.prix ?? "");
      if (prix === null) return;
      const vv = etat.vehicules.get(vid);
      await sauver("vehicules", { ...vv, courses: (vv.courses || []).filter((y) => y.id !== x.id),
        pieces: [...(vv.pieces || []), { id: nouvelId(), nom: x.nom, reference: x.reference || "", fournisseur: x.fournisseur || "",
          prix: nombre(String(prix).replace(",", ".")), date: aujourdhui(), notes: "" }] });
      ecranCourses(vid);
    });
    const bp = $("#partager"); if (bp) bp.onclick = (e) => partagerTexte(`${v.nom} — pièces à acheter\n` + l.map((x) => `- ${x.nom}${x.reference ? " (réf. " + x.reference + ")" : ""}${x.fournisseur ? " — " + x.fournisseur : ""}`).join("\n"), "Pièces à acheter", e.target);
  }

  // ---------- Âge, collection, anniversaire ----------
  function ageVoiture(v) {
    const d = v.date_mec || (v.annee ? `${v.annee}-01-01` : null); if (!d) return null;
    const auj = aujourdhui(); let a = Number(auj.slice(0, 4)) - Number(d.slice(0, 4)); if (v.date_mec && auj.slice(5) < d.slice(5)) a--;
    return { ans: a, anniv: !!v.date_mec && auj.slice(5, 7) === d.slice(5, 7) };
  }
  function bandeauAge(v) {
    const a = ageVoiture(v); if (!a) return "";
    if (a.anniv) return `<div class="bandeau">🎂 ${esc(v.nom)} fête ses ${a.ans + (aujourdhui().slice(5) < v.date_mec.slice(5) ? 1 : 0)} ans ce mois-ci (mise en circulation le ${fr(v.date_mec)}).</div>`;
    if (a.ans >= 30 && !v.carte_grise_collection) return `<div class="bandeau">Plus de 30 ans : elle peut passer en carte grise de collection (attestation FFVE, CT tous les 5 ans).</div>`;
    if (a.ans >= 28 && a.ans < 30) return `<div class="bandeau">Dans ${30 - a.ans} an${30 - a.ans > 1 ? "s" : ""}, elle pourra passer en carte grise de collection.</div>`;
    return "";
  }

  // ---------- Bilan de l'année (accueil) ----------
  function bilanAnnee() {
    const an = aujourdhui().slice(0, 4), vs = actifs("vehicules");
    if (!vs.length) return "";
    let kmAn = 0, trav = 0, carbu = 0, sorties = 0, prime = 0;
    for (const v of vs) {
      kmAn += kmCetteAnnee(v); carbu += statsCarburant(v).anneeEuros; prime += Number(v.prime_assurance) || 0;
      for (const e of evenementsDe(v.id)) if ((e.date || "").startsWith(an)) { trav += Number(e.cout) || 0; if (e.type === "sortie") sorties++; }
    }
    const total = trav + carbu + prime;
    return `<h2>Mon année ${an}</h2><div class="chiffres carte">
      <div><b>${nb(kmAn)} km</b><span>parcourus</span></div><div><b>${sorties}</b><span>sortie${sorties > 1 ? "s" : ""}</span></div>
      <div><b>${euros(trav) || "0 €"}</b><span>de travaux</span></div><div><b>${euros(carbu) || "0 €"}</b><span>de carburant</span></div>
      ${prime ? `<div><b>${euros(prime)}</b><span>d'assurance</span></div>` : ""}
      <div><b>${euros(total) || "0 €"}</b><span>au total${kmAn ? ` · ${n2(total / kmAn, 2)} €/km` : ""}</span></div></div>`;
  }

  // ---------- Export tableur (CSV lisible par Numbers et Excel) ----------
  async function exporterTableur(bouton) {
    const cel = (x) => { const s = x == null ? "" : String(x); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const num = (x) => x == null || x === "" ? "" : String(x).replace(".", ",");
    const lignes = [["Voiture", "Date", "Type", "Intitulé", "Kilométrage", "Coût (€)", "Garage", "Détail"].join(";")];
    for (const v of actifs("vehicules")) {
      for (const e of evenementsDe(v.id).slice().reverse()) lignes.push([v.nom, e.date, TYPES[e.type] || e.type, e.titre, e.km, num(e.cout), e.garage, e.description].map((x, i) => i === 5 ? x : cel(x)).join(";"));
      for (const p of v.pleins || []) lignes.push([v.nom, p.date, "Carburant", `Plein ${num(p.litres)} L${p.carburant ? " " + p.carburant : ""}`, p.km, num(p.prix), p.station, p.complet === false ? "partiel" : "complet"].map((x, i) => i === 5 ? x : cel(x)).join(";"));
      for (const p of v.pieces || []) lignes.push([v.nom, p.date, "Pièce", p.nom, "", num(p.prix), p.fournisseur, p.reference ? "Réf. " + p.reference : ""].map((x, i) => i === 5 ? x : cel(x)).join(";"));
    }
    const nom = `garage-${aujourdhui()}.csv`, f = new File(["﻿" + lignes.join("\r\n")], nom, { type: "text/csv" });
    try { if (navigator.canShare && navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: nom }); return; } } catch (e) { if (e.name === "AbortError") return; }
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(f), download: nom }); a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    if (bouton) bouton.textContent = "✓ Fichier créé";
  }

  // ---------- Écrans ----------
  function entete(titre, retour) {
    $("#titre").textContent = titre;
    const b = $("#retour");
    b.hidden = !retour;
    b.onclick = () => { location.hash = retour || ""; };
  }

  // =====================================================================
  //  Version 7 : entretien par modèle, hivernage, contrôle routier, galerie,
  //  pièces, carnet d'adresses, dépenses, calendrier, annuler, tablette…
  // =====================================================================

  // ---------- Carnets d'entretien par modèle (intervalles indicatifs, à ajuster) ----------
  const PLANS = {
    citroen_a: { nom: "Citroën 2CV / Méhari", ops: [
      { nom: "Vidange moteur", mots: "vidange|huile moteur|filtre [àa] huile", mois: 12, km: 5000 },
      { nom: "Graissage du train avant", mots: "graissage|graisser|rotule", mois: 6, km: 1500 },
      { nom: "Allumage (vis platinées, bougies)", mots: "allumage|platin|rupteur|bougie", mois: 24, km: 10000 },
      { nom: "Liquide de frein (LHM)", mots: "liquide de frein|lhm", mois: 24 },
      { nom: "Courroie", mots: "courroie", mois: 36 },
      { nom: "Pneus (âge)", mots: "pneu", mois: 72 } ] },
    porsche_air: { nom: "Porsche 911 à refroidissement par air", ops: [
      { nom: "Vidange moteur", mots: "vidange|huile moteur|filtre [àa] huile", mois: 12, km: 5000 },
      { nom: "Réglage des soupapes", mots: "soupape|culbuteur|jeu aux", mois: 24, km: 10000 },
      { nom: "Bougies et allumage", mots: "bougie|allumage", mois: 24, km: 10000 },
      { nom: "Liquide de frein", mots: "liquide de frein", mois: 24 },
      { nom: "Courroie de ventilateur", mots: "courroie", mois: 36 },
      { nom: "Pneus (âge)", mots: "pneu", mois: 72 } ] },
    vw_air: { nom: "Volkswagen Combi à refroidissement par air", ops: [
      { nom: "Vidange moteur", mots: "vidange|huile moteur|filtre [àa] huile", mois: 12, km: 5000 },
      { nom: "Réglage des culbuteurs", mots: "culbuteur|soupape|jeu aux", mois: 12, km: 5000 },
      { nom: "Allumage (vis platinées, bougies)", mots: "allumage|platin|rupteur|bougie", mois: 24, km: 10000 },
      { nom: "Liquide de frein", mots: "liquide de frein", mois: 24 },
      { nom: "Courroie", mots: "courroie", mois: 36 },
      { nom: "Pneus (âge)", mots: "pneu", mois: 72 } ] },
    standard: { nom: "Voiture ancienne (général)", ops: [
      { nom: "Vidange moteur", mots: "vidange|huile moteur|filtre [àa] huile", mois: 12, km: 5000 },
      { nom: "Liquide de frein", mots: "liquide de frein", mois: 24 },
      { nom: "Liquide de refroidissement", mots: "refroidissement|antigel", mois: 36 },
      { nom: "Courroie de distribution", mots: "distribution", mois: 60 },
      { nom: "Pneus (âge)", mots: "pneu", mois: 72 } ] },
  };
  function profilAuto(v) {
    const t = [v.marque, v.modele, v.nom].join(" ").toLocaleLowerCase("fr");
    if (/2 ?cv|m[ée]hari|dyane|\bami\b|deux chevaux/.test(t)) return "citroen_a";
    if (/porsche|\b91[12]\b/.test(t)) return "porsche_air";
    if (/combi|kombi|transporter|volkswagen|\bvw\b|coccinelle|\bcox\b/.test(t)) return "vw_air";
    return "standard";
  }
  const planDe = (v) => (Array.isArray(v.plan) && v.plan.length ? v.plan : PLANS[profilAuto(v)].ops);
  const isoDe = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  function suiviEntretien(v) {
    const ev = evenementsDe(v.id), kmAct = chiffres(v).km, auj = aujourdhui();
    return planDe(v).map((op) => {
      let re; try { re = new RegExp(op.mots, "i"); } catch { re = /$^/; }
      const d = ev.find((e) => re.test(`${e.titre || ""} ${e.description || ""}`));
      const r = { ...op, derniere: d || null, etat: "inconnu", prochaineDate: null, prochainKm: null };
      if (!d) return r;
      if (op.mois && d.date) { const x = jour(d.date); x.setMonth(x.getMonth() + Number(op.mois)); r.prochaineDate = isoDe(x); }
      if (op.km && d.km != null) r.prochainKm = Number(d.km) + Number(op.km);
      const retardDate = r.prochaineDate && r.prochaineDate <= auj;
      const retardKm = r.prochainKm && kmAct != null && kmAct >= r.prochainKm;
      const bientotDate = r.prochaineDate && joursAvant(r.prochaineDate) <= 45;
      const bientotKm = r.prochainKm && kmAct != null && r.prochainKm - kmAct <= 500;
      r.etat = retardDate || retardKm ? "a_faire" : bientotDate || bientotKm ? "bientot" : "ok";
      return r;
    });
  }

  // ---------- Hivernage ----------
  const HIVER = ["Plein d'essence fait (limite la condensation)", "Vidange faite avant l'hiver", "Batterie débranchée ou sur mainteneur de charge",
    "Pneus regonflés (+0,5 bar) ou voiture sur chandelles", "Frein à main desserré, vitesse engagée", "Intérieur nettoyé et sec, déshumidificateur",
    "Housse respirante", "Protection contre les rongeurs"];
  const PRINTEMPS = ["Batterie rebranchée et chargée", "Pression des pneus remise", "Niveaux vérifiés (huile, frein, refroidissement)",
    "Courroie et durites contrôlées", "Freins essayés à basse vitesse", "Éclairage et clignotants", "Court essai sur route"];
  function etatHivernage(v) {
    const ev = evenementsDe(v.id);
    const h = ev.find((e) => /hivernage/i.test(e.titre || "")), r = ev.find((e) => /remise en route/i.test(e.titre || ""));
    return h && (!r || (r.date || "") < (h.date || "")) ? h : null;
  }
  function ecranHivernage(vid) {
    const v = etat.vehicules.get(vid);
    if (!v || v.supprime) { location.hash = ""; return; }
    const enHiver = etatHivernage(v), liste = enHiver ? PRINTEMPS : HIVER;
    entete(enHiver ? "Remise en route" : "Mise en hivernage", `#v/${vid}`);
    vue.innerHTML = `<div class="bandeau">${enHiver ? `${esc(v.nom)} est en hivernage depuis le ${fr(enHiver.date)}. Voici la checklist de remise en route.` :
      `Checklist pour mettre ${esc(v.nom)} à l'abri pour l'hiver. Au printemps, l'appli vous proposera la remise en route.`}</div>
      <form id="f">${liste.map((x, i) => `<label class="case"><input type="checkbox" name="c${i}"> ${esc(x)}</label>`).join("")}
      <label>Remarques<textarea name="notes"></textarea></label>
      <label>Kilométrage<input name="km" type="number" inputmode="numeric"></label>
      <button class="btn plein">${enHiver ? "Enregistrer la remise en route" : "Enregistrer la mise en hivernage"}</button></form>`;
    $("#f").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target), faits = liste.filter((x, i) => fd.get("c" + i));
      await sauver("evenements", { id: nouvelId(), vehicule_id: vid, date: aujourdhui(), type: "entretien",
        titre: enHiver ? "Remise en route" : "Mise en hivernage", km: nombre(fd.get("km")), garage: "Moi-même", cout: null,
        description: [faits.length ? "Fait : " + faits.join(", ") : "", fd.get("notes").trim()].filter(Boolean).join(". ") || null });
      location.hash = "v/" + vid;
    };
  }

  // ---------- Kilométrage annuel autorisé par l'assurance ----------
  function kmCetteAnnee(v) {
    const an = aujourdhui().slice(0, 4), ev = [...evenementsDe(v.id), ...(v.pleins || [])].filter((e) => e.km != null && e.km !== "" && e.date);
    const dans = ev.filter((e) => e.date.startsWith(an)).map((e) => Number(e.km));
    if (!dans.length) return 0;
    const avant = ev.filter((e) => e.date < an).map((e) => Number(e.km));
    const depart = avant.length ? Math.max(...avant) : Math.min(...dans);
    return Math.max(0, Math.max(...dans) - depart);
  }

  // ---------- Écran Carnet d'entretien (personnalisable) ----------
  function ecranPlan(vid) {
    const v = etat.vehicules.get(vid);
    if (!v || v.supprime) { location.hash = ""; return; }
    entete("Carnet d'entretien", `#v/${vid}`);
    const ops = planDe(v).map((o) => ({ ...o })), profil = PLANS[profilAuto(v)];
    const rendu = () => {
      vue.innerHTML = `<p class="meta">Modèle reconnu : <b>${esc(profil.nom)}</b>. Intervalles indicatifs : ajustez-les selon votre garagiste ou la revue technique.
        Une opération est considérée comme faite quand une intervention contient l'un des mots-clés (séparés par |).</p>
        <form id="f">${ops.map((o, i) => `<div class="carte op"><div class="deux"><label>Opération<input name="nom${i}" value="${esc(o.nom)}"></label>
          <label>Mots-clés<input name="mots${i}" value="${esc(o.mots)}"></label></div>
          <div class="deux"><label>Tous les … mois<input name="mois${i}" type="number" inputmode="numeric" value="${o.mois ?? ""}"></label>
          <label>ou tous les … km<input name="km${i}" type="number" inputmode="numeric" value="${o.km ?? ""}"></label></div>
          <button type="button" class="btn danger petit" data-retirer="${i}">Retirer</button></div>`).join("")}
        <button type="button" class="btn second plein" id="ajout">+ Ajouter une opération</button>
        <button class="btn plein">Enregistrer le carnet</button>
        <button type="button" class="btn second plein" id="defaut">Revenir au carnet type ${esc(profil.nom)}</button></form>`;
      const lire = () => { const fd = new FormData($("#f")); ops.forEach((o, i) => { o.nom = fd.get("nom" + i).trim(); o.mots = fd.get("mots" + i).trim();
        o.mois = nombre(fd.get("mois" + i)); o.km = nombre(fd.get("km" + i)); }); };
      vue.querySelectorAll("[data-retirer]").forEach((b) => b.onclick = () => { lire(); ops.splice(Number(b.dataset.retirer), 1); rendu(); });
      $("#ajout").onclick = () => { lire(); ops.push({ nom: "", mots: "", mois: 12, km: null }); rendu(); };
      $("#defaut").onclick = async () => { if (!confirm("Remplacer par le carnet type ?")) return; await sauver("vehicules", { ...etat.vehicules.get(vid), plan: null }); location.hash = "v/" + vid; };
      $("#f").onsubmit = async (e) => { e.preventDefault(); lire();
        await sauver("vehicules", { ...etat.vehicules.get(vid), plan: ops.filter((o) => o.nom && o.mots) }); location.hash = "v/" + vid; };
    };
    rendu();
  }

  // ---------- Images de documents (chargées après l'affichage) ----------
  const urlsImages = [];
  async function chargerImages(zone) {
    for (const img of zone.querySelectorAll("img[data-doc]")) {
      const f = await lire("fichiers", img.dataset.doc);
      if (f && f.blob && f.blob.type.startsWith("image/")) { const u = URL.createObjectURL(f.blob); urlsImages.push(u); img.src = u; }
      else if (f && f.blob && !f.blob.type.startsWith("image/")) {
        // PDF : on dessine ses pages (toutes dans les annexes du dossier, la première ailleurs)
        const annexe = img.closest(".annexe");
        try {
          const urls = await pagesPDF(f.blob, annexe ? 20 : 1, annexe ? 1400 : 400);
          if (!urls.length) throw new Error("vide");
          urlsImages.push(...urls); img.src = urls[0];
          let avant = img;
          for (const u of urls.slice(1)) { const n = Object.assign(document.createElement("img"), { src: u, alt: img.alt }); n.style.marginTop = "8px"; avant.after(n); avant = n; }
        } catch { img.replaceWith(Object.assign(document.createElement("div"), { className: "vignette-vide", textContent: "PDF" })); }
      }
      else img.replaceWith(Object.assign(document.createElement("div"), { className: "vignette-vide", textContent: f ? "PDF" : "—" }));
    }
  }
  const libererImages = () => { urlsImages.splice(0).forEach((u) => URL.revokeObjectURL(u)); };

  // ---------- Mode contrôle routier ----------
  const dernierDoc = (vid, cats) => documentsDe(vid).find((d) => cats.includes(d.categorie));
  function ecranControle(vid) {
    const vs = actifs("vehicules");
    if (!vid && vs.length === 1) vid = vs[0].id;
    if (!vid) {
      entete("Contrôle routier", "#");
      vue.innerHTML = `<p class="meta">Quelle voiture conduisez-vous ?</p>${vs.map((v) => `<a class="carte" href="#controle/${v.id}"><h3>${esc(v.nom)}</h3>
        <div class="meta">${esc([v.marque, v.modele, v.immatriculation].filter(Boolean).join(" · "))}</div></a>`).join("") || `<p class="vide">Aucune voiture.</p>`}`;
      return;
    }
    const v = etat.vehicules.get(vid);
    if (!v) { location.hash = "controle"; return; }
    entete("Contrôle routier", vs.length > 1 ? "#controle" : "#");
    const ct = dernierDoc(vid, ["ct"]) || documentsDe(vid).find((d) => d.categorie === "doc_technique" && d.evenement_id && etat.evenements.get(d.evenement_id)?.type === "controle_technique");
    const blocs = [["Carte grise", dernierDoc(vid, ["carte_grise"])], ["Attestation d'assurance", dernierDoc(vid, ["assurance"])], ["Contrôle technique", ct]];
    vue.innerHTML = `<div class="controle-tete"><div class="immat">${esc(v.immatriculation || "Immatriculation ?")}</div>
      <div><b>${esc([v.marque, v.modele, v.annee].filter(Boolean).join(" ") || v.nom)}</b>
      <div class="meta">${v.assurance_echeance ? `Assurance jusqu'au ${fr(v.assurance_echeance)}` : ""}${v.ct_prochain ? ` · CT valable jusqu'au ${fr(v.ct_prochain)}` : ""}</div></div></div>
      ${blocs.map(([t, d]) => `<h2>${t}</h2>${d ? `<a href="#doc/${d.id}"><img class="grand-doc" data-doc="${d.id}" alt="${t}"></a>`
        : `<p class="vide">Pas encore de document. <a href="#v/${vid}/document">Ajouter</a></p>`}`).join("")}
      ${(v.memo || {}).pneus_av ? `<p class="meta">Pneus : ${esc(v.memo.pneus_av)} bar AV · ${esc(v.memo.pneus_ar || "?")} bar AR</p>` : ""}
      <div class="raccourcis"><a href="#v/${vid}/memo">🔧 Mémo technique</a><a href="#v/${vid}/depart">✅ Avant de partir</a></div>`;
    libererImages(); chargerImages(vue);
  }

  // ---------- Pièces et références ----------
  function ecranPieces(vid) {
    const v = etat.vehicules.get(vid);
    if (!v || v.supprime) { location.hash = ""; return; }
    entete("Pièces · " + v.nom, `#v/${vid}`);
    const pieces = (v.pieces || []).slice().sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    vue.innerHTML = `${pieces.map((p) => `<div class="carte"><div class="titre-garage"><b>${esc(p.nom)}</b>
      <button type="button" class="btn danger petit" data-sup="${p.id}">Supprimer</button></div>
      <div class="meta">${esc([p.reference ? "Réf. " + p.reference : "", p.fournisseur, euros(p.prix), fr(p.date)].filter(Boolean).join(" · "))}</div>
      ${p.notes ? `<div>${esc(p.notes)}</div>` : ""}</div>`).join("") || `<p class="vide">Aucune pièce enregistrée.</p>`}
      <h2>Ajouter une pièce</h2>
      <form id="f"><label>Pièce *<input name="nom" required placeholder="Pompe à eau"></label>
      <div class="deux"><label>Référence<input name="reference"></label><label>Fournisseur<input name="fournisseur"></label></div>
      <div class="deux"><label>Prix (€)<input name="prix" type="number" step="0.01" inputmode="decimal"></label><label>Date<input name="date" type="date" value="${aujourdhui()}"></label></div>
      <label>Notes (origine, refabrication, adaptation…)<textarea name="notes"></textarea></label>
      <button class="btn plein">Ajouter</button></form>`;
    $("#f").onsubmit = async (e) => {
      e.preventDefault(); const fd = new FormData(e.target);
      const p = { id: nouvelId(), nom: fd.get("nom").trim(), reference: fd.get("reference").trim(), fournisseur: fd.get("fournisseur").trim(),
        prix: nombre(fd.get("prix")), date: fd.get("date"), notes: fd.get("notes").trim() };
      const vv = etat.vehicules.get(vid); await sauver("vehicules", { ...vv, pieces: [...(vv.pieces || []), p] }); ecranPieces(vid);
    };
    vue.querySelectorAll("[data-sup]").forEach((b) => b.onclick = async () => {
      if (!confirm("Supprimer cette pièce ?")) return;
      const vv = etat.vehicules.get(vid); await sauver("vehicules", { ...vv, pieces: (vv.pieces || []).filter((p) => p.id !== b.dataset.sup) }); ecranPieces(vid);
    });
  }

  // ---------- Carnet d'adresses ----------
  let contacts = [];
  const TYPES_CONTACT = { garage: "Garage", fournisseur: "Fournisseur de pièces", club: "Club", expert: "Expert / assureur", autre: "Autre" };
  async function enregistrerContacts() { await ecrire("meta", contacts, "contacts"); await ecrire("meta", Date.now(), "contactsMaj"); planifierSynchro(); }
  function ecranContacts(editId) {
    entete("Carnet d'adresses", "#");
    const c = editId ? contacts.find((x) => x.id === editId) || {} : {};
    const tri = contacts.slice().sort((a, b) => (a.type || "").localeCompare(b.type || "") || (a.nom || "").localeCompare(b.nom || ""));
    vue.innerHTML = `${tri.map((x) => `<div class="carte"><div class="titre-garage"><b>${esc(x.nom)}</b><span class="tag">${esc(TYPES_CONTACT[x.type] || "")}</span></div>
      ${x.tel ? `<div><a href="tel:${esc(x.tel.replace(/\s/g, ""))}">${esc(x.tel)}</a></div>` : ""}
      ${x.email ? `<div><a href="mailto:${esc(x.email)}">${esc(x.email)}</a></div>` : ""}
      ${x.adresse ? `<div class="meta">${esc(x.adresse)}</div>` : ""}${x.notes ? `<div class="meta">${esc(x.notes)}</div>` : ""}
      <div class="actions"><button type="button" class="btn second petit" data-mod="${x.id}">Modifier</button>
      <button type="button" class="btn danger petit" data-sup="${x.id}">Supprimer</button></div></div>`).join("") || `<p class="vide">Aucun contact pour l'instant.</p>`}
      <h2>${editId ? "Modifier le contact" : "Ajouter un contact"}</h2>
      <form id="f"><label>Nom *<input name="nom" required value="${esc(c.nom)}"></label>
      <label>Type<select name="type">${Object.entries(TYPES_CONTACT).map(([k, l]) => `<option value="${k}" ${k === c.type ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <div class="deux"><label>Téléphone<input name="tel" type="tel" value="${esc(c.tel)}"></label><label>E-mail<input name="email" type="email" value="${esc(c.email)}"></label></div>
      <label>Adresse<input name="adresse" value="${esc(c.adresse)}"></label>
      <label>Notes (spécialité, voitures concernées…)<textarea name="notes">${esc(c.notes)}</textarea></label>
      <button class="btn plein">${editId ? "Enregistrer" : "Ajouter"}</button></form>`;
    $("#f").onsubmit = async (e) => {
      e.preventDefault(); const fd = new FormData(e.target);
      const n = { id: editId || nouvelId(), nom: fd.get("nom").trim(), type: fd.get("type"), tel: fd.get("tel").trim(), email: fd.get("email").trim(),
        adresse: fd.get("adresse").trim(), notes: fd.get("notes").trim() };
      contacts = editId ? contacts.map((x) => (x.id === editId ? n : x)) : [...contacts, n];
      await enregistrerContacts(); ecranContacts();
    };
    vue.querySelectorAll("[data-mod]").forEach((b) => b.onclick = () => { ecranContacts(b.dataset.mod); scrollTo(0, document.body.scrollHeight); });
    vue.querySelectorAll("[data-sup]").forEach((b) => b.onclick = async () => {
      if (!confirm("Supprimer ce contact ?")) return; contacts = contacts.filter((x) => x.id !== b.dataset.sup); await enregistrerContacts(); ecranContacts();
    });
  }

  // ---------- Dépenses et valeur ----------
  function ecranDepenses() {
    entete("Dépenses", "#");
    const vs = actifs("vehicules"), parAn = {};
    for (const e of actifs("evenements")) if (e.cout && e.date && etat.vehicules.get(e.vehicule_id) && !etat.vehicules.get(e.vehicule_id).supprime) {
      const an = e.date.slice(0, 4); parAn[an] = parAn[an] || {}; parAn[an][e.vehicule_id] = (parAn[an][e.vehicule_id] || 0) + Number(e.cout);
    }
    const ans = Object.keys(parAn).sort().reverse(), totalAn = (an) => Object.values(parAn[an]).reduce((s, x) => s + x, 0);
    const max = Math.max(1, ...ans.map(totalAn));
    const lignesVoiture = vs.map((v) => {
      const c = chiffres(v), ev = evenementsDe(v.id).filter((e) => e.km != null).map((e) => Number(e.km));
      const kmDepart = v.km_achat != null ? Number(v.km_achat) : ev.length ? Math.min(...ev) : null;
      const parcourus = c.km != null && kmDepart != null ? c.km - kmDepart : null;
      const parKm = parcourus > 0 ? c.depenses / parcourus : null;
      return `<div class="carte"><h3>${esc(v.nom)}</h3><div class="chiffres">
        <div><b>${euros(c.depenses) || "0 €"}</b><span>travaux</span></div>
        <div><b>${euros(v.prix_achat) || "—"}</b><span>achat</span></div>
        <div><b>${euros(c.total) || "0 €"}</b><span>investi au total</span></div>
        <div><b>${euros(v.valeur_agreee) || "—"}</b><span>valeur agréée</span></div>
        <div><b>${parKm != null ? parKm.toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " €" : "—"}</b><span>de travaux par km</span></div></div>
        ${v.valeur_agreee && c.total ? `<p class="meta">${c.total > v.valeur_agreee ? "Vous avez investi plus que la valeur agréée : pensez à la faire réévaluer par votre assureur." : "La valeur agréée couvre ce que vous avez investi."}</p>` : ""}</div>`;
    }).join("");
    vue.innerHTML = `<h2>Par année</h2>${ans.map((an) => `<div class="barre-ligne"><span class="date">${an}</span>
      <div class="barre"><div style="width:${Math.round(totalAn(an) / max * 100)}%"></div></div><b>${euros(totalAn(an))}</b></div>
      <div class="meta detail-an">${Object.entries(parAn[an]).map(([vid, x]) => `${esc(etat.vehicules.get(vid)?.nom || "?")} : ${euros(x)}`).join(" · ")}</div>`).join("")
      || `<p class="vide">Aucune dépense enregistrée.</p>`}
      <h2>Par voiture</h2>${lignesVoiture || `<p class="vide">Aucune voiture.</p>`}
      <h2>Par type de travaux</h2>${(() => { const t = {};
        for (const e of actifs("evenements")) if (e.cout && etat.vehicules.get(e.vehicule_id) && !etat.vehicules.get(e.vehicule_id).supprime) t[e.type] = (t[e.type] || 0) + Number(e.cout);
        const m = Math.max(1, ...Object.values(t));
        return Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k, x]) => `<div class="barre-ligne"><span class="date">${esc(TYPES[k] || k)}</span>
          <div class="barre"><div style="width:${Math.round(x / m * 100)}%"></div></div><b>${euros(x)}</b></div>`).join("") || `<p class="vide">—</p>`; })()}
      <h2>Carburant</h2>${vs.map((v) => { const s = statsCarburant(v); return s.pleins.length ? `<div class="ligne-fiche"><span><b>${esc(v.nom)}</b>
        <span class="meta" style="display:block">${s.conso ? n2(s.conso) + " L/100 km · " : ""}${euros(s.anneeEuros) || "0 €"} cette année</span></span><b>${euros(s.totPrix)}</b></div>` : ""; }).join("")
        || `<p class="vide">Notez vos pleins dans le « Carnet de bord » de chaque voiture.</p>`}
      <div class="actions"><button class="btn second plein" id="csv">Exporter pour Numbers ou Excel (CSV)</button></div>
      <p class="meta">Toutes les interventions, pleins et pièces, une ligne par élément.</p>`;
    $("#csv").onclick = (e) => exporterTableur(e.target);
  }

  // ---------- Calendrier (.ics) ----------
  function fichierCalendrier(liste) {
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Garage//FR", "CALSCALE:GREGORIAN"];
    const echap = (s) => String(s).replace(/[\\,;]/g, (c) => "\\" + c).replace(/\n/g, "\\n");
    for (const e of liste) {
      const d = e.date.replace(/-/g, ""), f = new Date(jour(e.date)); f.setDate(f.getDate() + 1);
      ics.push("BEGIN:VEVENT", `UID:${e.cle}@garage`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
        `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${isoDe(f).replace(/-/g, "")}`, `SUMMARY:${echap(e.titre)}`,
        "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${echap(e.titre)}`, "TRIGGER:PT9H", "END:VALARM", "END:VEVENT");
    }
    ics.push("END:VCALENDAR");
    return new File([ics.join("\r\n")], "echeances-garage.ics", { type: "text/calendar" });
  }

  // ---------- Annuler une suppression ----------
  let annulable = null, minuterieAnnuler = null;
  async function supprimerAvecAnnulation(table, ids, libelle) {
    const lot = [];
    for (const id of ids) {
      const o = etat[table].get(id); if (!o) continue;
      lot.push([table, { ...o }]);
      if (table === "vehicules") {
        for (const e of actifs("evenements").filter((e) => e.vehicule_id === id)) lot.push(["evenements", { ...e }]);
        for (const d of actifs("documents").filter((d) => d.vehicule_id === id)) lot.push(["documents", { ...d }]);
      }
    }
    const fichiers = {};
    for (const [t, o] of lot) if (t === "documents") { const f = await lire("fichiers", o.id); if (f) fichiers[o.id] = f; }
    for (const id of ids) await supprimer(table, id);
    annulable = { lot, fichiers };
    montrerAnnuler(libelle);
  }
  function montrerAnnuler(libelle) {
    $("#toast")?.remove(); clearTimeout(minuterieAnnuler);
    const t = document.createElement("div"); t.id = "toast"; t.className = "toast";
    const s = document.createElement("span"); s.textContent = libelle;
    const b = document.createElement("button"); b.className = "btn"; b.textContent = "Annuler";
    b.onclick = async () => {
      if (!annulable) return; const { lot, fichiers } = annulable; annulable = null; t.remove();
      for (const [tb, o] of lot) await sauver(tb, { ...o, supprime: 0 });
      for (const [id, f] of Object.entries(fichiers)) await ecrire("fichiers", f, id);
      rendre();
    };
    t.append(s, b); document.body.append(t);
    minuterieAnnuler = setTimeout(() => { t.remove(); annulable = null; }, 10000);
  }

  // ---------- Garages appris ----------
  let garagesConnus = {};
  const cleGarage = (g) => String(g || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\b(garage|sarl|sas|eurl|sa|ets|etablissements|auto|autos|automobiles?)\b/g, "").replace(/[^a-z0-9]/g, "").slice(0, 24);
  async function apprendreGarage(garage, vid) {
    const k = cleGarage(garage); if (k.length < 3 || !vid) return;
    garagesConnus[k] = garagesConnus[k] || {}; garagesConnus[k][vid] = (garagesConnus[k][vid] || 0) + 1;
    await ecrire("meta", garagesConnus, "garagesConnus");
  }
  function voitureDuGarage(garage) {
    const m = garagesConnus[cleGarage(garage)]; if (!m) return "";
    const [vid] = Object.entries(m).filter(([id]) => etat.vehicules.get(id) && !etat.vehicules.get(id).supprime).sort((a, b) => b[1] - a[1])[0] || [];
    return vid || "";
  }

  // ---------- Doublons ----------
  function doublonDe(c) {
    if (!c.date || c.cout == null) return null;
    return actifs("evenements").find((e) => e.date === c.date && e.cout != null && Math.abs(Number(e.cout) - Number(c.cout)) < 0.01) || null;
  }

  let modeGestion = false;
  function ecranAccueil() {
    entete("Mes anciennes", null);
    const vs = actifs("vehicules").sort((a, b) => (a.annee || 0) - (b.annee || 0));
    const al = alertes();
    const nR = echeances().length;
    vue.innerHTML = `<div class="accueil-haut">
      ${nbAValider ? `<a class="bandeau lien-bandeau" href="#valider"><b>${nbAValider} document${nbAValider > 1 ? "s" : ""} à valider</b><span>›</span></a>` : ""}
      <div class="actions trois"><a class="btn" href="#importer">Importer des documents</a>
      <a class="btn second" href="#rappels">Rappels${nR ? ` (${nR})` : ""}</a></div>
      <div class="raccourcis"><a href="#controle">Contrôle routier</a><a href="#depenses">Dépenses</a><a href="#contacts">Carnet d'adresses</a></div>
      ${actifs("vehicules").length && (!derniereSauvegarde || Date.now() - derniereSauvegarde > 7 * 86400000) ? `<div class="bandeau lien-bandeau"><span>Pensez à sauvegarder vos données.</span>
        <button type="button" class="btn petit" id="sauverVite">Sauvegarder maintenant</button></div>` : ""}
      <form id="fRech"><input id="chercher" type="search" placeholder="Rechercher : embrayage, Dupont…" aria-label="Rechercher"></form>
      ${vs.length ? `<div class="titre-garage"><h2>À surveiller</h2><a class="btn second petit" href="#surveillance">Modifier</a></div>
        ${al.map((a) => ligneAlerte(a)).join("") || `<p class="vide">Rien à surveiller pour l'instant.</p>`}` : ""}
      ${bilanAnnee()}
      </div><div class="titre-garage"><h2>Le garage</h2>
      ${vs.length ? `<button type="button" class="btn second petit" id="gerer">${modeGestion ? "Annuler" : "Gérer"}</button>` : ""}</div>
      ${modeGestion ? `<div class="bandeau">Cochez les voitures à supprimer, puis touchez « Supprimer ». Leurs interventions et documents seront aussi effacés.</div>` : ""}
      <div class="grille-voitures">
      ${vs.map((v) => { const c = chiffres(v); return modeGestion ? `<label class="carte choix-voiture"><input type="checkbox" name="sup" value="${v.id}">
        <span><b>${esc(v.nom)}</b><span class="meta" style="display:block">${esc([v.marque, v.modele, v.annee, v.immatriculation].filter(Boolean).join(" · "))}</span>
        <span class="meta" style="display:block">${c.nbDocs} document${c.nbDocs > 1 ? "s" : ""}</span></span></label>` : `<a class="carte" href="#v/${v.id}">
        ${photoDe(v) ? `<img class="photo-voiture" data-doc="${photoDe(v)}" alt="">` : ""}
        <h3>${esc(v.nom)}${etatHivernage(v) ? ` <span class="tag">En hivernage</span>` : ""}</h3><div class="meta">${esc([v.marque, v.modele, v.annee].filter(Boolean).join(" "))}
        ${v.immatriculation ? " · " + esc(v.immatriculation) : ""}</div>
        <div class="chiffres"><div><b>${km(c.km) || "—"}</b><span>compteur</span></div>
        <div><b>${euros(c.depenses) || "0 €"}</b><span>travaux</span></div>
        <div><b>${c.nbDocs}</b><span>documents</span></div></div></a>`; }).join("")
        || `<p class="vide">Aucune voiture pour l'instant. Ajoutez la première.</p>`}</div>
      ${modeGestion ? `<div class="actions"><button type="button" class="btn danger plein" id="supSel">Supprimer les voitures cochées</button></div>` : ""}
      <div class="actions"><a class="btn plein" href="#nouveau">+ Ajouter un véhicule</a>
      <a class="btn second plein" href="#sauvegarde">Sauvegarde et restauration</a></div>
      <p class="meta">Vos données restent uniquement dans ce téléphone : l'appli n'a pas le droit d'envoyer quoi que ce soit sur Internet.</p>
      <p class="meta version">Garage · version ${VERSION_APPLI} du ${DATE_VERSION}</p>`;
    if ($("#gerer")) $("#gerer").onclick = () => { modeGestion = !modeGestion; ecranAccueil(); };
    if ($("#supSel")) $("#supSel").onclick = async () => {
      const ids = [...vue.querySelectorAll("input[name=sup]:checked")].map((c) => c.value);
      if (!ids.length) { alert("Cochez d'abord les voitures à supprimer."); return; }
      if (!confirm(`Supprimer ${ids.length} voiture${ids.length > 1 ? "s" : ""}, avec leurs interventions et documents ?`)) return;
      await supprimerAvecAnnulation("vehicules", ids, `${ids.length} voiture${ids.length > 1 ? "s" : ""} supprimée${ids.length > 1 ? "s" : ""}`);
      modeGestion = false; ecranAccueil();
    };
    libererImages(); chargerImages(vue);
    if ($("#sauverVite")) $("#sauverVite").onclick = (e) => exporter(e.currentTarget);
    $("#fRech").onsubmit = (e) => { e.preventDefault(); const q = $("#chercher").value.trim(); if (q) location.hash = "recherche/" + encodeURIComponent(q); };
  }

  function ecranVehicule(vid) {
    const v = etat.vehicules.get(vid);
    if (!v || v.supprime) { location.hash = ""; return; }
    entete(v.nom, "#");
    const c = chiffres(v), ev = evenementsDe(vid), docs = documentsDe(vid);
    const al = alertes().filter((a) => a.v.id === vid);
    const ident = [["Modèle", [v.marque, v.modele, v.annee].filter(Boolean).join(" ")], ["Immatriculation", v.immatriculation], ["Mise en circulation", fr(v.date_mec)], ["Couleur", v.couleur],
      ["Puissance fiscale", v.puissance_fiscale ? v.puissance_fiscale + " CV" : ""],
      ["Châssis", v.vin], ["Moteur", v.numero_moteur ? `${v.numero_moteur} ${v.moteur_origine ? "(d'origine)" : "(non d'origine)"}` : ""],
      ["Carte grise", v.carte_grise_collection ? "Collection" : "Normale"], ["Achetée le", fr(v.date_achat)],
      ["Km à l'achat", km(v.km_achat)], ["Prix d'achat", euros(v.prix_achat)], ["Prochain CT", fr(v.ct_prochain)],
      ["Assurance", [v.assureur, fr(v.assurance_echeance), euros(v.valeur_agreee)].filter(Boolean).join(" · ")]]
      .filter(([, x]) => x);
    vue.innerHTML = `
      <label class="photo-tete">${photoDe(v) ? `<img class="photo-voiture grande" data-doc="${photoDe(v)}" alt="Photo de ${esc(v.nom)}">`
        : `<span class="photo-vide">+ Ajouter une photo de la voiture</span>`}
        <span class="changer-photo">${photoDe(v) ? "Changer la photo" : ""}</span>
        <input type="file" id="photoVoiture" accept="image/*" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <div class="chiffres"><div><b>${km(c.km) || "—"}</b><span>compteur</span></div>
      <div><b>${euros(c.depenses) || "0 €"}</b><span>travaux</span></div>
      <div><b>${euros(c.total) || "0 €"}</b><span>investi au total</span></div>
      ${v.valeur_agreee ? `<div><b>${euros(v.valeur_agreee)}</b><span>valeur agréée</span></div>` : ""}
      ${ageVoiture(v) ? `<div><b>${ageVoiture(v).ans} ans</b><span>d'âge</span></div>` : ""}
      ${v.km_max_annuel ? `<div><b>${nb(kmCetteAnnee(v))} / ${nb(v.km_max_annuel)}</b><span>km cette année</span></div>` : ""}</div>
      ${bandeauAge(v)}
      ${etatHivernage(v) ? `<div class="bandeau">En hivernage depuis le ${fr(etatHivernage(v).date)}.</div>` : ""}
      ${al.map((a) => ligneAlerte(a, false)).join("")}
      <a class="lien-petit" href="#surveillance/${vid}">${(v.surveillance || []).length ? `Éléments à surveiller (${v.surveillance.length})` : "+ Ajouter un élément à surveiller"}</a>
      <div class="actions"><a class="btn" href="#v/${vid}/intervention">+ Intervention</a>
      <a class="btn second" href="#v/${vid}/document">+ Document</a>
      <label class="btn second" style="position:relative">+ Photos<input type="file" id="ajPhotos" multiple accept="image/*" style="position:absolute;inset:0;opacity:0;min-height:0"></label></div>
      <div class="raccourcis"><a href="#controle/${vid}">Contrôle routier</a><a href="#v/${vid}/hivernage">${etatHivernage(v) ? "Remise en route" : "Hivernage"}</a>
      <a href="#v/${vid}/pieces">Pièces (${(v.pieces || []).length})</a><a href="#v/${vid}/dossier">Dossier de vente</a>
      <a href="#v/${vid}/bord">⛽ Carnet de bord</a><a href="#v/${vid}/memo">🔧 Mémo technique</a><a href="#v/${vid}/depart">✅ Avant de partir</a>
      <a href="#v/${vid}/courses">🛒 À acheter${(v.courses || []).length ? ` (${v.courses.length})` : ""}</a><a href="#v/${vid}/bon">📝 Bon pour le garage</a><a href="#v/${vid}/annonce">🏷️ Annonce de vente</a></div>
      <div class="colonnes"><section><h2>Chronologie</h2>
      ${ev.length ? `<ul class="frise">${ev.map((e) => {
        const dj = docs.filter((d) => d.evenement_id === e.id);
        return `<li><span class="date">${fr(e.date)}</span><span class="tag">${esc(TYPES[e.type] || e.type)}</span>
        <div><b>${esc(e.titre)}</b></div>${e.description ? `<div style="white-space:pre-line">${esc(e.description)}</div>` : ""}
        <div class="meta">${[km(e.km), esc(e.garage), euros(e.cout)].filter(Boolean).join(" · ")}
        ${dj.map((d) => ` · <a href="#doc/${d.id}">${esc(d.titre)}</a>`).join("")}
        · <a href="#" data-sup-evt="${e.id}" style="color:var(--urgent)">supprimer</a></div></li>`; }).join("")}</ul>`
        : `<p class="vide">Aucune intervention enregistrée.</p>`}</section>
      <section><h2>Carnet d'entretien</h2>
      ${suiviEntretien(v).map((op) => `<div class="ligne-op ${op.etat}"><span><b>${esc(op.nom)}</b><br><span class="meta">${op.derniere
        ? `Dernière : ${fr(op.derniere.date)}${op.derniere.km != null ? " · " + km(op.derniere.km) : ""}` : "Jamais enregistrée"}${op.prochaineDate || op.prochainKm
        ? ` · Prochaine : ${[op.prochaineDate ? fr(op.prochaineDate) : "", op.prochainKm ? km(op.prochainKm) : ""].filter(Boolean).join(" ou ")}` : ""}</span></span>
        <span class="etat">${{ a_faire: "À faire", bientot: "Bientôt", ok: "OK", inconnu: "?" }[op.etat]}</span></div>`).join("")}
      <a class="lien-petit" href="#v/${vid}/plan">Personnaliser le carnet</a>
      ${docs.some((d) => d.categorie === "photo") ? `<h2>Photos</h2><div class="galerie">${docs.filter((d) => d.categorie === "photo").slice(0, 12)
        .map((d) => `<a href="#doc/${d.id}"><img data-doc="${d.id}" alt="${esc(d.titre)}"></a>`).join("")}</div>` : ""}
      <h2>Documents (${docs.filter((d) => d.categorie !== "photo").length})</h2>
      ${docs.filter((d) => d.categorie !== "photo").map((d) => `<a class="doc" href="#doc/${d.id}"><span>${esc(d.titre)}<br><span class="meta">${esc(CATS[d.categorie] || "")} ${fr(d.date)}</span></span><span class="meta">›</span></a>`).join("")
        || `<p class="vide">Aucun document.</p>`}
      <h2>Identité</h2><table>${ident.map(([k, x]) => `<tr><th>${k}</th><td>${esc(x)}</td></tr>`).join("")}</table>
      ${v.notes ? `<p>${esc(v.notes)}</p>` : ""}
      <div class="actions"><a class="btn second plein" href="#v/${vid}/modifier">Modifier la fiche</a></div></section></div>`;
    const zone = vue;
    libererImages(); chargerImages(zone);
    $("#photoVoiture").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const d = await ajouterFichier(vid, f, { categorie: "photo", titre: "Photo de la voiture", date: aujourdhui() });
      await sauver("vehicules", { ...etat.vehicules.get(vid), photo_doc: d.id }); rendre();
    };
    $("#ajPhotos").onchange = async (e) => {
      for (const f of e.target.files) await ajouterFichier(vid, f, { categorie: "photo", titre: "Photo", date: aujourdhui() });
      rendre();
    };
    zone.querySelectorAll("[data-sup-evt]").forEach((a) => a.onclick = async (e) => {
      e.preventDefault();
      await supprimerAvecAnnulation("evenements", [a.dataset.supEvt], "Intervention supprimée"); rendre();
    });
  }

  const CHAMPS_V = [["nom", "Nom / surnom *", "text"], ["marque", "Marque", "text"], ["modele", "Modèle", "text"],
    ["annee", "Année", "number"], ["date_mec", "Première mise en circulation", "date"], ["couleur", "Couleur", "text"],
    ["puissance_fiscale", "Puissance fiscale (CV)", "number"], ["immatriculation", "Immatriculation", "text"], ["vin", "N° de châssis", "text"],
    ["numero_moteur", "N° moteur", "text"], ["date_achat", "Date d'achat", "date"], ["km_achat", "Km à l'achat", "number"],
    ["prix_achat", "Prix d'achat (€)", "number"], ["ct_prochain", "Prochain contrôle technique", "date"],
    ["assureur", "Assureur", "text"], ["assurance_echeance", "Échéance assurance", "date"], ["valeur_agreee", "Valeur agréée (€)", "number"], ["prime_assurance", "Prime d'assurance annuelle (€)", "number"],
    ["km_max_annuel", "Kilométrage annuel autorisé par l'assurance", "number"]];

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
        await supprimerAvecAnnulation("vehicules", [vid], `« ${v.nom} » supprimée`); location.hash = "";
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
      nom_origine: nomOrig, type_mime: blob.type || fichier.type || null, taille: blob.size, texte: meta.texte || null };
    await ecrire("fichiers", { blob }, d.id);
    await sauver("documents", d);
    return d;
  }
  // Photo de la voiture : celle choisie, sinon la première de sa galerie
  function photoDe(v) {
    const d = v.photo_doc && etat.documents.get(v.photo_doc);
    if (d && !d.supprime) return d.id;
    const p = documentsDe(v.id).find((x) => x.categorie === "photo");
    return p ? p.id : null;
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
      <p class="meta" id="lecture" aria-live="polite">Choisissez la facture : l'appli lit son texte et remplit les champs.</p>
      <div id="lignesLues"></div>
      <button class="btn plein">Enregistrer</button></form>`;
    let lignes = [];
    // Facture choisie : lecture du texte et remplissage des champs, à vérifier avant d'enregistrer
    $("#f").fichier.onchange = async (e) => {
      const fi = e.target.files[0], f = $("#f"), msg = $("#lecture"); if (!fi) return;
      const bouton = f.querySelector("button.btn.plein"); bouton.disabled = true;
      msg.textContent = "Lecture du texte…";
      const texte = await lireTexte(fi, pourcent(msg));
      bouton.disabled = false;
      if (!texte) { msg.textContent = "Aucun texte trouvé sur ce document : remplissez les champs vous-même."; return; }
      const c = preparer({ texte });
      if (c.date) f.date.value = c.date;
      if (c.type && TYPES[c.type]) f.type.value = c.type;
      if (c.titre) f.titre.value = c.titre;
      if (c.description) f.description.value = c.description;
      if (c.km != null) f.km.value = c.km;
      if (c.cout != null) f.cout.value = c.cout;
      if (c.garage) f.garage.value = c.garage;
      lignes = c.lignes || [];
      $("#lignesLues").innerHTML = lignes.length ? `<details class="pieces-facture" open><summary><b>${lignes.length} lignes lues sur la facture</b> · cochez les pièces à ranger dans « Pièces »</summary>
        ${lignes.map((l, j) => `<label class="ligne-fiche"><input type="checkbox" name="piece" value="${j}" ${l.piece ? "checked" : ""}>
        <span>${esc(l.nom)}${l.qte && l.qte !== 1 ? ` ×${esc(String(l.qte).replace(".", ","))}` : ""}</span><span class="meta">${l.total != null ? euros(l.total) : ""}</span></label>`).join("")}</details>` : "";
      f.querySelector("textarea").rows = 8;
      msg.textContent = "✓ Champs remplis d'après la facture : vérifiez-les avant d'enregistrer.";
      e.target.texteLu = texte;
    };
    $("#f").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target), bouton = e.target.querySelector("button");
      bouton.disabled = true; bouton.textContent = "Enregistrement…";
      const evt = { id: nouvelId(), vehicule_id: vid, date: fd.get("date"), type: fd.get("type"),
        titre: fd.get("titre").trim(), description: fd.get("description").trim() || null,
        km: nombre(fd.get("km")), cout: nombre(fd.get("cout")), garage: fd.get("garage").trim() || null,
        lignes: lignes.length ? lignes : undefined };
      await sauver("evenements", evt);
      const choisies = fd.getAll("piece").map(Number).map((j) => lignes[j]).filter(Boolean);
      if (choisies.length) {
        const vv = etat.vehicules.get(vid);
        await sauver("vehicules", { ...vv, pieces: [...(vv.pieces || []), ...choisies.map((l) => ({ id: nouvelId(), nom: l.nom, reference: "",
          fournisseur: evt.garage || "", prix: l.total, date: evt.date, evenement_id: evt.id,
          notes: `${l.qte && l.qte !== 1 ? "Quantité " + String(l.qte).replace(".", ",") + " · " : ""}Facture du ${fr(evt.date)}` }))] });
      }
      const f = fd.get("fichier");
      if (f && f.size) await ajouterFichier(vid, f, { evenement_id: evt.id, titre: "Facture — " + evt.titre, date: evt.date, texte: e.target.fichier.texteLu });
      if (evt.garage) await apprendreGarage(evt.garage, vid);
      location.hash = "v/" + vid;
    };
  }

  // Documents liés à une voiture : anciennes factures, historique, ancien propriétaire, expertise…
  // Le texte de chaque document est lu dans l'iPhone : catégorie, date et titre proposés, texte cherchable.
  function categorieDuTexte(t, a) {
    const T = String(t || "").toUpperCase();
    if (/F\.?F\.?V\.?E|F[ÉE]D[ÉE]RATION FRAN[ÇC]AISE DES V[ÉE]HICULES D.?[ÉE]POQUE/.test(T)) return "ffve";
    if (/RAPPORT D.?EXPERTISE|EXPERT(ISE)? AUTOMOBILE|VALEUR AGR[ÉE]{1,2}E/.test(T)) return "expertise";
    if (/HISTORIQUE|ANCIEN PROPRI[ÉE]TAIRE|CERTIFICAT DE CESSION|CARNET D.?ENTRETIEN|CARNET DE BORD/.test(T)) return "historique";
    if (/REVUE TECHNIQUE|MANUEL D.?ATELIER|NOTICE D.?ENTRETIEN|CATALOGUE DE PI[ÈE]CES/.test(T)) return "doc_technique";
    return { facture: /FACTURE|TOTAL|TTC|MONTANT/.test(T) ? "facture" : "autre", controle_technique: "ct", carte_grise: "carte_grise", assurance: "assurance" }[a.type_document] || "autre";
  }
  function ecranDocument(vid) {
    const v = etat.vehicules.get(vid);
    if (!v) { location.hash = ""; return; }
    entete("Documents", `#v/${vid}`);
    const ev = evenementsDe(vid);
    vue.innerHTML = `<p class="meta">Anciennes factures, historique, documents de l'ancien propriétaire, expertise, revue technique…
      Vous pouvez en choisir plusieurs : l'appli lit leur texte (dans l'iPhone, sans Internet), propose la catégorie, la date et le titre,
      et le texte devient cherchable depuis l'accueil.</p>
      <form id="f">
      <label>Fichiers ou photos *<input type="file" name="fichier" multiple accept="image/*,application/pdf" required></label>
      <label>Catégorie<select name="categorie"><option value="auto" selected>Automatique, d'après le texte</option>
        ${Object.entries(CATS).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
      <label>Titre (facultatif)<input name="titre" placeholder="ex. : Historique de l'ancien propriétaire"></label>
      <label>Date (facultatif)<input type="date" name="date"></label>
      <label>Lier à l'intervention<select name="evenement_id"><option value="">—</option>
        ${ev.map((e) => `<option value="${e.id}">${fr(e.date)} ${esc(e.titre)}</option>`).join("")}</select></label>
      <label class="case"><input type="checkbox" name="chrono" checked> Factures : ajouter aussi l'intervention à la chronologie, avec ses lignes et ses pièces (vous vérifiez avant)</label>
      <label class="case"><input type="checkbox" name="lire" checked> Lire le texte des documents</label>
      <p class="meta" id="lecture" aria-live="polite"></p>
      <button class="btn plein">Enregistrer</button></form>`;
    $("#f").onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target), bouton = e.target.querySelector("button"), msg = $("#lecture");
      const fichiers = fd.getAll("fichier").filter((x) => x && x.size);
      if (!fichiers.length) return;
      bouton.disabled = true; bouton.textContent = "Enregistrement…";
      let aValider = 0;
      for (const [i, fi] of fichiers.entries()) {
        const avant = fichiers.length > 1 ? `Document ${i + 1} sur ${fichiers.length} : lecture du texte` : "Lecture du texte";
        msg.textContent = avant + "…";
        const texte = fd.get("lire") ? await lireTexte(fi, pourcent(msg, avant)) : "";
        const a = analyserTexte(texte);
        const cat = fd.get("categorie") === "auto" ? (texte ? categorieDuTexte(texte, a) : "autre") : fd.get("categorie");
        if (cat === "facture" && fd.get("chrono") && !fd.get("evenement_id")) {
          const blob = fi.type === "application/pdf" ? fi : await compresser(fi);
          await ecrire("aimporter", { id: nouvelId(), nom: fi.name, blob, texte, recu: Date.now(), lu_v: VERSION_APPLI,
            champs: { ...preparer({ texte }), vehicule_id: vid, lu_ocr: !!texte } });
          aValider++; continue;
        }
        const titreSaisi = fd.get("titre").trim();
        const titre = titreSaisi ? titreSaisi + (fichiers.length > 1 ? ` (${i + 1})` : "")
          : [CATS[cat], cat === "facture" ? a.garage : ""].filter(Boolean).join(" — ") + (a.date ? ` du ${fr(a.date)}` : "");
        await ajouterFichier(vid, fi, { categorie: cat, titre, date: fd.get("date") || a.date || null, evenement_id: fd.get("evenement_id"), texte });
      }
      if (aValider) { await compterAValider(); location.hash = "valider"; } else location.hash = "v/" + vid;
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
    setTimeout(() => { const b = $("#relire"); if (b) b.onclick = async () => {
      b.disabled = true;
      const texte = (await lireTexte(f.blob, pourcent(b))) || d.texte || "";
      await ecrire("aimporter", { id: nouvelId(), nom: d.nom_origine || d.titre, blob: f.blob, texte, remplace: d.id,
        champs: { ...preparer({ texte }), vehicule_id: d.vehicule_id, lu_ocr: !!texte }, recu: Date.now(), lu_v: VERSION_APPLI });
      await compterAValider(); location.hash = "valider";
    }; }, 0);
    vue.innerHTML = `<p class="meta">${esc(CATS[d.categorie] || "")} ${fr(d.date)} ${d.taille ? "· " + Math.ceil(d.taille / 1024) + " Ko" : ""}</p>
      <div class="apercu">${!f ? `<p class="vide">Fichier absent de ce téléphone (restaurez une sauvegarde qui le contient).</p>`
        : image ? `<img src="${urlApercu}" alt="${esc(d.titre)}">` : `<div id="pagesPdf"><p class="meta">Affichage du PDF…</p></div>`}</div>
      <div class="actions">${f ? `<a class="btn second" href="${urlApercu}" target="_blank" rel="noopener">Ouvrir en plein écran</a>
        <button class="btn" id="relire">Relire ce document</button>` : ""}
      <button class="btn danger" id="sup">Supprimer</button></div>
      ${d.texte ? `<details><summary class="meta">Texte lu sur le document</summary><pre class="texte-lu" style="max-height:none">${esc(d.texte)}</pre></details>` : ""}`;
    if (f && !image) pagesPDF(f.blob, 30, 1400).then((urls) => {
      const z = $("#pagesPdf"); if (!z) { urls.forEach((u) => URL.revokeObjectURL(u)); return; }
      urlsImages.push(...urls);
      z.innerHTML = urls.map((u, i) => `<img src="${u}" alt="Page ${i + 1}" style="margin-bottom:8px">`).join("")
        + (urls.total > urls.length ? `<p class="meta">${urls.total - urls.length} pages de plus : touchez « Ouvrir en plein écran ».</p>` : "");
    }).catch(() => { const z = $("#pagesPdf"); if (z) z.innerHTML = `<iframe src="${urlApercu}" title="${esc(d.titre)}"></iframe>`; });
    $("#sup").onclick = async () => {
      await supprimerAvecAnnulation("documents", [did], "Document supprimé"); location.hash = "v/" + d.vehicule_id;
    };
  }

  function ecranRecherche(q) {
    entete(`« ${q} »`, "#");
    const t = q.toLocaleLowerCase("fr");
    const dans = (...x) => x.some((s) => s && String(s).toLocaleLowerCase("fr").includes(t));
    const ev = actifs("evenements").filter((e) => dans(e.titre, e.description, e.garage)).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    const docs = actifs("documents").filter((d) => dans(d.titre, d.nom_origine, d.texte));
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
      <h2>Repartir de zéro</h2>
      <p class="meta">Efface toutes les voitures, interventions, documents et documents en attente de ce téléphone. Faites d'abord une sauvegarde si vous voulez garder quelque chose.</p>
      <button type="button" class="btn danger plein" id="raz">Tout effacer</button>
      <p class="meta version">Garage · version ${VERSION_APPLI} du ${DATE_VERSION}</p>`;
    $("#raz").onclick = async () => {
      if (!confirm("Effacer TOUTES les données du Garage sur ce téléphone ?")) return;
      if (!confirm("Vraiment tout effacer ? Cette action est définitive.")) return;
      for (const n of [...TABLES, "fichiers", "aimporter"]) await req(magasin(n, "readwrite").clear());
      for (const t of TABLES) etat[t].clear();
      await ecrire("meta", [], "documentsVus");
      garagesConnus = {}; await ecrire("meta", {}, "garagesConnus");
      await compterAValider(); location.hash = "";
    };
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
      <p><b>Total des travaux : ${euros(c.depenses) || "0 €"}</b>${(v.pieces || []).length ? ` · ${(v.pieces || []).length} pièces référencées` : ""}</p>
      ${docs.some((d) => d.categorie === "photo") ? `<h2>Photos</h2><div class="galerie">${docs.filter((d) => d.categorie === "photo").slice(0, 8)
        .map((d) => `<img data-doc="${d.id}" alt="${esc(d.titre)}">`).join("")}</div>` : ""}
      <h2>Justificatifs (${docs.filter((d) => d.categorie !== "photo").length})</h2>
      <table>${docs.filter((d) => d.categorie !== "photo").map((d) => `<tr><td>${fr(d.date)}</td><td>${esc(CATS[d.categorie] || "")}</td><td>${esc(d.titre)}</td></tr>`).join("")}</table>
      <h2 class="saut">Annexes : copie des justificatifs</h2>
      ${docs.filter((d) => d.categorie !== "photo").slice().reverse().map((d) => `<figure class="annexe"><figcaption class="meta">${fr(d.date)} · ${esc(d.titre)}</figcaption>
        <img data-doc="${d.id}" alt="${esc(d.titre)}"></figure>`).join("") || `<p class="vide">Aucun justificatif.</p>`}`;
    libererImages(); chargerImages(vue);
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
  // Même plaque, en tolérant un chiffre en trop tapé par le garage (CP-229-QP et CP9229QP)
  function memePlaque(a, b) {
    a = normImmat(a); b = normImmat(b); if (!a || !b) return false; if (a === b) return true;
    const ma = a.match(/^([A-Z]{2})(\d{3,4})([A-Z]{2})$/), mb = b.match(/^([A-Z]{2})(\d{3,4})([A-Z]{2})$/);
    return !!(ma && mb && ma[1] === mb[1] && ma[3] === mb[3] && (ma[2].includes(mb[2]) || mb[2].includes(ma[2])));
  }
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

  // Lignes d'une facture : désignation, quantité, prix. Marche ligne par ligne
  // (« HUILE MOTEUR 21,50 € 11 236,50 € ») et, si la lecture a séparé les colonnes,
  // garde au moins les désignations situées entre l'en-tête et le total.
  const NON_PIECE = /main[s]?\s*d.?\s*(?:œ|oe)uvre|montage|[ée]quilibrage|passage\s+au\s+banc|fourniture|frais|livraison|recyclage|d[ée]chets|forfait|diagnostic|essai|nettoyage|d[ée]placement|remise|port\b/i;
  function lignesFacture(lignes) {
    const MT = "(\\d{1,3}(?:[ .\\u202f]\\d{3})*[,.]\\d{2}|\\d+[,.]\\d{2})";
    const debut = lignes.findIndex((l) => /d[ée]signation|libell[ée]|description\s+des|article/i.test(l));
    let fin = lignes.findIndex((l, i) => i > debut && /total|net\s*[àa]\s*payer|travaux\s+effectu/i.test(l));
    if (fin < 0) fin = lignes.length;
    const zone = lignes.slice(debut + 1, fin), out = [];
    for (const l of zone) {
      if (/total|tva|ttc|siret|t[ée]l\b|fax|page\s*\d/i.test(l)) continue;
      const m = l.match(new RegExp(`^(.*?[A-Za-zÀ-ÿœ]{3}.*?)\\s+${MT}\\s*€?(.*)$`));
      if (m) {
        const nomL = m[1].replace(/[\s:.\-]+$/, ""), pu = lireNombre(m[2]);
        const reste = m[3] || "", q = reste.match(/^\s*(\d+(?:[,.]\d+)?)(?![,.]?\d*\s*€?\s*%)/);
        const qte = q && !/[,.]\d{2}\b/.test(q[1]) ? lireNombre(q[1]) : 1;
        // On retire la quantité avant de lire les montants, sinon « 4 258,00 » devient 4 258 €
        const apresQte = q && qte !== 1 || (q && q[1] === "1" && /^\s*1\s+\d/.test(reste)) ? reste.slice(q[0].length) : reste;
        const montantsReste = [...apresQte.matchAll(new RegExp(MT, "g"))].map((x) => lireNombre(x[1]))
          .filter((v) => pu == null || !qte || Math.abs(v - pu * qte) < 0.05 || v === pu);
        const total = montantsReste.length ? montantsReste[montantsReste.length - 1] : pu != null ? Math.round(pu * (qte || 1) * 100) / 100 : null;
        out.push({ nom: jolieLigne(nomL), qte, pu, total, piece: !NON_PIECE.test(nomL) });
      } else if (debut >= 0 && /^[A-Za-zÀ-ÿœ'’][A-Za-zÀ-ÿœ0-9'’ .,\-/]{2,60}$/.test(l.trim()) && !/montant|unitaire|qt[ée]|remise|prix|sous.total/i.test(l)) {
        out.push({ nom: jolieLigne(l.trim()), qte: null, pu: null, total: null, piece: !NON_PIECE.test(l) });
      }
    }
    return out.filter((x) => (x.total == null || x.total > 0) && x.nom.length > 2).slice(0, 40);
  }
  function jolieLigne(x) { x = x.replace(/[.\s]+$/, "").trim(); return x === x.toUpperCase() ? x.charAt(0) + x.slice(1).toLocaleLowerCase("fr") : x; }

  function analyserTexte(texte) {
    const t = String(texte || "");
    const T = t.toUpperCase();
    const lignes = t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const r = {};

    // Type de document
    r.type_document = /CERTIFICAT D.?IMMATRICULATION/.test(T) || (/\bD\.\s?1\b/.test(T) && /\bD\.\s?3\b/.test(T) && /\bE\.\s/.test(T)) ? "carte_grise"
      : /CONTR[ÔO]LE TECHNIQUE|PROC[ÈE]S[- ]VERBAL/.test(T) ? "controle_technique"
      : /ATTESTATION D.?ASSURANCE|CARTE VERTE|CERTIFICAT D.?ASSURANCE|M[ÉE]MO V[ÉE]HICULE ASSUR/.test(T) ? "assurance"
      : "facture";

    // Numéro de châssis : VIN moderne (17 caractères) ou numéro de série ancien après son étiquette
    const vin17 = T.replace(/[ \u202f]/g, " ").match(/\b([A-HJ-NPR-Z0-9]{17})\b/);
    const vinEtiq = apres(t, "(?:\\bE\\.|\\bE\\s(?=[A-Z0-9]{5,})|n[°o]\\s*(?:de\\s*)?(?:s[ée]rie|ch[âa]ssis|d'identification)|num[ée]ro\\s+(?:de\\s+)?(?:s[ée]rie|ch[âa]ssis|d'identification)|ch[âa]ssis|\\bVIN)", "([A-Z0-9][A-Z0-9\\-\\/ ]{3,22})");
    r.vin = vin17 ? vin17[1] : propre(vinEtiq.split(/\s{2,}|\s(?=[A-Z][a-z])/)[0], 22);
    r.numero_moteur = propre(apres(t, "(?:n[°o]\\s*(?:de\\s*)?moteur|moteur\\s*n[°o]|num[ée]ro\\s+(?:de\\s+)?moteur|type\\s+moteur)", "([A-Z0-9][A-Z0-9\\-\\/ ]{2,20})"), 20);

    // Immatriculation
    const SIGLES = /^(TVA|TTC|HT|EUR|DU|LE|LA|DE|DES|ET|EN|AU|NO|REF|FAC|CB|SA|SAS|SARL|RCS|TEL|FAX|KM|CV|N|PU|QTE)$/;
    const siv = T.match(/\b(?!WW)([A-HJ-NP-TV-Z]{2})[\s-]?(\d{3})[\s-]?([A-HJ-NP-TV-Z]{2})\b/);
    let im = siv && !SIGLES.test(siv[1]) && !SIGLES.test(siv[3]) ? siv.slice(1) : null;
    if (!im) {
      // Plaque écrite à côté de « Immatriculation », même avec une faute de frappe du garage (ex. CP9229-QP)
      const lib = T.match(/(?:IMMAT\w*|PLAQUE)\s*[:\-]?\s*([A-Z]{2})[\s-]?(\d{3,4})[\s-]?([A-Z]{2})\b/);
      if (lib) im = lib.slice(1);
    }
    if (!im) {
      const ctx = T.match(/(?:IMMAT\w*|PLAQUE|\bA\.)\s*[:\-]?\s*(\d{1,4})[\s-]?([A-Z]{2,3})[\s-]?(\d{2}|2A|2B)\b/);
      if (ctx && !SIGLES.test(ctx[2])) im = ctx.slice(1);
    }
    r.immatriculation = im ? im.join("-") : "";

    // Marque, modèle (carte grise : D.1, D.3 ; sinon nom de marque connu dans le texte)
    let marque = propre(apres(t, "\\bD\\.\\s?1\\.?", "([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ \\-]{1,25})"), 25);
    if (!marque) marque = MARQUES.find((m) => new RegExp(`\\b${m}\\b`).test(T.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) || new RegExp(`\\b${m}\\b`).test(T)) || "";
    r.marque = joliMarque(marque);
    let modele = apres(t, "\\bD\\.\\s?3\\.?", "([A-Za-z0-9À-ÿ][A-Za-z0-9À-ÿ \\-\\.]{0,30})")
      || apres(t, "\\bmod[èe]le\\b", "([A-Za-z0-9À-ÿ][A-Za-z0-9À-ÿ \\-\\.,]{0,30})");
    if (!modele && marque) {
      const ligne = lignes.find((l) => l.toUpperCase().includes(marque));
      if (ligne) modele = (ligne.toUpperCase().split(marque)[1] || "").replace(/^[\s:\-]+/, "")
        .split(/\s{2,}|[,;]|\s\d+[,.]\d{2}|\s(?:IMMAT\w*|N°|KM|DU|LE|DE|EN)\b/)[0].split(/\s+/).slice(0, 3).join(" ");
    }
    modele = String(modele || "").replace(/\s{2,}.*$/, "").replace(/[,.\s-]+$/, "").trim();
    if (marque && modele.toUpperCase().startsWith(marque)) modele = modele.slice(marque.length).replace(/^[\s:\-]+/, "");
    if (/^(SUR|LE|LA|LES|DE|DU|DES|ET|EN|AU|AUX|POUR|PAR|AVEC|L|D|UN|UNE|A)\b/i.test(modele) || modele.length < 2) modele = "";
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
    // Le montant peut être sur la ligne du libellé ou juste en dessous (factures en tableau)
    lignes.forEach((l, i) => {
      if (!/total|ttc|net\s*à\s*payer|montant\s*d[uû]|à\s*payer/i.test(l)) return;
      const suite = lignes[i + 1] && !/[a-zà-ÿ]{3}/i.test(lignes[i + 1]) ? " " + lignes[i + 1] : "";
      for (const m of (l + suite).matchAll(/(\d{1,3}(?:[ .\u202f]\d{3})*(?:[,.]\d{2})|\d+[,.]\d{2})(?!\d)(\s*%)?/g)) {
        if (m[2]) continue; // un taux de TVA, pas un montant
        const v = lireNombre(m[1]); if (v != null && v < 500000) montants.push(v);
      }
    });
    r.montant = montants.length ? Math.max(...montants) : null;
    const k = t.match(/(\d{1,3}(?:[ .\u202f]?\d{3})+|\d{4,6})\s*km\b/i) || t.match(/kilom[ée]trage\D{0,15}(\d[\d .\u202f]{2,8})/i);
    r.km = k ? lireNombre(k[1].replace(/[ .\u202f]/g, "")) : null;
    r.garage = r.type_document === "carte_grise" ? "" : (lignes.flatMap((l) => l.split(/\s{3,}/)).find((l) => /[a-z]{3}/i.test(l) && !/factur|devis|date|page|tél|tel\b|siret|n°|certificat|r[ée]publique/i.test(l)) || "").trim().slice(0, 60);
    const article = lignes.find((l) => /[a-zé]{3}.*\d+[,.]\d{2}/i.test(l) && !/total|ttc|tva|net|payer|montant|sous-total|remise|main[s]?\s*d.?\s*(?:œ|oe)uvre/i.test(l));
    // Rubrique « Travaux effectués » : le meilleur résumé de la facture
    const iTrav = lignes.findIndex((l) => /travaux\s+(?:effectu|r[ée]alis)|d[ée]tail\s+des\s+travaux|interventions?\s+r[ée]alis/i.test(l));
    const finTrav = lignes.findIndex((l, i) => i > iTrav && /d[ée]signation|libell[ée]|r[ée]f[ée]rence\s|\d+[,.]\d{2}\s*€?\s*$/i.test(l));
    const travaux = iTrav < 0 ? [] : lignes.slice(iTrav + 1, Math.min(iTrav + 9, finTrav < 0 ? Infinity : finTrav))
      .filter((l) => /[a-zà-ÿ]{3}/i.test(l))
      .filter((l, i, tab) => !/tva|siret|si[èe]ge|capital|soci[ée]t[ée]|internet|mail|r\.?c\.?s/i.test(l) && !tab.slice(0, i).some((x) => /tva\s+acquitt|siret/i.test(x)));
    const joli = (x) => { x = x.replace(/[.!\s]+$/, "").trim(); return x === x.toUpperCase() ? x.charAt(0) + x.slice(1).toLocaleLowerCase("fr") : x; };
    r.lignes = lignesFacture(lignes);
    r.description = [travaux.map(joli).join("\n"),
      r.lignes.length ? "Détail de la facture :\n" + r.lignes.map((x) => `- ${x.nom}${x.qte && x.qte !== 1 ? ` ×${String(x.qte).replace(".", ",")}` : ""}${x.total != null ? ` : ${euros(x.total)}` : ""}`).join("\n") : ""]
      .filter(Boolean).join("\n\n");
    r.titre = r.type_document === "controle_technique" ? "Contrôle technique"
      : r.type_document === "carte_grise" ? "Carte grise" : r.type_document === "assurance" ? "Attestation d'assurance"
      : travaux.length ? joli(travaux[0]).slice(0, 60) : /vidange/i.test(t) ? "Vidange" : article ? article.replace(/\s*\d[\d\s.]*[,.]\d{2}\s*€?\s*$/, "").trim().slice(0, 60) : "";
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
    if (im) { const v = vs.find((x) => x.immatriculation && memePlaque(x.immatriculation, im)); if (v) return v.id; }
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
      description: Array.isArray(ia.pieces) ? ia.pieces.join(", ") : String(choix(ia.pieces, ia.travaux) || bas.description || ""),
      lignes: bas.lignes || [],
      lu_par_ia: !!analyserIA(element.extraction),
    };
    if (!c.annee && c.date_premiere_immatriculation) c.annee = Number(c.date_premiere_immatriculation.slice(0, 4));
    if (c.type_document === "controle_technique") c.type = "controle_technique";
    if (!c.titre) c.titre = c.description ? c.description.split(/[,;\n]/)[0].slice(0, 60) : TYPES_DOC[c.type_document];
    c.vehicule_id = devinerVoiture(c, element.texte) || voitureDuGarage(c.garage);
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
      await ecrire("aimporter", { id: nouvelId(), nom: el.nom || "facture", blob, texte: el.texte || "", champs: preparer(el), recu: Date.now(), lu_v: VERSION_APPLI });
      n++;
    }
    await ecrire("meta", [...vus], "documentsVus");
    await compterAValider();
    importerFichierRaccourci.doublons = doublons;
    return n;
  }
  // ---------- Lecture automatique du texte, dans l'iPhone, sans Internet ----------
  // Tesseract.js (photos) et pdf.js (PDF) sont des fichiers de l'appli, à côté de app.js :
  // rien n'est envoyé ailleurs, la politique de sécurité n'autorise que l'adresse de l'appli.
  const OCR = new URL("./", location.href).href;
  let ocrMoteur = null, ocrArret = null, ocrSuivi = null, pdfjs = null;
  const chargerScript = (src) => new Promise((ok, ko) => {
    const s = document.createElement("script"); s.src = src; s.onload = ok;
    s.onerror = () => ko(new Error("module de lecture absent")); document.head.append(s);
  });
  function moteurOCR() {
    clearTimeout(ocrArret);
    if (!ocrMoteur) ocrMoteur = (async () => {
      if (!window.Tesseract) await chargerScript(OCR + "tesseract.min.js");
      const w = await Tesseract.createWorker("fra", 1, {
        workerPath: OCR + "worker.min.js", corePath: OCR.slice(0, -1), langPath: OCR.slice(0, -1),
        workerBlobURL: false, gzip: true, cacheMethod: "none",
        logger: (m) => { if (ocrSuivi && m.status === "recognizing text") ocrSuivi(m.progress); },
      });
      await w.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1", user_defined_dpi: "300" });
      return w;
    })().catch((e) => { ocrMoteur = null; throw e; });
    return ocrMoteur;
  }
  // Libère la mémoire une minute après la dernière lecture
  function arreterOCRPlusTard() {
    clearTimeout(ocrArret);
    ocrArret = setTimeout(async () => { const p = ocrMoteur; ocrMoteur = null; if (p) (await p.catch(() => null))?.terminate(); }, 60000);
  }
  // Photo → image nette en niveaux de gris, à la bonne taille (l'orientation de l'iPhone est respectée)
  function toile(source, angle = 0) {
    const sw = source.width, sh = source.height;
    const k = Math.min(3, 2600 / Math.max(sw, sh), Math.max(1, 1800 / Math.max(sw, sh)));
    const w = Math.round(sw * k), h = Math.round(sh * k), droit = angle % 180 === 0;
    const c = document.createElement("canvas"); c.width = droit ? w : h; c.height = droit ? h : w;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.translate(c.width / 2, c.height / 2); g.rotate(angle * Math.PI / 180);
    g.filter = "grayscale(1) contrast(1.25)"; g.drawImage(source, -w / 2, -h / 2, w, h);
    return c;
  }
  // Retire les traits des tableaux lus comme « | » ou « [ », et les lignes de bruit
  const nettoyerOCR = (t) => String(t || "").split("\n")
    .map((l) => l.replace(/^[\s|\[\]{}_—–]+/, "").replace(/[\s|\[\]{}_—–]+$/, "").replace(/\s+[|\[\]]\s+/g, "   ").replace(/\s\|(?=\S)|(?<=\S)\|\s/g, "   "))
    .filter((l) => /[A-Za-zÀ-ÿ0-9]{2}/.test(l)).join("\n");
  async function lireImage(source) {
    const w = await moteurOCR();
    const essai = async (a) => { const { data } = await w.recognize(toile(source, a)); return { texte: nettoyerOCR(data.text), conf: data.confidence || 0 }; };
    let r = await essai(0);
    // Photo prise de travers (texte couché) : on tente les deux autres sens et on garde le meilleur
    if (r.conf < 45 || r.texte.replace(/\s/g, "").length < 40)
      for (const a of [90, 270, 180]) { const r2 = await essai(a); if (r2.conf > r.conf + 10) r = r2; if (r.conf >= 60) break; }
    return r.texte;
  }
  // PDF : texte intégré (factures envoyées par mail), sinon lecture de l'image de chaque page (PDF scanné)
  function lignesPDF(items) {
    const mots = items.filter((x) => x.str && x.str.trim()).map((x) => ({ s: x.str, x: x.transform[4], y: x.transform[5],
      w: x.width, h: Math.abs(x.transform[3]) || 10 }));
    mots.sort((a, b) => b.y - a.y || a.x - b.x);
    const lignes = [];
    for (const m of mots) {
      const l = lignes.find((l) => Math.abs(l.y - m.y) < Math.min(l.h, m.h) * 0.5);
      if (l) l.mots.push(m); else lignes.push({ y: m.y, h: m.h, mots: [m] });
    }
    return lignes.sort((a, b) => b.y - a.y).map((l) => {
      l.mots.sort((a, b) => a.x - b.x);
      let t = "", fin = null;
      for (const m of l.mots) { if (fin != null) { const e = m.x - fin; t += e > m.h * 1.2 ? "   " : e > m.h * 0.1 ? " " : ""; } t += m.s; fin = m.x + m.w; }
      return t.trim();
    }).join("\n");
  }
  async function ouvrirPDF(blob) {
    if (!pdfjs) { pdfjs = await import(OCR + "pdf.min.js"); pdfjs.GlobalWorkerOptions.workerSrc = OCR + "pdf.worker.min.js"; }
    return pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false, useSystemFonts: true, wasmUrl: OCR });
  }
  // Pages d'un PDF dessinées en images (l'iPhone n'affiche pas les PDF dans l'appli) : liste d'adresses blob:
  async function pagesPDF(blob, max = 1, largeur = 1400) {
    const tache = await ouvrirPDF(blob), urls = [];
    try {
      const doc = await tache.promise;
      for (let p = 1; p <= Math.min(doc.numPages, max); p++) {
        const page = await doc.getPage(p), v1 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: largeur / v1.width });
        const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
        await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
        const b = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.85));
        if (b) urls.push(URL.createObjectURL(b));
        c.width = c.height = 0;
      }
      urls.total = doc.numPages;
    } finally { await tache.destroy(); }
    return urls;
  }
  async function lirePDF(blob, suivi) {
    if (!pdfjs) { pdfjs = await import(OCR + "pdf.min.js"); pdfjs.GlobalWorkerOptions.workerSrc = OCR + "pdf.worker.min.js"; }
    const tache = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false,
      useSystemFonts: true, wasmUrl: OCR });
    const doc = await tache.promise;
    const n = Math.min(doc.numPages, 8), pages = [];
    try {
      for (let p = 1; p <= n; p++) {
        const page = await doc.getPage(p);
        let t = lignesPDF((await page.getTextContent()).items);
        if (t.replace(/\s/g, "").length < 40) {
          const v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: Math.min(4, 2400 / Math.max(v1.width, v1.height)) });
          const c = document.createElement("canvas"); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
          await page.render({ canvas: c, canvasContext: g, viewport: vp }).promise;
          ocrSuivi = suivi && ((x) => suivi((p - 1 + x) / n));
          t = await lireImage(c);
        }
        pages.push(t); if (suivi) suivi(p / n);
      }
    } finally { await tache.destroy(); }
    return pages.join("\n");
  }
  // Point d'entrée : renvoie le texte lu (chaîne vide si rien n'a pu être lu)
  async function lireTexte(fichier, suivi) {
    if (!fichier || !fichier.size) return "";
    try {
      if (fichier.type === "application/pdf" || /\.pdf$/i.test(fichier.name || "")) return (await lirePDF(fichier, suivi)).trim();
      if (!String(fichier.type || "image/").startsWith("image/")) return "";
      const img = await createImageBitmap(fichier);
      ocrSuivi = suivi;
      try { return (await lireImage(img)).trim(); } finally { img.close && img.close(); }
    } catch (e) { console.warn("Lecture impossible", e); lireTexte.erreur = e.message; return ""; }
    finally { ocrSuivi = null; arreterOCRPlusTard(); }
  }
  const pourcent = (el, avant = "Lecture du texte") => (p) => { if (el) el.textContent = `${avant}… ${Math.round(p * 100)} %`; };

  // Photo ou PDF choisi directement dans l'appli : le texte est lu ici, puis analysé comme le reste
  async function importerFichierDirect(f, suivi, vid) {
    const texte = await lireTexte(f, suivi);
    const blob = f.type === "application/pdf" ? f : await compresser(f);
    const champs = preparer({ texte });
    if (vid) champs.vehicule_id = vid;
    await ecrire("aimporter", { id: nouvelId(), nom: f.name, blob, texte, champs: { ...champs, lu_ocr: !!texte }, recu: Date.now(), lu_v: VERSION_APPLI });
    return !!texte;
  }

  // Dossier « Garage-Scan » rempli par le raccourci : chaque photo arrive avec un .txt du même nom
  // qui contient le texte lu par l'iPhone. On les rapproche par le nom.
  async function importerDossierScan(fichiers) {
    const base = (n) => String(n).toLowerCase().replace(/(\.(txt|text|jpe?g|heic|heif|png|pdf|tiff?))+$/i, "").trim();
    const textes = new Map(), images = [];
    for (const f of fichiers) {
      if (/\.txt$/i.test(f.name) || f.type === "text/plain") textes.set(base(f.name), await f.text());
      else images.push(f);
    }
    const vus = new Set((await lire("meta", "documentsVus")) || []);
    let n = 0, sansTexte = 0, doublons = 0;
    for (const [i, f] of images.entries()) {
      let texte = (textes.get(base(f.name)) || "").trim();
      if (!texte && !vus.has(`fichier:${f.name}:${f.size}`)) texte = await lireTexte(f, importerDossierScan.suivi && ((p) => importerDossierScan.suivi(i, images.length, p)));
      const e = (texte && empreinte(texte, "")) || `fichier:${f.name}:${f.size}`;
      if (vus.has(e)) { doublons++; continue; }
      vus.add(e);
      const blob = f.type === "application/pdf" ? f : await compresser(f);
      await ecrire("aimporter", { id: nouvelId(), nom: f.name, blob, texte, champs: preparer({ texte }), recu: Date.now(), lu_v: VERSION_APPLI });
      n++; if (!texte) sansTexte++;
    }
    await ecrire("meta", [...vus], "documentsVus");
    return { n, sansTexte, doublons };
  }

  function ecranImporter() {
    entete("Importer des documents", "#");
    vue.innerHTML = `<div class="bandeau"><b>Avec le raccourci « Scanner Garage »</b> : il range dans le dossier <b>Garage-Scan</b>
      (iCloud Drive) chaque photo trouvée et son texte. Touchez le bouton, ouvrez Garage-Scan, touchez <b>Sélectionner</b>, <b>Tout sélectionner</b>, puis <b>Ouvrir</b>.</div>
      <label class="btn plein" style="position:relative">Choisir le contenu du dossier Garage-Scan
        <input type="file" id="fScan" multiple accept="image/*,application/pdf,.txt,text/plain" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <details><summary class="meta">Ancien raccourci « Factures Garage » (fichier .json)</summary><div class="bandeau"><b>Avec le raccourci « Factures Garage »</b> (recommandé) : lancez-le depuis l'app Raccourcis
      pour vos photos, ou depuis <b>Partager</b> sur une pièce jointe de mail. Factures, cartes grises, contrôles techniques,
      attestations d'assurance : il les lit dans l'iPhone et enregistre le fichier <b>factures-garage.json</b>. Choisissez ce fichier ci-dessous.
      Astuce : importez la <b>carte grise</b> d'une nouvelle voiture, sa fiche se remplit toute seule.</div>
      <label class="btn plein" style="position:relative">Choisir le fichier du raccourci
        <input type="file" id="fJson" accept=".json,application/json,text/plain" style="position:absolute;inset:0;opacity:0;min-height:0"></label></details>
      <h2>Directement dans l'appli</h2>
      <p class="meta">Choisissez des photos ou des PDF : l'appli lit leur texte toute seule, dans l'iPhone et sans Internet,
      puis remplit les champs (date, garage, montant, kilométrage, lignes de la facture, pièces). Comptez 5 à 20 secondes par page.</p>
      <label class="btn plein" style="position:relative">Choisir des photos ou PDF
        <input type="file" id="fDirect" multiple accept="image/*,application/pdf" style="position:absolute;inset:0;opacity:0;min-height:0"></label>
      <p id="msg" class="meta" aria-live="polite"></p>
      <details><summary class="meta">L'appli ignore un document déjà importé ?</summary>
        <p class="meta">Elle retient les documents déjà vus pour ne pas les proposer deux fois. Pour tout relire au prochain import :</p>
        <button type="button" class="btn second petit" id="oublierVus">Relire les documents déjà importés</button></details>
      <details><summary class="meta">Rendre cherchables les documents déjà enregistrés</summary>
        <p class="meta">L'appli lit le texte des documents enregistrés avant cette version (factures, historiques, cartes grises…).
        Vous pourrez ensuite les retrouver avec la recherche de l'accueil (un nom de garage, une pièce, un ancien propriétaire…). Rien n'est modifié d'autre.</p>
        <button type="button" class="btn second petit" id="lireAnciens">Lire les documents sans texte</button></details>
      ${nbAValider ? `<div class="actions"><a class="btn plein" href="#valider">Valider les ${nbAValider} document${nbAValider > 1 ? "s" : ""} en attente</a></div>` : ""}`;
    $("#lireAnciens").onclick = async (e) => {
      const b = e.target, docs = actifs("documents").filter((d) => !d.texte && d.categorie !== "photo");
      if (!docs.length) { $("#msg").textContent = "Tous les documents ont déjà leur texte."; return; }
      b.disabled = true; let n = 0;
      for (const [i, d] of docs.entries()) {
        const f = await lire("fichiers", d.id); if (!f) continue;
        const t = await lireTexte(f.blob, pourcent($("#msg"), `Document ${i + 1} sur ${docs.length}`));
        if (t) { await sauver("documents", { ...etat.documents.get(d.id), texte: t }); n++; }
      }
      $("#msg").textContent = `${n} document${n > 1 ? "s" : ""} lu${n > 1 ? "s" : ""} : ${n > 1 ? "ils sont" : "il est"} maintenant cherchable${n > 1 ? "s" : ""} depuis l'accueil.`;
      b.disabled = false;
    };
    $("#oublierVus").onclick = async () => { await ecrire("meta", [], "documentsVus"); $("#msg").textContent = "C'est fait : choisissez de nouveau le fichier du raccourci."; };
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
    $("#fScan").onchange = async (e) => {
      const fs = [...e.target.files]; if (!fs.length) return;
      $("#msg").textContent = "Lecture du dossier…";
      importerDossierScan.suivi = (i, n, p) => { $("#msg").textContent = `Lecture du texte, photo ${i + 1} sur ${n}… ${Math.round(p * 100)} %`; };
      try {
        const r = await importerDossierScan(fs);
        await compterAValider();
        if (r.n) location.hash = "valider";
        else $("#msg").textContent = r.doublons ? `Rien de nouveau : ${r.doublons} document${r.doublons > 1 ? "s" : ""} déjà importé${r.doublons > 1 ? "s" : ""}.` : "Aucune photo dans la sélection.";
      } catch (err) { $("#msg").textContent = "Impossible de lire le dossier : " + err.message; }
    };
    $("#fDirect").onchange = async (e) => {
      const fs = [...e.target.files]; if (!fs.length) return;
      e.target.disabled = true;
      let lus = 0;
      for (const [i, f] of fs.entries()) {
        const avant = `Document ${i + 1} sur ${fs.length} : lecture du texte`;
        $("#msg").textContent = avant + "…";
        if (await importerFichierDirect(f, pourcent($("#msg"), avant))) lus++;
      }
      await compterAValider();
      if (!lus && lireTexte.erreur) alert("La lecture automatique n'a pas fonctionné (" + lireTexte.erreur + "). Vous pourrez coller le texte ou remplir les champs.");
      location.hash = "valider";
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
    return res.filter((v) => v.marque || v.vin || v.docs.some((d) => d.champs.type_document === "carte_grise"))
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
    for (const x of liste) if (x.texte && x.lu_v !== VERSION_APPLI) {
      const vid = x.champs && x.champs.vehicule_id, ocr = x.champs && x.champs.lu_ocr;
      x.champs = { ...preparer({ texte: x.texte }), lu_ocr: ocr }; if (!x.champs.vehicule_id && vid) x.champs.vehicule_id = vid;
      x.lu_v = VERSION_APPLI; await ecrire("aimporter", x);
    }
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
        <input type="checkbox" name="v${i}">
        <span><b>${esc([v.marque, v.modele].filter(Boolean).join(" ") || "Véhicule")}</b>
        <span class="meta" style="display:block">${esc([v.annee, v.immatriculation, v.vin ? "châssis " + v.vin : ""].filter(Boolean).join(" · "))}</span>
        <span class="meta" style="display:block">${v.docs.length} document${v.docs.length > 1 ? "s" : ""}${v.carteGrise ? " · carte grise trouvée" : ""}${v.collection ? " · collection" : ""}</span></span>
      </label>`).join("")}</div>
      <label class="case"><input type="checkbox" name="ecarter" checked> Écarter les documents des véhicules non cochés</label>
      <div class="actions"><button class="btn plein" id="creerCochees">Créer les voitures cochées</button></div></form>
      <h2>Documents à valider</h2>` : ""}
      <div class="titre-garage"><p class="meta" style="margin:0">${liste.length} document${liste.length > 1 ? "s" : ""} en attente. Vérifiez puis validez : les factures rejoignent la chronologie, et la fiche de la voiture est complétée avec ce que vous cochez.</p>
      <button type="button" class="btn danger petit" id="toutIgnorer">Tout ignorer</button></div>
      <div class="grille-factures">${liste.map((x, i) => {
        const c = x.champs, url = x.blob ? URL.createObjectURL(x.blob) : "", dbl = doublonDe(c);
        if (url) urlsValider.push(url);
        const image = x.blob && x.blob.type.startsWith("image/");
        const avecEvt = !["carte_grise", "assurance", "autre"].includes(c.type_document);
        return `<form class="carte facture" data-id="${x.id}">
          <div class="apercu-facture">${image ? `<img src="${url}" alt="Document ${esc(x.nom)}">` : `<div class="pdf" ${x.blob ? `data-pdf="${x.id}"` : ""}>${x.blob ? "PDF" : "—"}<br><span class="meta">${esc(x.nom)}</span></div>`}</div>
          <p class="meta">${c.lu_par_ia ? "✓ Lu par Apple Intelligence" : c.lu_ocr ? "Lu par l'appli (à vérifier)" : x.texte ? "Lu automatiquement (à vérifier)" : "À remplir"}${c.resultat_ct ? ` · CT ${c.resultat_ct}` : ""}${(x.pages || []).length ? ` · ${x.pages.length + 1} pages` : ""}</p>
          ${dbl ? `<div class="avert">Déjà enregistrée ? Une intervention du ${fr(dbl.date)} à ${euros(dbl.cout)} existe déjà (${esc(etat.vehicules.get(dbl.vehicule_id)?.nom || "")} : ${esc(dbl.titre)}).</div>` : ""}
          ${i > 0 ? `<button type="button" class="btn second petit" data-page>C'est une page de la facture précédente</button>` : ""}
          <div class="deux"><label>Document<select name="type_document">${Object.entries(TYPES_DOC).map(([k, l]) => `<option value="${k}" ${k === c.type_document ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <label>Voiture<select name="vehicule_id" required>${opts(c.vehicule_id)}</select></label></div>
          <fieldset class="bloc-evt" ${avecEvt ? "" : "hidden"}><legend class="meta">Intervention à ajouter à la chronologie</legend>
            <div class="deux"><label>Date<input type="date" name="date" value="${esc(c.date)}"></label>
            <label>Type<select name="type">${Object.entries(TYPES).map(([k, l]) => `<option value="${k}" ${k === c.type ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>
            <label>Titre<input name="titre" value="${esc(c.titre)}"></label>
            <label>Pièces, travaux<textarea name="description" rows="8">${esc(c.description)}</textarea></label>
            ${(c.lignes || []).length ? `<details class="pieces-facture" open><summary><b>${c.lignes.length} lignes lues sur la facture</b> · cochez les pièces à ranger dans « Pièces »</summary>
              ${c.lignes.map((l, j) => `<label class="ligne-fiche"><input type="checkbox" name="piece" value="${j}" ${l.piece ? "checked" : ""}>
                <span>${esc(l.nom)}${l.qte && l.qte !== 1 ? ` ×${esc(String(l.qte).replace(".", ","))}` : ""}</span><span class="meta">${l.total != null ? euros(l.total) : ""}</span></label>`).join("")}</details>` : ""}
            <div class="deux"><label>Montant TTC (€)<input name="cout" type="number" step="0.01" inputmode="decimal" value="${c.cout ?? ""}"></label>
            <label>Kilométrage<input name="km" type="number" inputmode="numeric" value="${c.km ?? ""}"></label></div>
            <label>Garage<input name="garage" value="${esc(c.garage)}"></label></fieldset>
          <fieldset><legend class="meta">Informations du véhicule trouvées</legend><div class="zone-fiche">${lignesFiche(c, c.vehicule_id)}</div></fieldset>
          ${!x.texte && x.blob ? `<button type="button" class="btn second" data-lire>Lire le texte automatiquement</button>` : ""}
          ${!x.texte ? `<div class="avert"><b>Aucun texte lu sur ce document.</b> Sur l'iPhone : ouvrez la photo dans Photos, touchez l'icône Texte en direct
            (en bas à droite), « Tout sélectionner », « Copier ». Revenez ici et collez :</div>` : ""}
          <details ${x.texte ? "" : "open"}><summary class="meta">${x.texte ? "Relire avec un autre texte" : "Coller le texte de la facture"}</summary>
            <textarea class="coller" rows="4" placeholder="Collez ici le texte de la facture"></textarea>
            <button type="button" class="btn second petit" data-relire>Lire ce texte</button></details>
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
    $("#toutIgnorer").onclick = async () => {
      if (!confirm(`Ignorer les ${liste.length} documents en attente ? Ils ne seront pas enregistrés.`)) return;
      for (const x of liste) await effacer("aimporter", x.id);
      await compterAValider(); ecranValider();
    };
    (async () => { for (const z of vue.querySelectorAll("[data-pdf]")) {
      const x = liste.find((y) => y.id === z.dataset.pdf);
      try { const [u] = await pagesPDF(x.blob, 1, 700); if (u) { urlsValider.push(u); z.replaceWith(Object.assign(document.createElement("img"), { src: u, alt: "Document " + x.nom })); } } catch { /* reste « PDF » */ }
    } })();
    vue.querySelectorAll("form.facture").forEach((f) => {
      const x = liste.find((y) => y.id === f.dataset.id);
      f.querySelector("[name=vehicule_id]").onchange = (e) => { f.querySelector(".zone-fiche").innerHTML = lignesFiche(x.champs, e.target.value); };
      f.querySelector("[data-relire]").onclick = async () => {
        const t = f.querySelector(".coller").value.trim(); if (!t) return;
        x.texte = t; x.champs = preparer({ texte: t }); x.lu_v = VERSION_APPLI;
        await ecrire("aimporter", x); ecranValider();
      };
      const bl = f.querySelector("[data-lire]");
      if (bl) bl.onclick = async () => {
        bl.disabled = true;
        const t = await lireTexte(x.blob, pourcent(bl));
        if (!t) { bl.textContent = "Aucun texte trouvé : collez-le ci-dessous"; return; }
        const vid = x.champs.vehicule_id;
        x.texte = t; x.champs = { ...preparer({ texte: t }), lu_ocr: true }; x.lu_v = VERSION_APPLI;
        if (!x.champs.vehicule_id && vid) x.champs.vehicule_id = vid;
        await ecrire("aimporter", x); ecranValider();
      };
      const bp = f.querySelector("[data-page]");
      if (bp) bp.onclick = async () => {
        const prec = liste[liste.indexOf(x) - 1];
        prec.pages = [...(prec.pages || []), ...(x.blob ? [x.blob] : []), ...(x.pages || [])];
        prec.texte = [prec.texte, x.texte].filter(Boolean).join("\n");
        await ecrire("aimporter", prec); await effacer("aimporter", x.id); await compterAValider(); ecranValider();
      };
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
            description: fd.get("description").trim() || null, cout: nombre(fd.get("cout")), km: nombre(fd.get("km")), garage: fd.get("garage").trim() || null,
            lignes: x.champs.lignes && x.champs.lignes.length ? x.champs.lignes : undefined };
          await sauver("evenements", evt);
          const choisies = fd.getAll("piece").map(Number).map((j) => (x.champs.lignes || [])[j]).filter(Boolean);
          if (choisies.length) {
            const vv = etat.vehicules.get(vid);
            const nouvelles = choisies.map((l) => ({ id: nouvelId(), nom: l.nom, reference: "", fournisseur: evt.garage || "", prix: l.total,
              date: evt.date, notes: `${l.qte && l.qte !== 1 ? "Quantité " + String(l.qte).replace(".", ",") + " · " : ""}Facture du ${fr(evt.date)}`, evenement_id: evt.id }));
            await sauver("vehicules", { ...vv, pieces: [...(vv.pieces || []), ...nouvelles] });
          }
        }

        // 3. Le document lui-même
        if (x.blob) {
          const cat = { facture: "facture", controle_technique: "ct", carte_grise: "carte_grise", assurance: "assurance" }[td] || "autre";
          const d = { id: nouvelId(), vehicule_id: vid, evenement_id: evt ? evt.id : null, categorie: cat,
            titre: evt ? `${TYPES_DOC[td]} — ${evt.titre}` : TYPES_DOC[td], date: evt ? evt.date : (x.champs.date || null),
            nom_origine: x.nom, type_mime: x.blob.type || null, taille: x.blob.size, texte: x.texte || null };
          await ecrire("fichiers", { blob: x.blob }, d.id);
          await sauver("documents", d);
          for (const [n, page] of (x.pages || []).entries()) {
            const dp = { ...d, id: nouvelId(), titre: `${d.titre} (page ${n + 2})`, type_mime: page.type || null, taille: page.size };
            await ecrire("fichiers", { blob: page }, dp.id); await sauver("documents", dp);
          }
        }
        if (evt && evt.garage) await apprendreGarage(evt.garage, vid);

        // 4. Prochain contrôle technique : date lue sur le PV, sinon calculée (5 ans en collection, 2 ans sinon)
        if (evt && evt.type === "controle_technique" && !maj.ct_prochain) {
          const v = etat.vehicules.get(vid);
          let p = x.champs.prochain_ct;
          if (!p) { const d = new Date(jour(evt.date)); d.setFullYear(d.getFullYear() + (v.carte_grise_collection ? 5 : 2));
            p = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
          if (!v.ct_prochain || v.ct_prochain < p) await sauver("vehicules", { ...v, ct_prochain: p });
        }
        if (x.remplace) {
          const ancien = etat.documents.get(x.remplace);
          if (ancien && !ancien.supprime) {
            if (ancien.evenement_id && etat.evenements.has(ancien.evenement_id)) await supprimer("evenements", ancien.evenement_id);
            if (etat.documents.get(x.remplace) && !etat.documents.get(x.remplace).supprime) await supprimer("documents", x.remplace);
          }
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
      for (const op of suiviEntretien(v)) if (op.prochaineDate)
        out.push({ cle: `op-${op.nom}-${v.id}-${op.prochaineDate}`, titre: `${v.nom} : ${op.nom.toLowerCase()} à prévoir`, date: op.prochaineDate });
      for (const it of v.surveillance || []) if (it.date)
        out.push({ cle: `perso-${it.id}-${it.date}`, titre: `${v.nom} : ${it.nom}`, date: moinsJours(it.date, Math.min(Number(it.rappel_jours ?? 30), 7)) });
      const h = etatHivernage(v);
      if (h) { const an = Number(h.date.slice(0, 4)) + (h.date.slice(5) > "03-15" ? 1 : 0);
        out.push({ cle: `printemps-${v.id}-${an}`, titre: `${v.nom} : remise en route après l'hivernage`, date: `${an}-03-15` }); }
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
      <h2>Dans le Calendrier</h2>
      <p class="meta">Le plus simple : ajoute toutes les échéances au Calendrier de l'iPhone, avec une alerte le jour même à 9 h. Aucun raccourci nécessaire.</p>
      <div class="actions"><button class="btn second plein" id="ics">Ajouter les ${tous.length} échéances au Calendrier</button></div>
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
    $("#ics").onclick = async () => {
      if (!tous.length) { $("#msg").textContent = "Aucune échéance à ajouter."; return; }
      const f = fichierCalendrier(tous);
      try {
        if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: "Échéances Garage" });
        else { const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); }
        $("#msg").textContent = "Choisissez « Calendrier », puis « Tout ajouter ».";
      } catch (err) { if (err.name !== "AbortError") $("#msg").textContent = "Impossible : " + err.message; }
    };
  }

  // Mode tablette (iPhone Duo déplié, iPad) : la liste des voitures reste à gauche de la fiche
  function avecListe(vid, afficher) {
    const racine = $("#vue");
    if (innerWidth < 900 || !actifs("vehicules").length) { vue = racine; afficher(); return; }
    racine.innerHTML = `<div class="split"><nav class="liste-cote" aria-label="Vos voitures">${actifs("vehicules").sort((a, b) => (a.annee || 0) - (b.annee || 0))
      .map((v) => `<a href="#v/${v.id}" class="${v.id === vid ? "actif" : ""}"><b>${esc(v.nom)}</b><span class="meta">${esc([v.marque, v.modele].filter(Boolean).join(" "))}</span></a>`).join("")}
      <a class="btn second" href="#nouveau">+ Ajouter</a><a class="btn second" href="#">Accueil</a></nav><div id="detail"></div></div>`;
    vue = $("#detail");
    try { afficher(); } finally { vue = racine; }
  }
  function rendre() {
    vue = $("#vue");
    const h = decodeURIComponent(location.hash.replace(/^#/, ""));
    let m;
    if (h === "nouveau") ecranFormVehicule(null);
    else if (h === "sauvegarde") ecranSauvegarde();
    else if (h === "contacts") ecranContacts();
    else if (h === "depenses") ecranDepenses();
    else if (h === "controle") ecranControle(null);
    else if ((m = h.match(/^controle\/([\w-]+)$/))) ecranControle(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/plan$/))) avecListe(m[1], () => ecranPlan(m[1]));
    else if ((m = h.match(/^v\/([\w-]+)\/hivernage$/))) avecListe(m[1], () => ecranHivernage(m[1]));
    else if ((m = h.match(/^v\/([\w-]+)\/pieces$/))) avecListe(m[1], () => ecranPieces(m[1]));
    else if (h === "importer") ecranImporter();
    else if (h === "valider") ecranValider();
    else if (h === "rappels") ecranRappels();
    else if (h === "surveillance") ecranSurveillance(null);
    else if ((m = h.match(/^surveillance\/([\w-]+)$/))) ecranSurveillance(m[1]);
    else if ((m = h.match(/^surveillance\/([\w-]+)\/([\w-]+)$/))) ecranElementSurv(m[1], m[2]);
    else if ((m = h.match(/^v\/([\w-]+)\/dossier$/))) ecranDossier(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/bord$/))) ecranBord(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/memo$/))) ecranMemo(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/depart$/))) ecranDepart(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/bon$/))) ecranBon(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/courses$/))) ecranCourses(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/annonce$/))) ecranAnnonce(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/modifier$/))) ecranFormVehicule(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/intervention$/))) ecranIntervention(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)\/document$/))) ecranDocument(m[1]);
    else if ((m = h.match(/^v\/([\w-]+)$/))) avecListe(m[1], () => ecranVehicule(m[1]));
    else if ((m = h.match(/^doc\/([\w-]+)$/))) ecranApercu(m[1]);
    else if ((m = h.match(/^recherche\/(.+)$/))) ecranRecherche(m[1]);
    else ecranAccueil();
  }

  // ---------- Démarrage ----------
  addEventListener("hashchange", () => { rendre(); scrollTo(0, 0); });
  charger().then(() => { rendre(); afficherStatut(); synchroniser(); })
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
      // Met le module de lecture du texte en mémoire pour qu'il marche hors ligne (une seule fois)
      navigator.serviceWorker.ready.then((r) => r.active && r.active.postMessage("precharger-ocr")).catch(() => {});
      // Vérifie aussi à chaque retour dans l'appli
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        if (w) w.addEventListener("statechange", () => {
          if (w.state !== "activated" || !deja) return;
          // Pas de saisie en cours : on recharge tout de suite, sans rien demander
          const enSaisie = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
          if (!enSaisie && !/nouveau|modifier|intervention|document|valider/.test(location.hash)) location.reload();
          else bandeauMiseAJour();
        });
      });
    }).catch(() => {});
  }
}
