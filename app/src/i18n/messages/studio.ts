import { defineMessages } from "../languages";

/** Strings introduced by the studio console design. */
export default defineMessages({
  "toolbar.inspector": { en: "Inspector", de: "Inspektor", es: "Inspector", fr: "Inspecteur", it: "Ispettore" },

  "signal.source": { en: "Source", de: "Quelle", es: "Fuente", fr: "Source", it: "Sorgente" },
  "signal.engine": { en: "Engine", de: "Engine", es: "Motor", fr: "Moteur", it: "Motore" },
  "signal.output": { en: "Output", de: "Ausgabe", es: "Salida", fr: "Sortie", it: "Uscita" },
  "signal.estimated": { en: "Estimated", de: "Geschätzt", es: "Estimado", fr: "Estimation", it: "Stima" },
  "signal.words_one": { en: "{count} w", de: "{count} W.", es: "{count} pal.", fr: "{count} mot", it: "{count} par." },
  "signal.words_other": { en: "{count} w", de: "{count} W.", es: "{count} pal.", fr: "{count} mots", it: "{count} par." },
  "signal.noVoice": { en: "No voice", de: "Keine Stimme", es: "Sin voz", fr: "Aucune voix", it: "Nessuna voce" },
  "signal.noModel": { en: "No model", de: "Kein Modell", es: "Sin modelo", fr: "Aucun modèle", it: "Nessun modello" },

  "shell.localOnly": { en: "100% local · offline", de: "100 % lokal · offline", es: "100 % local · sin conexión", fr: "100 % local · hors ligne", it: "100% locale · offline" },
  "shell.onDevice": { en: "On-device · no cloud", de: "Auf dem Gerät · ohne Cloud", es: "En el equipo · sin nube", fr: "Sur l'appareil · sans cloud", it: "Sul dispositivo · senza cloud" },

  "player.mute": { en: "Mute", de: "Stummschalten", es: "Silenciar", fr: "Couper le son", it: "Disattiva audio" },
  "player.unmute": { en: "Unmute", de: "Ton einschalten", es: "Activar sonido", fr: "Rétablir le son", it: "Riattiva audio" },

  "session.generatingLocally": { en: "Generating locally…", de: "Wird lokal generiert …", es: "Generando en tu equipo…", fr: "Génération locale en cours…", it: "Generazione locale in corso…" },
  "session.oneAtATime": { en: "Waiting in the local queue (one job at a time)", de: "Wartet in der lokalen Warteschlange (ein Auftrag nach dem anderen)", es: "Esperando en la cola local (un trabajo a la vez)", fr: "En attente dans la file locale (une tâche à la fois)", it: "In attesa nella coda locale (un lavoro alla volta)" },
  "session.active_one": { en: "{count} active in queue", de: "{count} aktiv in der Warteschlange", es: "{count} activo en la cola", fr: "{count} actif dans la file", it: "{count} attivo in coda" },
  "session.active_other": { en: "{count} active in queue", de: "{count} aktiv in der Warteschlange", es: "{count} activos en la cola", fr: "{count} actifs dans la file", it: "{count} attivi in coda" },

  "generate.newTake": { en: "Non-destructive · every render creates a new take", de: "Nicht destruktiv · jeder Durchlauf erzeugt eine neue Aufnahme", es: "No destructivo · cada generación crea una toma nueva", fr: "Non destructif · chaque rendu crée une nouvelle prise", it: "Non distruttivo · ogni generazione crea una nuova ripresa" },
  "generate.allProfiles": {
    en: "All profiles ({count})",
    de: "Alle Profile ({count})",
    es: "Todos los perfiles ({count})",
    fr: "Tous les profils ({count})",
    it: "Tutti i profili ({count})",
  },
  "generate.selectVoice": {
    en: "Select a voice",
    de: "Stimme wählen",
    es: "Elegir una voz",
    fr: "Choisir une voix",
    it: "Scegli una voce",
  },
  "generate.noVoices": { en: "No voices yet", de: "Noch keine Stimmen", es: "Aún no hay voces", fr: "Pas encore de voix", it: "Ancora nessuna voce" },
  "generate.tip": {
    en: "Tip: use punctuation to shape natural pauses.",
    de: "Tipp: Satzzeichen formen natürliche Pausen.",
    es: "Consejo: la puntuación marca pausas naturales.",
    fr: "Astuce : la ponctuation règle les pauses naturelles.",
    it: "Suggerimento: la punteggiatura crea pause naturali.",
  },
  "generate.chars": {
    en: "{count} ch",
    de: "{count} Z.",
    es: "{count} car.",
    fr: "{count} car.",
    it: "{count} car.",
  },
  "session.activeQueue": { en: "Active queue", de: "Aktive Warteschlange", es: "Cola activa", fr: "File active", it: "Coda attiva" },
  "session.recentTakes": { en: "Recent takes", de: "Letzte Aufnahmen", es: "Tomas recientes", fr: "Prises récentes", it: "Take recenti" },
  "session.newest": { en: "Newest 20", de: "Neueste 20", es: "20 más recientes", fr: "20 plus récentes", it: "20 più recenti" },
  "session.inQueue_one": {
    en: "{count} in queue · 1 at a time",
    de: "{count} in der Warteschlange · eins nach dem anderen",
    es: "{count} en cola · uno a la vez",
    fr: "{count} en file · une à la fois",
    it: "{count} in coda · uno alla volta",
  },
  "session.inQueue_other": {
    en: "{count} in queue · 1 at a time",
    de: "{count} in der Warteschlange · eins nach dem anderen",
    es: "{count} en cola · uno a la vez",
    fr: "{count} en file · une à la fois",
    it: "{count} in coda · uno alla volta",
  },
  "generate.insertTag": { en: "Insert tag:", de: "Tag einfügen:", es: "Insertar etiqueta:", fr: "Insérer une balise :", it: "Inserisci tag:" },
  "generate.clear": { en: "Clear", de: "Leeren", es: "Borrar", fr: "Effacer", it: "Svuota" },
  "generate.speedReset": { en: "Reset to 1.00×", de: "Auf 1,00× zurücksetzen", es: "Restablecer a 1,00×", fr: "Réinitialiser à 1,00×", it: "Ripristina a 1,00×" },
  "generate.badge.preset": { en: "Preset", de: "Vorgabe", es: "Predefinida", fr: "Préréglage", it: "Predefinita" },
  "generate.badge.cloned": { en: "Cloned", de: "Geklont", es: "Clonada", fr: "Clonée", it: "Clonata" },
  "generate.badge.cloning": { en: "Cloning…", de: "Wird geklont …", es: "Clonando…", fr: "Clonage…", it: "Clonazione…" },
  "generate.badge.pending": { en: "Queued", de: "In Warteschlange", es: "En cola", fr: "En file", it: "In coda" },
  "generate.badge.failed": { en: "Clone failed", de: "Klonen fehlgeschlagen", es: "Falló la clonación", fr: "Échec du clonage", it: "Clonazione fallita" },
});
